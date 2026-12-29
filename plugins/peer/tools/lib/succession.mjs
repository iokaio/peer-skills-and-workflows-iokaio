// Coordinator succession counts: observed turns and completed compactions of
// one coordinator session, read from the engine's own session log and kept in
// a counts file in the run records. None of the four engines gives a model a
// lifetime counter, so the counts come only from recorded session events.
//
// Claude Code writes one JSON object per line to
// <config>/projects/<project key>/<session id>.jsonl: a prompt that starts a
// turn is a `user` entry whose content is text (tool results, meta entries,
// compaction summaries and sidechain entries are not prompts; a message sent
// while a turn runs arrives as an attachment instead), and a completed
// compaction is a `system` entry with subtype `compact_boundary`.
// Codex writes <home>/sessions/<date>/rollout-<time>-<session id>.jsonl: a turn
// starts with an `event_msg` of type `task_started` carrying its `turn_id`
// (input that steers a running turn starts none), and a completed compaction
// is a top-level `compacted` record.
// Antigravity CLI writes
// <appData>/brain/<conversation id>/.system_generated/logs/transcript.jsonl:
// root identity is corroborated against <appData>/conversation_summaries.db,
// explicit user prompts (`USER_INPUT` / `USER_EXPLICIT`, excluding `/compact`)
// are classified against read-only version-verified SQLite step metadata and
// CLI diagnostic logs so mid-turn steering adds no turn (when that telemetry is
// unavailable or unverified, root identity and JSONL compactions still work
// while turn observation is reported unverified and established turn counts are
// preserved), and a completed compaction is a `CHECKPOINT` entry with source
// `SYSTEM` and status `DONE`.
// GitHub Copilot CLI writes <COPILOT_HOME or ~/.copilot>/session-state/<session
// id>/events.jsonl: every `session.start` must declare schema version 1 from
// `copilot-agent` and name the directory's session, and a turn is a root
// `user.message` with the observed `idle` delivery, keyed by its trimmed
// `messageId` (falling back to the trimmed record `id`). A `queued`
// `user.message` whose top-level `__copilotOriginatingMessageId` names an
// earlier root `messageId` (such as a stop-hook continuation) adds no turn, and
// neither does Copilot's exact empty root memory record, which also leaves turn
// verification unchanged (see `isEmptyCopilotMemory`); any other delivery leaves
// new turns unverified. A completed compaction is a root
// `session.compaction_complete` with `success` true, `outcome` `applied` and
// `trigger` `manual` (written by `/compact`) or `threshold` (written by automatic
// compaction), keyed by its trimmed `compactionAttemptId` (falling back to the
// trimmed record `id`). An explicitly failed one (`success` false) adds nothing;
// any other result or trigger is reported as unobservable instead of counted.
//
// All four engines also record sub-agent sessions, which can repeat the
// parent's transcript. Codex writes, for example, its guardian review thread as
// a rollout of its own whose first `session_meta` names a `parent_thread_id`
// and a `subagent` source; Claude Code writes sub-agent transcripts of
// sidechain entries under `<session id>/subagents/`; Antigravity records child
// conversations with a non-empty `parent_conversation_id` or nonzero
// `nesting_depth` in `conversation_summaries.db`; Copilot CLI writes inline
// sub-agent records into the root `events.jsonl` with a top-level `agentId` or
// `data.source` starting with `agent-`. A sub-agent's activity is never the
// coordinator's own, so it is neither located nor counted.
//
// The coordinator's log is located from the session identity the engine gives
// the commands it runs (`CODEX_THREAD_ID` or `CODEX_SESSION_ID`;
// `CLAUDE_CODE_SESSION_ID`; `COPILOT_AGENT_SESSION_ID`), corroborated by the
// identity the log records, or, when no identity is available (including
// Antigravity), from a fresh marker the session printed. Each event keeps a
// stable identity, so replayed or repeated lines count once and a later,
// shorter log never lowers a count already recorded.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { classifyAntigravitySteering } from './antigravity-steering.mjs';
import { antigravityRequestText } from './antigravity-transcript.mjs';
import { copilotConfigDir } from './install-engines.mjs';
import { numberSource, repeatedMember } from './json-members.mjs';

export const ENGINES = ['claude', 'codex', 'antigravity', 'copilot'];
export const COUNTS_FORMAT = 'agent-workflow coordinator counts';
export const COUNTS_VERSION = 1;

const require = createRequire(import.meta.url);
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The session identity, whether the log starts at the session's beginning, and
 * the turn and compaction events in one session log's text. `recognized` is
 * false when no line has the engine's record shape, so the counts cannot be
 * observed from it. `identity` says what the log records about whose session
 * it is: `root` (a session of its own, `session` its id), `subagent`,
 * `missing` (no readable identity record, as in a log cut before it) or
 * `contradictory` (identity records that disagree), with `reason`.
 *
 * For `antigravity`, `file` must be the canonical transcript path
 * `<appData>/brain/<conversation id>/.system_generated/logs/transcript.jsonl`
 * with `<appData>/conversation_summaries.db` readable for root-registry
 * corroboration; otherwise `identity` is `missing`. For `copilot`, `file` must
 * be at `session-state/<session-id>/events.jsonl` and malformed records
 * (non-object JSON lines, repeated JSON members, `user.message` without a
 * `data` object, or a counted `idle` prompt without a usable `messageId` or
 * `id`) are refused with counts unchanged. When `options.producerIndexFile` is set, the call reads and may
 * rewrite that per-chain index file, and the caller must hold the chain's
 * exclusive lock.
 */
export function readSessionLog(engine, text, file = 'the session log', options = {}) {
  const records = parseSessionRecords(engine, text, file);
  return SESSION_ADAPTERS[engine].read(records, file, options);
}

/** Read the recorded identity and start marker without classifying Antigravity turns. */
export function readSessionIdentity(engine, text, file = 'the session log') {
  const records = parseSessionRecords(engine, text, file);
  const adapter = SESSION_ADAPTERS[engine];
  const { session, identity, reason, startObserved } = (adapter.readIdentity ?? adapter.read)(records, file);
  return { session, identity, reason, startObserved };
}

// A Copilot log must decode without loss: replacement characters could merge
// distinct message ids into one counted turn. Other engines' logs are read as is.
function decodeSessionLog(engine, file) {
  const bytes = fs.readFileSync(file);
  const text = bytes.toString('utf8');
  const refusal =
    engine === 'copilot' && !Buffer.from(text).equals(bytes)
      ? 'it is not lossless UTF-8; observe again once the engine has finished writing, and report a persistent failure'
      : null;
  return { bytes, text, refusal };
}

/**
 * The text of the `engine` session log at `file`. Throws when the file cannot
 * be read, or when a Copilot log is not lossless UTF-8.
 */
export function readSessionText(engine, file) {
  const { text, refusal } = decodeSessionLog(engine, file);
  if (refusal) throw new Error(`${file} is refused and the counts are unchanged: ${refusal}`);
  return text;
}

function parseSessionRecords(engine, text, file) {
  if (!ENGINES.includes(engine)) throw new Error(`unknown engine '${engine}'; the engines are ${ENGINES.join(', ')}`);
  const records = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    // Every Copilot line is a record, so only the empty text after its last line
    // ending is skipped. Other blank lines are malformed.
    const skipped = engine === 'copilot' ? line === '' && index === lines.length - 1 : !line.trim();
    if (skipped) return;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      // A record cut short by a concurrent write or a crash may have dropped a
      // threshold-relevant event, so no complete observation exists; the
      // caller observes again once the engine has finished writing.
      const fragment =
        index === lines.length - 1 ? 'is an unterminated final fragment' : 'is not a complete JSON record';
      throw new Error(`${file} line ${index + 1} ${fragment}; the observation is refused and the counts are unchanged`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      if (engine === 'copilot') {
        // Every Copilot record is a JSON object; anything else is malformed.
        throw new Error(
          `${file} line ${index + 1} is not a JSON object record; the observation is refused and the counts are unchanged`,
        );
      }
      return;
    }
    // JSON.parse keeps only the last of repeated members, so a repeated
    // Copilot type, delivery or identity could silently change the record's meaning.
    const repeated = engine === 'copilot' ? repeatedMember(line) : null;
    if (repeated) {
      throw new Error(
        `${file} line ${index + 1} repeats ${shownPath(repeated)}; the observation is refused and the counts are unchanged`,
      );
    }
    const record = { value, line: index + 1 };
    if (engine === 'copilot' && value.type === 'session.start') {
      record.versionSource = numberSource(line, ['data', 'version']);
    }
    records.push(record);
  });
  return records;
}

function readClaude(records) {
  const result = {
    session: null,
    startObserved: false,
    recognized: false,
    identity: 'missing',
    reason: 'no entry records a session id',
    turns: [],
    compactions: [],
  };
  let first = true;
  let chained = 0;
  let sidechain = 0;
  const ids = new Set();
  for (const { value, line } of records) {
    if (typeof value.sessionId === 'string') {
      result.recognized = true;
      if (value.isSidechain !== true) ids.add(value.sessionId);
    }
    if (typeof value.uuid === 'string') {
      chained += 1;
      if (value.isSidechain === true) sidechain += 1;
    }
    // The root session's first chained entry, of whatever type, has no parent;
    // a log that begins later in the chain starts with a parent it lacks.
    if (first && value.isSidechain !== true && typeof value.uuid === 'string' && Object.hasOwn(value, 'parentUuid')) {
      result.startObserved =
        value.parentUuid === null && !(value.type === 'system' && value.subtype === 'compact_boundary');
      first = false;
    }
    if (value.isSidechain === true) continue;
    if (value.type === 'system' && value.subtype === 'compact_boundary') {
      result.compactions.push({ id: value.uuid ?? `line-${line}-${digest(value)}`, at: value.timestamp ?? null });
    } else if (value.type === 'user' && isPrompt(value)) {
      result.turns.push({
        id: value.promptId ?? value.uuid ?? `line-${line}-${digest(value)}`,
        at: value.timestamp ?? null,
      });
    }
  }
  if (chained > 0 && sidechain === chained) {
    Object.assign(result, { identity: 'subagent', reason: 'every entry is a sidechain entry of a sub-agent' });
  } else if (ids.size > 1) {
    Object.assign(result, { identity: 'contradictory', reason: `entries record ${ids.size} different session ids` });
  } else if (ids.size === 1) {
    Object.assign(result, { identity: 'root', reason: null, session: [...ids][0] });
  }
  return dedupe(result);
}

function isPrompt(entry) {
  if (entry.isMeta === true || entry.isCompactSummary === true) return false;
  const content = entry.message?.content;
  if (typeof content === 'string') return content.trim() !== '';
  if (!Array.isArray(content)) return false;
  if (content.some((block) => block?.type === 'tool_result')) return false;
  return content.some((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '');
}

function readCodex(records) {
  const result = {
    session: null,
    startObserved: false,
    recognized: false,
    identity: 'missing',
    reason: 'no session_meta record',
    turns: [],
    compactions: [],
  };
  let meta = false;
  records.forEach(({ value, line }, index) => {
    const payload =
      value.payload && typeof value.payload === 'object' && !Array.isArray(value.payload) ? value.payload : {};
    if (value.type === 'session_meta') {
      result.recognized = true;
      if (index === 0) result.startObserved = true;
      if (!meta) {
        meta = true;
        Object.assign(result, codexIdentity(value.payload));
      }
    } else if (value.type === 'event_msg' && payload.type === 'task_started') {
      result.recognized = true;
      result.turns.push({ id: payload.turn_id ?? `line-${line}-${digest(value)}`, at: value.timestamp ?? null });
    } else if (value.type === 'compacted') {
      result.recognized = true;
      const id =
        payload.compaction_response_id ??
        payload.window_id ??
        (value.timestamp ? `${value.timestamp}#${value.ordinal ?? ''}` : `line-${line}-${digest(value)}`);
      result.compactions.push({ id, at: value.timestamp ?? null });
    } else if (['turn_context', 'response_item', 'event_msg'].includes(value.type)) {
      result.recognized = true;
    }
  });
  return dedupe(result);
}

/** What a rollout's first `session_meta` payload says about whose session it is. */
function codexIdentity(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { identity: 'missing', reason: 'the session_meta record has no readable payload' };
  }
  const id = typeof payload.id === 'string' && payload.id !== '' ? payload.id : null;
  const source = payload.source;
  const parent = typeof payload.parent_thread_id === 'string' && payload.parent_thread_id !== '';
  if (parent || (source !== null && typeof source === 'object' && Object.hasOwn(source, 'subagent'))) {
    return { identity: 'subagent', reason: 'session_meta names a parent thread or a sub-agent source', session: id };
  }
  if (!id) return { identity: 'missing', reason: 'session_meta records no session id' };
  if (typeof payload.session_id === 'string' && payload.session_id !== id) {
    return {
      identity: 'contradictory',
      reason: `session_meta id ${id} differs from its session_id ${payload.session_id}`,
      session: id,
    };
  }
  return { identity: 'root', reason: null, session: id };
}

function antigravityTranscriptLocation(file) {
  if (typeof file !== 'string' || path.basename(file) !== 'transcript.jsonl') return null;
  const logsDir = path.dirname(file);
  if (path.basename(logsDir) !== 'logs') return null;
  const systemGeneratedDir = path.dirname(logsDir);
  if (path.basename(systemGeneratedDir) !== '.system_generated') return null;
  const conversationDir = path.dirname(systemGeneratedDir);
  const conversationId = path.basename(conversationDir);
  if (!UUID_PATTERN.test(conversationId)) return null;
  const brainDir = path.dirname(conversationDir);
  if (path.basename(brainDir) !== 'brain') return null;
  const appData = path.dirname(brainDir);
  return {
    session: conversationId.toLowerCase(),
    appData,
    registryFile: path.join(appData, 'conversation_summaries.db'),
  };
}

function readAntigravityIdentity(location) {
  if (!location) {
    return { identity: 'missing', reason: 'transcript path does not identify an Antigravity conversation' };
  }
  if (!fs.existsSync(location.registryFile)) {
    return { identity: 'missing', reason: `conversation registry ${location.registryFile} is unavailable` };
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (error) {
    return {
      identity: 'missing',
      reason: `built-in node:sqlite is unavailable in this Node runtime (${error.message}); Antigravity root identity requires Node.js 22.13 or later with built-in node:sqlite (check the node executable ${process.execPath})`,
    };
  }
  let db;
  try {
    db = new DatabaseSync(location.registryFile, { readOnly: true });
    const rows = db
      .prepare(
        'SELECT conversation_id, parent_conversation_id, nesting_depth FROM conversation_summaries WHERE LOWER(conversation_id) = ?',
      )
      .all(location.session);
    if (rows.length === 0) {
      return { identity: 'missing', reason: `conversation_summaries has no row for ${location.session}` };
    }
    if (rows.length > 1) {
      return {
        identity: 'contradictory',
        reason: `conversation_summaries has ${rows.length} rows for ${location.session}`,
      };
    }
    const row = rows[0];
    const session = typeof row.conversation_id === 'string' && row.conversation_id !== '' ? row.conversation_id : null;
    const parent = typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id.trim() : null;
    const depth = row.nesting_depth;
    if (!session || parent === null || !Number.isSafeInteger(depth) || depth < 0) {
      return {
        identity: 'contradictory',
        reason: 'conversation_summaries row has invalid conversation_id, parent_conversation_id or nesting_depth',
        session,
      };
    }
    if (parent !== '' || depth > 0) {
      return {
        identity: 'subagent',
        reason: 'conversation_summaries names a parent conversation or nonzero nesting depth',
        session,
      };
    }
    return { identity: 'root', reason: null, session };
  } catch (error) {
    return {
      identity: 'missing',
      reason: `unable to read conversation registry ${location.registryFile}: ${error.message}`,
    };
  } finally {
    db?.close();
  }
}

function isAntigravityCompactRequest(value) {
  const request = antigravityRequestText(value.content);
  return request !== null && /^\/compact(?:\s|$)/.test(request.trim());
}

function isAntigravityStep(value) {
  return (
    Number.isSafeInteger(value.step_index) &&
    value.step_index >= 0 &&
    typeof value.type === 'string' &&
    typeof value.source === 'string'
  );
}

function antigravitySessionIdentity(records, location) {
  const first = records.find(({ value }) => isAntigravityStep(value));
  return {
    session: null,
    ...readAntigravityIdentity(location),
    startObserved: first?.value.step_index === 0,
    recognized: first !== undefined,
  };
}

function readAntigravity(records, file, options = {}) {
  const location = antigravityTranscriptLocation(file);
  const result = {
    ...antigravitySessionIdentity(records, location),
    lastStep: -1,
    turns: [],
    compactions: [],
  };
  const explicitInputs = [];
  for (const { value } of records) {
    if (!isAntigravityStep(value)) continue;
    result.lastStep = Math.max(result.lastStep, value.step_index);
    if (value.type === 'USER_INPUT' && value.source === 'USER_EXPLICIT') {
      if (!isAntigravityCompactRequest(value)) explicitInputs.push(value);
    } else if (value.type === 'CHECKPOINT' && value.source === 'SYSTEM' && value.status === 'DONE') {
      result.compactions.push({ id: `checkpoint-${value.step_index}`, at: value.created_at ?? null });
    }
  }
  if (result.identity === 'root' && explicitInputs.length > 0) {
    try {
      const steeringSteps = classifyAntigravitySteering(location.appData, result.session, explicitInputs, options);
      for (const input of explicitInputs) {
        if (!steeringSteps.has(input.step_index)) {
          result.turns.push({ id: `step-${input.step_index}`, at: input.created_at ?? null });
        }
      }
    } catch (error) {
      result.turnsUnverified = error.message;
    }
  }
  return dedupe(result);
}

// Copilot CLI schema version 1 from producer `copilot-agent` is the only
// observed log shape; another version or producer is unrecognized, not empty.
const COPILOT_PRODUCER = 'copilot-agent';

// Whether a JSON number equals 1 exactly, in any spelling, such as `1.0` or
// `10e-1`: its digits are a single 1 and zeros, which the exponent cancels out.
function isExactlyOne(source) {
  const number = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!number) return false;
  const [, whole, fraction = '', exponent = '0'] = number;
  const digits = /^0*1(0*)$/.exec(whole + fraction);
  return digits !== null && digits[1].length - fraction.length + Number(exponent) === 0;
}

// Observed `user.message` deliveries: `idle` is a new prompt; `queued` with a
// top-level `__copilotOriginatingMessageId` naming an earlier root `messageId`
// is a stop-hook continuation or input sent during a running turn. It adds no
// turn and leaves turn verification unchanged; instruction capture keeps its
// text for reconciliation unless it matches a blocking `agentStop` reason. The
// exact empty root memory record (see `isEmptyCopilotMemory`) has no delivery;
// it adds no turn and leaves turn verification unchanged. Any other delivery is
// unobserved, so it leaves new turns unverified instead of counting.
const COPILOT_PROMPT_DELIVERIES = new Set(['idle']);

// Observed triggers of an applied `session.compaction_complete`: `manual` is a
// `/compact`, and `threshold` is an automatic compaction at the CLI's context
// threshold. Any other trigger is unobserved, so it is reported as unobservable
// instead of counting.
const COPILOT_COMPACTION_TRIGGERS = new Set(['manual', 'threshold']);

// How a reason shows an unfamiliar log value: a short scalar is quoted as one
// line of JSON, so that much log content can reach a reminder or the counts
// file; anything longer or structured is described only by its length or type.
const SHOWN_LENGTH = 64;

// One line of JSON. `JSON.stringify` leaves these controls and separators raw,
// and some of them break lines.
function oneLine(value) {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

// How a reason names a `repeatedMember` result: `data.delivery` when every step
// is a plain name, a JSON array when a step could be misread or split the line,
// and only the position and depth when that form is too long.
function shownPath({ path: steps, position }) {
  const plain = steps.every((step) => /^[\w$-]+$/.test(step));
  const name = plain ? steps.join('.') : oneLine(steps);
  if (name.length <= SHOWN_LENGTH) return `the JSON member ${name}`;
  return `a JSON member at character ${position + 1}, ${steps.length} levels deep`;
}

function shown(value) {
  if (typeof value === 'string') {
    return value.length <= SHOWN_LENGTH ? oneLine(value) : `a string of ${value.length} characters`;
  }
  if (Array.isArray(value)) return 'an array';
  if (value !== null && typeof value === 'object') return 'an object';
  return String(JSON.stringify(value));
}

// `shown` for a number that must appear as the log writes it.
function shownNumber(source) {
  return source.length <= SHOWN_LENGTH ? source : `a number of ${source.length} characters`;
}

function copilotLogLocation(file) {
  if (typeof file !== 'string' || path.basename(file) !== 'events.jsonl') return null;
  const sessionDir = path.dirname(file);
  const session = path.basename(sessionDir);
  if (!UUID_PATTERN.test(session) || path.basename(path.dirname(sessionDir)) !== 'session-state') return null;
  return { session: session.toLowerCase() };
}

function copilotData(value) {
  return value.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data : null;
}

const usableId = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * A classifier for one Copilot log's `user.message` records, called in log
 * order. The session observer and instruction capture both use it, so a
 * record is classified once; each consumer applies its own counting or
 * capture policy to the result.
 *
 * `classify(value, line, file)` throws when the message has no `data` object.
 * Otherwise it returns
 * `{ kind, data, id, messageId, originatingMessageId, queued }`:
 * `kind` is `subagent` (inline subagent activity: a top-level `agentId` or a
 * `data.source` of `agent-…`), `continuation` (`delivery` `queued` with a
 * top-level `__copilotOriginatingMessageId` naming an earlier root
 * `messageId`), `memory` (the empty record Copilot writes for its own memory
 * lookup), `prompt` (a recognized new-prompt delivery) or `unrecognized`
 * (any other delivery). `messageId` is the trimmed `data.messageId` when
 * usable; `id` is that, else the trimmed record `id`, else null. IDs are
 * never synthesized. `queued` is whether the `delivery` is `queued`, whatever
 * the `kind`.
 */
export function copilotMessageClassifier() {
  const rootMessageIds = new Set();
  return function classify(value, line, file = 'the session log') {
    const data = copilotData(value);
    if (!data) {
      throw new Error(
        `${file} line ${line} user.message has no data object; the record is malformed and the log is refused`,
      );
    }
    const messageId = usableId(data.messageId);
    const id = messageId ?? usableId(value.id);
    const originatingMessageId = usableId(value.__copilotOriginatingMessageId);
    const queued = data.delivery === 'queued';
    const result = { data, id, messageId, originatingMessageId, queued };
    if (isCopilotSubagent(value, data)) {
      return { kind: 'subagent', ...result };
    }
    if (queued && originatingMessageId !== null && rootMessageIds.has(originatingMessageId)) {
      return { kind: 'continuation', ...result };
    }
    if (isEmptyCopilotMemory(value, data)) {
      return { kind: 'memory', ...result };
    }
    if (messageId !== null) rootMessageIds.add(messageId);
    return { kind: COPILOT_PROMPT_DELIVERIES.has(data.delivery) ? 'prompt' : 'unrecognized', ...result };
  };
}

/**
 * Whether a Copilot record written in the root log belongs to a subagent.
 * `data` may be absent or not an object; callers that need it refuse it
 * themselves.
 */
export function isCopilotSubagent(value, data) {
  return usableId(value.agentId) !== null || (typeof data?.source === 'string' && data.source.startsWith('agent-'));
}

/**
 * Whether a Copilot message's `data` carries no attachments: the field is
 * absent or an empty array. Any other value, even `null` or an empty object,
 * is unfamiliar and could stand for an attachment.
 */
export function isCopilotAttachmentFree({ attachments }) {
  return attachments === undefined || (Array.isArray(attachments) && attachments.length === 0);
}

/**
 * Whether a root record is exactly the empty memory record observed in an
 * interactive session. It holds no operator text. The raw fields are compared
 * because any deviation, even a blank identity, could be operator input.
 */
function isEmptyCopilotMemory(value, data) {
  return (
    data.source === 'memory' &&
    data.content === '' &&
    data.delivery === undefined &&
    data.messageId === undefined &&
    value.__copilotOriginatingMessageId === undefined &&
    isCopilotAttachmentFree(data)
  );
}

/**
 * Reads one `session.compaction_complete` record. Returns `{ id }` for a root
 * compaction applied by an observed trigger, null for a subagent's or an explicitly
 * failed one, and `{ unobservable }` for any other result or trigger, because
 * no real log has shown it. Only a compaction that counts needs an identity.
 */
function copilotCompaction(value, line, file) {
  const data = copilotData(value);
  if (!data) {
    throw new Error(
      `${file} line ${line} session.compaction_complete has no data object; the record is malformed and the log is refused`,
    );
  }
  if (isCopilotSubagent(value, data) || data.success === false) return null;
  if (data.success !== true || data.outcome !== 'applied') {
    return {
      unobservable: `line ${line} session.compaction_complete has unobserved result: success ${shown(data.success)}, outcome ${shown(data.outcome)}`,
    };
  }
  if (!COPILOT_COMPACTION_TRIGGERS.has(data.trigger)) {
    return {
      unobservable: `line ${line} session.compaction_complete has unobserved trigger ${shown(data.trigger)}`,
    };
  }
  const id = usableId(data.compactionAttemptId) ?? usableId(value.id);
  // Without an identity, a replay could not be told from a second compaction.
  if (id === null) {
    throw new Error(
      `${file} line ${line} session.compaction_complete has no usable compactionAttemptId or id; the observation is refused and the counts are unchanged`,
    );
  }
  return { id };
}

function readCopilot(records, file = 'the session log') {
  if (!copilotLogLocation(file)) {
    throw new Error(
      `${file} is not a Copilot root log at session-state/<session-id>/events.jsonl; the observation is refused and the counts are unchanged`,
    );
  }
  const result = {
    session: null,
    startObserved: false,
    recognized: false,
    identity: 'missing',
    reason: 'no session.start record',
    producerVersion: null,
    turns: [],
    compactions: [],
  };
  const ids = new Set();
  const classify = copilotMessageClassifier();
  const unrecognized = [];
  records.forEach(({ value, line, versionSource }, index) => {
    const data = copilotData(value);
    if (value.type === 'session.start') {
      if (versionSource === undefined || !isExactlyOne(versionSource) || data.producer !== COPILOT_PRODUCER) {
        const version = versionSource === undefined ? shown(data?.version) : shownNumber(versionSource);
        unrecognized.push(
          `line ${line} session.start declares version ${version} from producer ${shown(data?.producer)}`,
        );
        return;
      }
      if (index === 0) result.startObserved = true;
      if (typeof data.sessionId === 'string' && data.sessionId !== '') ids.add(data.sessionId);
      else ids.add({ missing: `(line ${line} without sessionId)` });
      if (
        result.producerVersion === null &&
        typeof data.copilotVersion === 'string' &&
        data.copilotVersion.length <= SHOWN_LENGTH
      ) {
        result.producerVersion = data.copilotVersion;
      }
    } else if (value.type === 'user.message') {
      const message = classify(value, line, file);
      // Subagent activity, continuations of an earlier root prompt and Copilot's
      // empty memory record add no turn.
      if (['subagent', 'continuation', 'memory'].includes(message.kind)) return;
      if (message.kind === 'unrecognized') {
        result.turnsUnverified ??= `line ${line} user.message has unrecognized delivery ${shown(message.data.delivery)}`;
        return;
      }
      // A prompt without a usable identity cannot be deduplicated across
      // replays, so it refuses the observation instead of counting.
      if (message.id === null) {
        throw new Error(
          `${file} line ${line} user.message has no usable messageId or id; the observation is refused and the counts are unchanged`,
        );
      }
      result.turns.push({ id: message.id, at: value.timestamp ?? null });
    } else if (value.type === 'session.compaction_complete') {
      const compaction = copilotCompaction(value, line, file);
      if (compaction?.id) result.compactions.push({ id: compaction.id, at: value.timestamp ?? null });
      else if (compaction) result.compactionsUnobservable ??= compaction.unobservable;
    }
  });
  if (unrecognized.length > 0) {
    const others = unrecognized.length > 1 ? ` (and ${unrecognized.length - 1} more)` : '';
    Object.assign(result, {
      recognized: false,
      identity: 'missing',
      reason: `unrecognized Copilot log schema: ${unrecognized[0]}${others}`,
      turns: [],
      compactions: [],
    });
    delete result.turnsUnverified;
    delete result.compactionsUnobservable;
    return result;
  }
  if (ids.size > 0) result.recognized = true;
  if (ids.size > 1) {
    Object.assign(result, {
      identity: 'contradictory',
      reason: `session.start records name ${ids.size} different sessions`,
    });
  } else if (ids.size === 1) {
    const [session] = ids;
    if (typeof session === 'string' && UUID_PATTERN.test(session)) {
      Object.assign(result, { identity: 'root', reason: null, session });
    } else {
      const label = typeof session === 'string' ? shown(session) : session.missing;
      Object.assign(result, { identity: 'missing', reason: `session.start ${label} is not a session id` });
    }
  }
  return dedupe(result);
}

const SESSION_ADAPTERS = Object.freeze({
  claude: Object.freeze({
    read: (records) => readClaude(records),
    sessionIdFromPath: (file) => {
      const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(
        path.basename(file),
      );
      return match ? match[1].toLowerCase() : null;
    },
    environmentSession: (env) => env.CLAUDE_CODE_SESSION_ID,
    logRoot: (home, env) =>
      path.join(
        env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR)
          ? env.CLAUDE_CONFIG_DIR
          : path.join(home, '.claude'),
        'projects',
      ),
    skipDirectory: (name) => name === 'subagents',
    isLogFile: (file) => path.basename(file).endsWith('.jsonl'),
    allowEstablishedFallback: true,
    detectLostHistory: false,
  }),
  codex: Object.freeze({
    read: (records) => readCodex(records),
    sessionIdFromPath: (file) => {
      const match = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(
        path.basename(file),
      );
      return match ? match[1].toLowerCase() : null;
    },
    environmentSession: (env) => env.CODEX_THREAD_ID || env.CODEX_SESSION_ID,
    logRoot: (home, env) =>
      path.join(
        env.CODEX_HOME && path.isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : path.join(home, '.codex'),
        'sessions',
      ),
    skipDirectory: () => false,
    isLogFile: (file) => {
      const name = path.basename(file);
      return name.endsWith('.jsonl') && name.startsWith('rollout-');
    },
    allowEstablishedFallback: true,
    detectLostHistory: false,
  }),
  antigravity: Object.freeze({
    read: (records, file, options) => readAntigravity(records, file, options),
    readIdentity: (records, file) => antigravitySessionIdentity(records, antigravityTranscriptLocation(file)),
    sessionIdFromPath: (file) => antigravityTranscriptLocation(file)?.session ?? null,
    environmentSession: () => null,
    logRoot: (home) => path.join(home, '.gemini', 'antigravity-cli', 'brain'),
    skipDirectory: (name) => !UUID_PATTERN.test(name) && name !== '.system_generated' && name !== 'logs',
    isLogFile: (file) => antigravityTranscriptLocation(file) !== null,
    allowEstablishedFallback: false,
    detectLostHistory: false,
  }),
  copilot: Object.freeze({
    read: (records, file) => readCopilot(records, file),
    sessionIdFromPath: (file) => copilotLogLocation(file)?.session ?? null,
    environmentSession: (env) => env.COPILOT_AGENT_SESSION_ID,
    logRoot: (home, env) => path.join(copilotConfigDir({ platform: process.platform, env, home }), 'session-state'),
    skipDirectory: () => false,
    isLogFile: (file) => copilotLogLocation(file) !== null,
    listLogs: (root, id, host) => listCopilotLogs(root, id, host),
    resolveLogInHome: (file, host) => resolveCopilotLog(file, host),
    allowEstablishedFallback: false,
    detectLostHistory: true,
  }),
});

/** The session id a log's file name carries, or null. */
export function sessionIdFromPath(engine, file) {
  return SESSION_ADAPTERS[engine]?.sessionIdFromPath(file) ?? null;
}

/** The session identity the engine gives the commands a session runs, or null. */
export function environmentSession(engine, env = process.env) {
  const value = SESSION_ADAPTERS[engine]?.environmentSession(env);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Whether the log at `file` is established as the coordinator session `id`'s
 * own: its file name carries the id, and its recorded identity is a root
 * session with that id. Returns { ok, reason }.
 */
export function establishLog(engine, file, observation, id) {
  const fileId = sessionIdFromPath(engine, file);
  if (fileId !== id.toLowerCase()) return { ok: false, reason: `its file name does not carry session ${id}` };
  if (observation.identity !== 'root') return { ok: false, reason: observation.reason };
  if (observation.session.toLowerCase() !== id.toLowerCase()) {
    return { ok: false, reason: `it records session ${observation.session}, not ${id}` };
  }
  return { ok: true, reason: null };
}

function dedupe(result) {
  const unique = (events) => [...new Map(events.map((event) => [event.id, event])).values()];
  return { ...result, turns: unique(result.turns), compactions: unique(result.compactions) };
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

/** An empty counts record. */
export function emptyCounts() {
  return { format: COUNTS_FORMAT, version: COUNTS_VERSION, current: null, sessions: [] };
}

/** Read a counts file; an absent file is an empty record, anything else unexpected is an error. */
export function readCounts(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyCounts();
    throw error;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(
      `${file} is not a counts file (invalid JSON); restore it rather than starting counts again; report the problem if no valid copy is available`,
    );
  }
  checkCounts(data, file);
  return data;
}

// Apply the same invariants before replacing a good record as when loading one.
function checkCounts(data, file, writing = false) {
  const recovery = writing
    ? 'the observation is refused and the counts are unchanged'
    : 'restore it rather than starting counts again; report the problem if no valid copy is available';
  if (data?.format !== COUNTS_FORMAT || data.version !== COUNTS_VERSION || !Array.isArray(data.sessions)) {
    throw new Error(`${file} is not a version ${COUNTS_VERSION} counts file; ${recovery}`);
  }
  const fail = (field, message) => {
    throw new Error(`${file}: invalid version ${COUNTS_VERSION} counts at ${field}: ${message}; ${recovery}`);
  };
  const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const text = (value) => typeof value === 'string' && value.trim() !== '';
  const sessions = new Set();
  for (const [index, entry] of data.sessions.entries()) {
    const field = `sessions[${index}]`;
    if (!record(entry)) fail(field, 'must be a session object');
    if (!text(entry.session)) fail(`${field}.session`, 'must be a nonempty session identity');
    if (sessions.has(entry.session)) fail(`${field}.session`, 'duplicates a session identity');
    sessions.add(entry.session);
    if (!ENGINES.includes(entry.engine)) fail(`${field}.engine`, `must be one of ${ENGINES.join(', ')}`);
    if (!text(entry.log)) fail(`${field}.log`, 'must be a nonempty log path');
    for (const key of ['firstObservedAt', 'lastObservedAt']) {
      if (!text(entry[key])) fail(`${field}.${key}`, 'must be a nonempty observation time string');
    }
    if (typeof entry.lowerBound !== 'boolean') fail(`${field}.lowerBound`, 'must be a boolean');
    if (entry.turnsUnverified !== undefined && !text(entry.turnsUnverified)) {
      fail(`${field}.turnsUnverified`, 'must be a nonempty reason string');
    }
    if (entry.compactionsUnobservable !== undefined && !text(entry.compactionsUnobservable)) {
      fail(`${field}.compactionsUnobservable`, 'must be a nonempty reason string');
    }
    if (entry.producerVersion !== undefined && !text(entry.producerVersion)) {
      fail(`${field}.producerVersion`, 'must be a nonempty version string');
    }
    for (const key of ['turns', 'compactions']) {
      const events = entry[key];
      const label = `${field}.${key}`;
      if (!record(events)) fail(label, 'must be an object with count and ids');
      if (!Number.isSafeInteger(events.count) || events.count < 0) {
        fail(`${label}.count`, 'must be a safe nonnegative integer');
      }
      if (!Array.isArray(events.ids)) fail(`${label}.ids`, 'must be a list of distinct nonempty event identities');
      const ids = new Set();
      for (const [position, id] of events.ids.entries()) {
        if (!text(id)) fail(`${label}.ids[${position}]`, 'must be a nonempty event identity');
        if (ids.has(id)) fail(`${label}.ids[${position}]`, 'duplicates an event identity');
        ids.add(id);
      }
      if (events.count !== ids.size) fail(label, 'count must equal the number of retained distinct event ids');
    }
  }
  if (data.sessions.length === 0) {
    if (data.current !== null) fail('current', 'must be null when no session has been observed');
  } else if (!text(data.current) || !sessions.has(data.current)) {
    fail('current', 'must name one of the recorded sessions');
  }
}

/** Write a counts file through a temporary file beside it, so a reader never sees half a record. */
export function writeCounts(file, counts) {
  checkCounts(counts, file, true);
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(temporary, `${JSON.stringify(counts, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

/**
 * Merge one observation of a session log into the counts. The session's
 * earlier event identities are kept, so counts never fall and repeated events
 * count once; a session not seen before becomes current with counts of its
 * own, leaving earlier sessions' final counts as they were. `lowerBound`
 * records that the log no longer carries the full session history: an explicit
 * flag, a missing start record, or (for adapters with `detectLostHistory`) any
 * previously counted turn or compaction identity missing from the observation
 * or any previously stored `turnsUnverified` or `compactionsUnobservable`
 * reason disappearing from it; once set, `lowerBound` stays true for that
 * session.
 */
export function mergeObservation(
  counts,
  { engine, log, observation, lowerBound = false, at = new Date().toISOString() },
) {
  if (!observation.recognized) {
    throw new Error(
      `${log} has no ${engine} session records, so turns and compactions cannot be observed from it; ` +
        'report the counts as unobservable rather than zero',
    );
  }
  if (observation.identity === 'subagent') {
    throw new Error(
      `${log} belongs to a sub-agent session (${observation.reason}), not the coordinator's own; observe the coordinator's own log`,
    );
  }
  if (observation.identity === 'contradictory') {
    throw new Error(
      `${log} records contradictory session identities (${observation.reason}); its counts cannot be attributed`,
    );
  }
  if (!observation.session)
    throw new Error(`${log} names no session, so its counts cannot be kept apart from another session's`);
  const sessions = counts.sessions.map((entry) => ({ ...entry }));
  let entry = sessions.find((candidate) => candidate.session === observation.session);
  if (entry && entry.engine !== engine) {
    throw new Error(`session ${observation.session} was recorded for ${entry.engine}, not ${engine}`);
  }
  if (!entry) {
    entry = {
      session: observation.session,
      engine,
      log,
      firstObservedAt: at,
      lowerBound: false,
      turns: { count: 0, ids: [] },
      compactions: { count: 0, ids: [] },
    };
    sessions.push(entry);
  }
  const union = (known, events) => [...new Set([...known, ...events.map((event) => event.id)])];
  const missingPriorIds = (known, events) => {
    if (!known.length) return false;
    const observed = new Set(events.map((event) => event.id));
    return known.some((id) => !observed.has(id));
  };
  const missing =
    SESSION_ADAPTERS[engine].detectLostHistory &&
    (missingPriorIds(entry.turns.ids, observation.turns) ||
      missingPriorIds(entry.compactions.ids, observation.compactions) ||
      (Boolean(entry.turnsUnverified) && !observation.turnsUnverified) ||
      (Boolean(entry.compactionsUnobservable) && !observation.compactionsUnobservable));
  const turns = observation.turnsUnverified ? entry.turns.ids : union(entry.turns.ids, observation.turns);
  const compactions = union(entry.compactions.ids, observation.compactions);
  Object.assign(entry, {
    log,
    lastObservedAt: at,
    lowerBound: entry.lowerBound || lowerBound || !observation.startObserved || missing,
    turns: { count: turns.length, ids: turns },
    compactions: { count: compactions.length, ids: compactions },
  });
  if (observation.turnsUnverified) entry.turnsUnverified = observation.turnsUnverified;
  else delete entry.turnsUnverified;
  if (observation.compactionsUnobservable) entry.compactionsUnobservable = observation.compactionsUnobservable;
  else delete entry.compactionsUnobservable;
  if (typeof observation.producerVersion === 'string' && observation.producerVersion.trim() !== '') {
    entry.producerVersion = observation.producerVersion.trim();
  } else {
    delete entry.producerVersion;
  }
  return { ...counts, current: observation.session, sessions };
}

/**
 * The observation of `file` to merge into `counts`, with the coordinator
 * session it belongs to. A log recording its own root identity is attributed
 * to it, provided its file name does not carry another id. Missing-identity
 * fallback to an already-established session in `counts` (as a lower bound) is
 * adapter-specific: allowed for `claude` and `codex`, and refused for
 * `antigravity` and `copilot` (see `skills/successor/references/mechanics.md`).
 * Sub-agent and contradictory logs, and an unestablished log without identity,
 * are refused. When `options.producerIndexFile` is set, the call reads and may
 * rewrite that per-chain index file, and the caller must hold the chain's
 * exclusive lock.
 */
export function observationFor(engine, file, text, counts, options = {}) {
  const observation = readSessionLog(engine, text, file, options);
  const fileId = sessionIdFromPath(engine, file);
  if (observation.identity === 'root' && fileId !== null && fileId !== observation.session.toLowerCase()) {
    return {
      ...observation,
      identity: 'contradictory',
      reason: `it records session ${observation.session} but its file name carries ${fileId}`,
    };
  }
  if (observation.identity === 'missing') {
    const adapter = SESSION_ADAPTERS[engine];
    const established =
      adapter.allowEstablishedFallback &&
      fileId !== null &&
      counts.sessions.some((entry) => entry.session.toLowerCase() === fileId && entry.engine === engine);
    if (!established) {
      throw new Error(
        adapter.allowEstablishedFallback
          ? `${file} does not record whose session it is (${observation.reason}), and no established coordinator session ` +
              "matches its file name; locate the coordinator's log first"
          : `${file} cannot corroborate root identity (${observation.reason}); counts are unchanged`,
      );
    }
    return {
      ...observation,
      session: counts.sessions.find((entry) => entry.session.toLowerCase() === fileId).session,
      startObserved: false,
    };
  }
  return observation;
}

/**
 * The current session's counts against the thresholds: due when either count
 * has reached its threshold. Counts known only as a lower bound say so; a
 * lower bound that has reached a threshold is still due.
 */
export function assessSuccession(counts, thresholds) {
  for (const key of ['compaction-threshold', 'turn-threshold']) {
    const value = thresholds[key];
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${key} must be a positive whole number`);
  }
  const entry = counts.sessions.find((candidate) => candidate.session === counts.current);
  if (!entry) throw new Error('no coordinator session has been observed yet; observe the current session log first');
  const reasons = [];
  if (entry.turns.count >= thresholds['turn-threshold']) {
    reasons.push(`turns ${entry.turns.count} of ${thresholds['turn-threshold']}`);
  }
  if (entry.compactions.count >= thresholds['compaction-threshold']) {
    reasons.push(`completed compactions ${entry.compactions.count} of ${thresholds['compaction-threshold']}`);
  }
  return {
    session: entry.session,
    engine: entry.engine,
    log: entry.log,
    ...(entry.producerVersion ? { producerVersion: entry.producerVersion } : {}),
    lowerBound: entry.lowerBound,
    turns: {
      count: entry.turns.count,
      threshold: thresholds['turn-threshold'],
      ...(entry.turnsUnverified ? { verified: false, unverified: entry.turnsUnverified } : {}),
    },
    compactions: {
      count: entry.compactions.count,
      threshold: thresholds['compaction-threshold'],
      observable: !entry.compactionsUnobservable,
      ...(entry.compactionsUnobservable ? { unobservable: entry.compactionsUnobservable } : {}),
    },
    due: reasons.length > 0,
    reasons,
    earlierSessions: counts.sessions
      .filter((candidate) => candidate.session !== entry.session)
      .map(({ session, engine, turns, compactions, lowerBound }) => ({
        session,
        engine,
        turns: turns.count,
        compactions: compactions.count,
        lowerBound,
      })),
  };
}

/** The directory under the engine's home that holds its session logs. */
function logRoot(engine, home, env) {
  return SESSION_ADAPTERS[engine].logRoot(home, env);
}

/**
 * Refuse a log that is not where the engine's own home keeps session logs. A
 * caller runs this where a log path is first accepted, before reading it or
 * changing counts or chain state; a log already recorded for a chain is reread
 * without it. Only adapters with `resolveLogInHome` constrain the location; for
 * them the returned path is the resolved log, which the caller reads,
 * identifies and records so that an alias cannot stand in for the directory
 * that holds it. Other engines get the absolute path.
 */
export function resolveSessionLog(engine, file, host) {
  return SESSION_ADAPTERS[engine].resolveLogInHome?.(file, host) ?? path.resolve(file);
}

/**
 * Require `file` to resolve to `<session-id>/events.jsonl` directly under the
 * effective Copilot home's `session-state`. Resolving both paths keeps a linked
 * home usable and refuses a copied log or a link that leads out of
 * `session-state`. Returns the resolved log path.
 */
function resolveCopilotLog(file, host) {
  const root = path.join(copilotConfigDir(host), 'session-state');
  const refuse = (reason) => {
    throw new Error(
      `${file} is not a Copilot session log directly under ${root} (${reason}); the log is refused and the counts are unchanged. ` +
        'If this session belongs to another Copilot home, set COPILOT_HOME to that home for this command; ' +
        "use the session's own home rather than a copied log.",
    );
  };
  const resolve = (target) => {
    try {
      return fs.realpathSync(target);
    } catch (error) {
      return refuse(error.message);
    }
  };
  const resolvedRoot = resolve(root);
  const resolvedFile = resolve(file);
  const sessionDir = path.dirname(resolvedFile);
  if (
    path.basename(resolvedFile) !== 'events.jsonl' ||
    !UUID_PATTERN.test(path.basename(sessionDir)) ||
    path.dirname(sessionDir) !== resolvedRoot
  ) {
    refuse(`it resolves to ${resolvedFile}`);
  }
  return resolvedFile;
}

/** Session log files under `root`, leaving out Claude's sub-agent transcripts. */
function logFiles(engine, root) {
  const adapter = SESSION_ADAPTERS[engine];
  const found = [];
  const walk = (dir) => {
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (!adapter.skipDirectory(item.name)) walk(full);
      } else if (item.isFile() && adapter.isLogFile(full)) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found.sort();
}

/**
 * The Copilot logs discovery may read: the immediate
 * `session-state/<uuid>/events.jsonl` children of `root`, without descending
 * into nested directories. Each present entry is resolved and required to stay
 * directly under the effective home before anything follows a link to its
 * target. `files` holds the resolved regular files, once each however many
 * entries lead to them; `excluded` holds the entries that were refused. A
 * session directory without a log is left out silently; a linked one is
 * reported, because looking inside it would follow the link.
 */
function listCopilotLogs(root, id, host) {
  let items;
  try {
    items = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { files: [], excluded: [] };
    throw error;
  }
  const target = id ? id.toLowerCase() : null;
  const files = new Set();
  const excluded = [];
  for (const item of items) {
    const linked = item.isSymbolicLink();
    if ((!item.isDirectory() && !linked) || !UUID_PATTERN.test(item.name)) continue;
    if (target !== null && item.name.toLowerCase() !== target) continue;
    const file = path.join(root, item.name, 'events.jsonl');
    try {
      // Looking for the log inside a linked directory would already follow the link.
      if (!linked) fs.lstatSync(file);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue;
      if (target === null && (error.code === 'EACCES' || error.code === 'EPERM')) {
        excluded.push({ log: file, reason: `${error.code}: ${error.message}` });
        continue;
      }
      throw error;
    }
    let admitted;
    try {
      admitted = resolveCopilotLog(file, host);
    } catch (error) {
      excluded.push({ log: file, reason: error.message });
      continue;
    }
    if (fs.statSync(admitted).isFile()) files.add(admitted);
    else excluded.push({ log: file, reason: 'it is not a regular file' });
  }
  return { files: [...files].sort(), excluded };
}

/**
 * Locate the coordinator's own session log. With a session identity (given,
 * or from the engine's environment), the log is the one whose file name
 * carries that id and whose recorded identity is that root session; without
 * one, it is the one root-session log modified since `since` that contains
 * `marker`. Sub-agent logs and logs whose identity is missing or contradictory
 * are never located. An unreadable Copilot log that contains `marker` stops the
 * scan, because it may be the caller's own. Returns { log, session, basis,
 * excluded }; `session` is the id as the log records it. Throws, naming
 * every candidate and why it was excluded, unless exactly one log is
 * established.
 */
export function locateLog({ engine, home, env = process.env, session = null, marker = null, since = 0 }) {
  if (!ENGINES.includes(engine)) throw new Error(`unknown engine '${engine}'; the engines are ${ENGINES.join(', ')}`);
  const adapter = SESSION_ADAPTERS[engine];
  const root = logRoot(engine, home, env);
  const id = session ?? environmentSession(engine, env);
  const excluded = [];
  // The logs an adapter's own listing admits, with its refusals reported.
  const admittedLogs = (target) => {
    const listed = adapter.listLogs(root, target, { platform: process.platform, env, home });
    excluded.push(...listed.excluded);
    return listed.files;
  };
  if (id) {
    const candidates = adapter.listLogs
      ? admittedLogs(id)
      : logFiles(engine, root).filter((file) => sessionIdFromPath(engine, file) === id.toLowerCase());
    const established = [];
    for (const file of candidates) {
      const { text, refusal } = decodeSessionLog(engine, file);
      if (refusal) {
        excluded.push({ log: file, reason: refusal });
        continue;
      }
      const observation = readSessionIdentity(engine, text, file);
      const check = establishLog(engine, file, observation, id);
      if (check.ok) established.push({ file, session: observation.session });
      else excluded.push({ log: file, reason: check.reason });
    }
    if (established.length === 1) {
      return {
        log: established[0].file,
        session: established[0].session,
        basis: session ? 'given session' : 'environment',
        excluded,
      };
    }
    throw new Error(
      established.length > 1
        ? `${established.length} logs are established for session ${id}: ${established.map((entry) => entry.file).join(', ')}`
        : `no log is established for session ${id} under ${root}${describe(excluded)}`,
    );
  }
  if (!marker || marker.length < 16) {
    throw new Error(
      'no session identity is available from the engine; print a marker with the marker command, then locate with --marker',
    );
  }
  const candidateFiles = adapter.listLogs ? admittedLogs(null) : logFiles(engine, root);
  const found = [];
  for (const file of candidateFiles) {
    if (fs.statSync(file).mtimeMs < since) continue;
    let decoded;
    try {
      decoded = decodeSessionLog(engine, file);
    } catch (error) {
      if (adapter.listLogs && (error.code === 'EACCES' || error.code === 'EPERM')) {
        excluded.push({ log: file, reason: `${error.code}: ${error.message}` });
        continue;
      }
      throw error;
    }
    const { bytes, text, refusal } = decoded;
    if (refusal) {
      // Decoded replacement characters could match a marker the file never held.
      if (bytes.includes(Buffer.from(marker, 'utf8'))) throw markerHitError(file, 'it is not lossless UTF-8');
      excluded.push({ log: file, reason: refusal });
      continue;
    }
    if (!text.includes(marker)) continue;
    let observation;
    try {
      observation = readSessionIdentity(engine, text, file);
    } catch (error) {
      if (engine === 'copilot') throw markerHitError(file, error.message, error);
      throw error;
    }
    const fileId = sessionIdFromPath(engine, file);
    if (observation.identity !== 'root') {
      excluded.push({ log: file, reason: observation.reason });
    } else if (fileId !== null && fileId !== observation.session.toLowerCase()) {
      excluded.push({
        log: file,
        reason: `it records session ${observation.session} but its file name carries ${fileId}`,
      });
    } else {
      found.push({ file, session: observation.session });
    }
  }
  if (found.length === 1) return { log: found[0].file, session: found[0].session, basis: 'marker', excluded };
  throw new Error(
    found.length > 1
      ? `${found.length} root session logs contain the marker, so this session's log is ambiguous: ${found.map((entry) => entry.file).join(', ')}`
      : `no root session log modified in the window contains the marker${describe(excluded)}`,
  );
}

/**
 * The refusal for a log that holds the marker but cannot be read. It may be the
 * caller's own log caught mid-write, so skipping it could attach to another
 * session that quotes the marker.
 */
function markerHitError(file, reason, cause) {
  return new Error(
    `${file} contains the marker but cannot be read: ${reason}. ` +
      'Locate again once the engine has finished writing, or print a new marker in this session and locate with that one.',
    { cause },
  );
}

function describe(excluded) {
  return excluded.length ? `; excluded: ${excluded.map(({ log, reason }) => `${log} (${reason})`).join('; ')}` : '';
}
