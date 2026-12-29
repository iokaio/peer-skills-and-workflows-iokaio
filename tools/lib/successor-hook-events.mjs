import { antigravityFullTranscriptPath } from './antigravity-instructions.mjs';
import { repeatedMember } from './json-members.mjs';

export const ANTIGRAVITY_HOOK_GROUP = 'peer-successor';
export const ANTIGRAVITY_HOOK_EVENTS = Object.freeze(['SessionStart', 'PreInvocation', 'Stop']);

export function antigravityHookDefinitions(command) {
  return {
    [ANTIGRAVITY_HOOK_GROUP]: Object.fromEntries(
      ANTIGRAVITY_HOOK_EVENTS.map((event) => [event, [{ type: 'command', command }]]),
    ),
  };
}

// Copilot CLI hook input names no event, so each registered command passes
// its event with --event. Root hooks carry `sessionId` (and `transcriptPath` on
// `agentStop`); subagent hooks carry `agentId` and `parentAgentId`, with
// `sessionId` equal to `agentId`. `sessionStart` and `userPromptSubmitted`
// return context as top-level `additionalContext`, and `agentStop` continues
// once on `decision: "block"`.
// The first observation of a long session log can be slow, so the timeout
// leaves room for it. hookConfig, hooks/copilot.json and package validation all
// use this one value.
export const COPILOT_HOOK_TIMEOUT_SEC = 30;

export const COPILOT_HOOK_EVENTS = Object.freeze({
  sessionStart: Object.freeze({ name: 'SessionStart', field: 'source', type: 'string' }),
  userPromptSubmitted: Object.freeze({ name: 'UserPromptSubmit', field: 'prompt', type: 'string' }),
  agentStop: Object.freeze({ name: 'Stop', field: 'stop_hook_active', type: 'boolean' }),
});

const adapters = {
  copilot(event, eventName) {
    if (!Object.hasOwn(COPILOT_HOOK_EVENTS, eventName)) {
      throw new Error(
        `unsupported hook event ${eventName}; Copilot hooks pass --event ${Object.keys(COPILOT_HOOK_EVENTS).join('|')}`,
      );
    }
    if (typeof event.sessionId !== 'string' || !event.sessionId.trim()) {
      throw new Error('Copilot hook input needs sessionId');
    }
    if (
      (typeof event.parentAgentId === 'string' && event.parentAgentId.trim() !== '') ||
      (typeof event.agentId === 'string' && event.agentId.trim() !== '')
    ) {
      return null;
    }
    const { name, field, type } = COPILOT_HOOK_EVENTS[eventName];
    if (typeof event[field] !== type) {
      throw new Error(
        `Copilot ${eventName} hook input needs ${type} ${field}; the declared event does not match its input`,
      );
    }
    if (event.transcriptPath !== undefined && typeof event.transcriptPath !== 'string') {
      throw new Error('Copilot hook input transcriptPath must be a string');
    }
    return {
      name,
      session: event.sessionId,
      transcript: event.transcriptPath,
      ownerTranscript: (log) => log,
      output: (message, continueOnStop) =>
        name === 'Stop'
          ? continueOnStop && event.stop_hook_active === false
            ? { decision: 'block', reason: message }
            : {}
          : { additionalContext: message },
    };
  },
  antigravity(event) {
    if (typeof event.conversationId !== 'string' || !event.conversationId.trim()) {
      throw new Error('Antigravity hook input needs conversationId');
    }
    if (event.rootConversationId !== event.conversationId) return null;
    const name = event.hookEventName;
    if (!ANTIGRAVITY_HOOK_EVENTS.includes(name)) throw new Error(`unsupported hook event ${name}`);
    if (name === 'PreInvocation' && event.invocationNum !== 0) return null;
    if (name === 'Stop' && (event.executionNum !== 0 || event.continuationActive !== false || event.fullyIdle !== true))
      return null;
    return {
      name,
      session: event.conversationId,
      transcript: event.transcriptPath,
      ownerTranscript: antigravityFullTranscriptPath,
      stepCount: event.initialNumSteps,
      persistent: true,
      output: (message, continueOnStop) =>
        name === 'Stop'
          ? continueOnStop
            ? { decision: 'continue', reason: message }
            : {}
          : { injectSteps: [{ systemMessage: { systemMessage: message } }] },
    };
  },
  legacy(event) {
    if (typeof event.session_id !== 'string' || !event.session_id.trim()) {
      throw new Error('hook input needs session_id');
    }
    const name = event.hook_event_name;
    if (!['SessionStart', 'UserPromptSubmit', 'Stop'].includes(name)) throw new Error(`unsupported hook event ${name}`);
    return {
      name,
      session: event.session_id,
      transcript: event.transcript_path,
      ownerTranscript: (log) => log,
      output: (message, continueOnStop) =>
        name === 'Stop'
          ? continueOnStop && !event.stop_hook_active
            ? { decision: 'block', reason: message }
            : {}
          : { hookSpecificOutput: { hookEventName: name, additionalContext: message } },
    };
  },
};

/**
 * Decode one hook input from `engine` into the event the successor acts on.
 *
 * Copilot input names no event, so `options.eventName` (`sessionStart`,
 * `userPromptSubmitted` or `agentStop`, from the hook's `--event`) is required
 * for `copilot` and refused for other engines. A Copilot input must carry a
 * nonblank `sessionId` and the field its declared event supplies (`source`,
 * `prompt` or boolean `stop_hook_active`); it normalizes to `SessionStart`,
 * `UserPromptSubmit` or `Stop` and renders `{ additionalContext: message }`
 * for non-Stop events, and for Stop `{ decision: 'block', reason: message }`
 * only when continuation is requested and `stop_hook_active` is false.
 *
 * Returns a normalized event when the input is eligible for a reminder, and
 * `null` when an Antigravity input is ignored or a Copilot input comes from a
 * subagent (`agentId` or `parentAgentId`); `hook` in `successor.mjs` answers
 * `null` with a quiet `{}`. Claude and Codex never return `null`.
 *
 * Throws when the session identifier is missing or blank (`conversationId`
 * for Antigravity, `sessionId` for Copilot, `session_id` for Claude and Codex;
 * input that is not an object counts as empty) and when the event name is
 * unsupported.
 *
 * Antigravity checks, in order: the identifier; ignore unless
 * `rootConversationId === conversationId`, before the event name is checked,
 * so any event from a non-root conversation is ignored; the event name; ignore
 * PreInvocation unless `invocationNum === 0`; ignore Stop unless
 * `executionNum === 0`, `continuationActive === false` and `fullyIdle === true`.
 *
 * A normalized event carries: `name` (`SessionStart`, `PreInvocation` or `Stop`
 * for Antigravity; `SessionStart`, `UserPromptSubmit` or `Stop` for other
 * engines); nonblank `session`; producer-supplied `transcript` when present
 * (`transcriptPath` for Antigravity and Copilot, `transcript_path` for Claude
 * and Codex);
 * `ownerTranscript(log)`, returning the Antigravity full-transcript sibling or
 * the recorded log as supplied for other engines; and synchronous
 * `output(message, continueOnStop)`. Antigravity events also carry `stepCount`
 * from `initialNumSteps` (invalid or absent values are treated as unknown by
 * delivery) and `persistent` (`true`), which selects locked delivery with retained
 * invocation history and adds the observe-recheck text to due non-Stop
 * reminders.
 *
 * `output(message, continueOnStop)` renders: for Antigravity non-Stop,
 * `{ injectSteps: [{ systemMessage: { systemMessage: message } }] }`; for
 * Antigravity Stop, `{ decision: 'continue', reason: message }` when
 * continuation is requested and `{}` otherwise; for Copilot non-Stop,
 * `{ additionalContext: message }`; for Claude and Codex non-Stop,
 * `{ hookSpecificOutput: { hookEventName: name, additionalContext: message } }`;
 * and for Copilot, Claude and Codex Stop, `{ decision: 'block', reason: message }`
 * only when continuation is requested and `stop_hook_active` is false (falsy
 * for Claude and Codex), otherwise `{}`.
 *
 * See skills/successor/references/mechanics.md#hook-reminders.
 */
export function decodeHookEvent(engine, value, { eventName } = {}) {
  const event = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  if (engine === 'copilot') return adapters.copilot(event, eventName);
  if (eventName !== undefined) throw new Error(`--event applies only to Copilot hooks, not ${engine}`);
  return engine === 'antigravity' ? adapters.antigravity(event) : adapters.legacy(event);
}

/**
 * Parse raw stdin bytes for one hook invocation. For Copilot, refuse invalid
 * UTF-8 anywhere in the payload and repeated JSON members at any depth
 * (including escaped equivalents) before event decoding, lookup, or counting.
 * Other engines keep standard UTF-8 JSON parsing.
 */
export function parseHookInput(engine, bytes) {
  const raw = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const text = raw.toString('utf8');
  if (engine !== 'copilot') return JSON.parse(text);
  if (!Buffer.from(text).equals(raw)) throw new Error('Copilot hook input is not valid UTF-8');
  const value = JSON.parse(text);
  if (repeatedMember(text)) throw new Error('Copilot hook input repeats a JSON member');
  return value;
}
