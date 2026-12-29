// Retained succession chains. This module owns the v1 state and session-pointer
// formats. Unknown versions or invalid state are errors, never a fresh chain.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalLocation, hostContext, isWithin, LOCAL_DIRECTORY, localDirectory, machineBase } from './paths.mjs';
import {
  assessSuccession,
  ENGINES,
  environmentSession,
  establishLog,
  locateLog,
  mergeObservation,
  observationFor,
  readCounts,
  readSessionIdentity,
  readSessionText,
  resolveSessionLog,
  UUID_PATTERN,
  writeCounts,
} from './succession.mjs';
import {
  antigravityHookDefinitions,
  COPILOT_HOOK_EVENTS,
  COPILOT_HOOK_TIMEOUT_SEC,
  decodeHookEvent,
} from './successor-hook-events.mjs';
import { withChainLock, withHookLock } from './successor-lock.mjs';
import {
  amendTransferSources,
  captureSources,
  committedAmendment,
  freezeSources,
  reconcileSource,
  verifyFrozenSources,
  verifyCurrentSource,
} from './successor-instructions.mjs';
import { cancelledTitle, retainRecovery, verifyRecoveryRetry } from './successor-recovery.mjs';

const FORMAT = 'agent-workflow succession chain';
const STATES = ['active', 'transferring', 'disabled', 'complete'];
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const assert = (yes, message) => {
  if (!yes) throw new Error(message);
};
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
export const controlFile = (root) => path.join(root, 'state.json');
export function limits(compactions = 3, turns = 40) {
  for (const n of [compactions, turns])
    assert(Number.isSafeInteger(n) && n > 0, 'thresholds must be positive safe integers');
  return { 'compaction-threshold': compactions, 'turn-threshold': turns };
}
function identity(v) {
  return (
    object(v) &&
    ENGINES.includes(v.engine) &&
    text(v.session) &&
    ID.test(v.session) &&
    typeof v.log === 'string' &&
    path.isAbsolute(v.log)
  );
}
function regular(file) {
  assert(fs.lstatSync(file).isFile(), `${file} must be a regular file, not a link`);
  return fs.readFileSync(file, 'utf8');
}
function atomic(file, value) {
  if (fs.existsSync(file)) regular(file);
  const tmp = `${file}.${uuid()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
export function readChain(root) {
  const file = controlFile(root);
  let s;
  try {
    s = JSON.parse(regular(file));
  } catch (e) {
    throw new Error(`cannot read ${file}: ${e.message}; preserve and repair the record`, { cause: e });
  }
  assert(object(s) && s.format === FORMAT && s.version === 1, `${file}: unsupported succession format/version`);
  assert(
    text(s.id) && ID.test(s.id) && text(s.task) && !/[\r\n\x00-\x1f]/.test(s.task),
    `${file}: invalid chain identity/task`,
  );
  assert(s.root === fs.realpathSync(root) && path.isAbsolute(s.workspace), `${file}: root/workspace identity mismatch`);
  assert(
    STATES.includes(s.status) && Number.isSafeInteger(s.generation) && s.generation >= 1,
    `${file}: invalid lifecycle`,
  );
  assert(
    identity(s.owner) && Array.isArray(s.retired) && s.retired.every(identity),
    `${file}: invalid session identity`,
  );
  if (s.antigravityHookDelivery !== undefined) {
    const delivered = s.antigravityHookDelivery;
    assert(
      object(delivered) &&
        Object.entries(delivered).every(
          ([session, delivery]) =>
            ID.test(session) &&
            object(delivery) &&
            Object.entries(delivery).every(
              ([name, value]) =>
                [
                  'invocationStepCount',
                  'remindedTurn',
                  'remindedCompactionCount',
                  'continuedTurn',
                  'continuedInvocationStepCount',
                ].includes(name) &&
                Number.isSafeInteger(value) &&
                value >= -1,
            ),
        ),
      `${file}: invalid Antigravity hook delivery history`,
    );
  }
  assert(text(s.createdAt) && text(s.updatedAt) && object(s.thresholds), `${file}: missing timestamps/thresholds`);
  assert(
    Object.hasOwn(s.thresholds, 'compaction-threshold') && Object.hasOwn(s.thresholds, 'turn-threshold'),
    `${file}: missing threshold values`,
  );
  limits(s.thresholds['compaction-threshold'], s.thresholds['turn-threshold']);
  assert(typeof s.counts === 'string' && path.isAbsolute(s.counts), `${file}: invalid counts path`);
  const allowedCounts = s.runRoot
    ? path.join(s.runRoot, 'control', 'coordinator-counts.json')
    : path.join(s.root, 'counts.json');
  assert(s.counts === allowedCounts, `${file}: unexpected counts path`);
  assert(
    s.runRoot === null || (path.isAbsolute(s.runRoot) && s.root === path.join(s.runRoot, 'control', 'successor')),
    `${file}: invalid Run root`,
  );
  if (s.transfer !== null) {
    const t = s.transfer;
    assert(
      object(t) &&
        text(t.nonce) &&
        ID.test(t.nonce) &&
        ['prepared', 'yielded', 'confirmed', 'cancelled'].includes(t.phase),
      `${file}: invalid transfer`,
    );
    assert(
      s.status === 'transferring' && t.generation === s.generation + 1 && text(t.handoff),
      `${file}: transfer/lifecycle mismatch`,
    );
    assert(t.handoff === path.join(s.root, 'handoffs', t.nonce, 'handoff.md'), `${file}: invalid handoff path`);
    assert(
      t.phase !== 'confirmed' ||
        (identity(t.successor) && t.successor.session !== s.owner.session && text(t.confirmation)),
      `${file}: invalid confirmation`,
    );
    const revision = t.revision === undefined ? 0 : t.revision;
    const amendments = t.amendments === undefined ? [] : t.amendments;
    assert(
      Number.isSafeInteger(revision) && revision >= 0 && Array.isArray(amendments) && amendments.length === revision,
      `${file}: invalid transfer revision history`,
    );
    for (const [i, amendment] of amendments.entries()) {
      assert(object(amendment) && amendment.revision === i + 1, `${file}: invalid amendment revision`);
    }
    const acknowledged = t.acknowledgedRevision === undefined ? 0 : t.acknowledgedRevision;
    assert(
      Number.isSafeInteger(acknowledged) &&
        acknowledged >= 0 &&
        acknowledged <= revision &&
        (t.acknowledgedRevision === undefined || t.phase === 'confirmed'),
      `${file}: invalid acknowledged revision`,
    );
    if (t.confirmations !== undefined) {
      assert(
        t.phase === 'confirmed' && Array.isArray(t.confirmations) && t.confirmations.length > 0,
        `${file}: invalid confirmation history`,
      );
      let prior = -1;
      for (const [i, confirmation] of t.confirmations.entries()) {
        assert(
          object(confirmation) &&
            Number.isSafeInteger(confirmation.revision) &&
            confirmation.revision > prior &&
            confirmation.revision <= acknowledged &&
            /^[a-f0-9]{64}$/.test(confirmation.sha256) &&
            confirmation.file ===
              (i === 0
                ? t.confirmation
                : path.join(path.dirname(t.handoff), 'revisions', String(confirmation.revision), 'confirmation.md')),
          `${file}: invalid confirmation revision history`,
        );
        prior = confirmation.revision;
      }
      assert(
        prior === acknowledged &&
          t.confirmations[0].file === path.join(path.dirname(t.handoff), 'confirmation.md') &&
          (!t.confirmationSha256 || t.confirmations[0].sha256 === t.confirmationSha256),
        `${file}: confirmation history differs from acknowledgment`,
      );
    }
    assert(
      t.phase !== 'cancelled' ||
        (t.cancellation?.action === 'cancel-transfer' &&
          t.cancellation.nonce === t.nonce &&
          s.recoveries?.some((r) => r.record?.sha256 === t.cancellation.record?.sha256)),
      `${file}: missing cancellation evidence`,
    );
  } else assert(s.status !== 'transferring', `${file}: missing transfer`);
  if (s.recoveries !== undefined)
    assert(
      Array.isArray(s.recoveries) &&
        s.recoveries.every(
          (r) =>
            object(r) &&
            ['cancel-transfer', 'resume-cancelled', 'finish-transfer'].includes(r.action) &&
            text(r.nonce) &&
            ID.test(r.nonce) &&
            Number.isSafeInteger(r.generation) &&
            r.generation >= 1 &&
            r.generation <= s.generation &&
            identity(r.predecessor) &&
            text(r.at) &&
            /^[a-f0-9]{64}$/.test(r.record?.sha256) &&
            r.record.file === path.join(s.root, 'recovery', `${r.record.sha256}.json`) &&
            Number.isSafeInteger(r.record.bytes) &&
            r.record.bytes > 0,
        ),
      `${file}: invalid recovery history`,
    );
  if (s.lastRetirement !== undefined) {
    const r = s.lastRetirement;
    assert(
      object(r) && text(r.nonce) && ID.test(r.nonce) && r.generation === s.generation && r.generation >= 2,
      `${file}: invalid committed retirement`,
    );
    assert(
      identity(r.predecessor) &&
        identity(r.successor) &&
        matches(r.successor, s.owner) &&
        !matches(r.predecessor, r.successor) &&
        s.retired.some((v) => matches(v, r.predecessor)),
      `${file}: retirement/owner mismatch`,
    );
    const retiredTitle = titles({ ...s, generation: r.generation - 1 }).retired;
    // Earlier chains committed DEAD labels. Read their immutable history without
    // allowing that former label for a new retirement.
    assert(
      text(r.at) && [retiredTitle, retiredTitle.replace(/^RETIRED — /, 'DEAD — ')].includes(r.title),
      `${file}: invalid retirement title/time`,
    );
  }
  return s;
}
function save(s) {
  s.updatedAt = now();
  atomic(controlFile(s.root), s);
  return s;
}
function matches(a, b) {
  return a.engine === b.engine && a.session === b.session;
}
function owner(s, caller) {
  assert(matches(s.owner, caller), 'only the recorded current owner can perform this action');
}
export function sessionPointer(engine, session, host = hostContext()) {
  assert(ENGINES.includes(engine) && typeof session === 'string' && ID.test(session), 'invalid engine/session');
  return path.join(machineBase(host), 'successions', 'sessions', `${engine}-${session}.json`);
}
function readPointer(file, engine) {
  const p = JSON.parse(regular(file));
  assert(
    object(p) &&
      p.version === 1 &&
      p.engine === engine &&
      typeof p.session === 'string' &&
      typeof p.root === 'string' &&
      path.isAbsolute(p.root),
    `${file}: invalid session pointer`,
  );
  return p;
}
export function lookup(engine, session, host = hostContext()) {
  const file = sessionPointer(engine, session, host);
  if (!fs.existsSync(file)) return null;
  const p = readPointer(file, engine);
  assert(p.session === session, `${file}: invalid session pointer`);
  return readChain(p.root);
}
/**
 * The recorded session id that a command's `session` names. An exact match
 * wins; otherwise a UUID names the only recorded id that differs in case, and
 * several such ids are refused. Anything else is returned as given, so the
 * caller's own exact check refuses it.
 */
function recordedSpelling(session, recorded) {
  if (recorded.includes(session) || !UUID_PATTERN.test(session)) return session;
  const variants = [...new Set(recorded.filter((id) => id.toLowerCase() === session.toLowerCase()))];
  assert(
    variants.length < 2,
    `session ${session} is ambiguous: it differs only in case from ${variants.join(', ')}; supply the exact id`,
  );
  return variants[0] ?? session;
}
/**
 * A chain command's caller under the spelling the chain records for its owner,
 * designated successor or a retired session of the same engine. Only the
 * spelling changes; the command still checks what that session may do.
 */
export function recordedParticipant(s, caller) {
  const participants = [s.owner, s.transfer?.successor, ...s.retired].filter((p) => p?.engine === caller.engine);
  return {
    ...caller,
    session: recordedSpelling(
      caller.session,
      participants.map((p) => p.session),
    ),
  };
}
/**
 * `lookup` for a command's caller, whose id may differ in case from the
 * recorded one. Exact UUID hits and opaque ids avoid listing the directory;
 * pointer names are listed only when a UUID has no exact pointer or opens a
 * differently cased variant on a case-insensitive disk. Hooks use the exact
 * `lookup`.
 */
export function lookupCaller(engine, session, host = hostContext()) {
  const file = sessionPointer(engine, session, host);
  if (!UUID_PATTERN.test(session)) return lookup(engine, session, host);
  if (fs.existsSync(file)) {
    const p = readPointer(file, engine);
    if (p.session === session) return readChain(p.root);
    assert(p.session.toLowerCase() === session.toLowerCase(), `${file}: invalid session pointer`);
  }
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) return null;
  const [prefix, suffix] = [`${engine}-`, '.json'];
  const recorded = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && name.endsWith(suffix))
    .map((name) => name.slice(prefix.length, -suffix.length));
  return lookup(engine, recordedSpelling(session, recorded), host);
}
export function register(s, caller, host = hostContext()) {
  const existing = lookup(caller.engine, caller.session, host);
  assert(
    !existing || existing.id === s.id || ['disabled', 'complete'].includes(existing.status),
    'this session already belongs to another active succession chain',
  );
  const file = sessionPointer(caller.engine, caller.session, host);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomic(file, { version: 1, engine: caller.engine, session: caller.session, root: s.root });
}
function resolveTranscript(log) {
  // Codex can supply an extended Windows path. Node's JS resolver treats its drive as a directory.
  return process.platform === 'win32' && log.startsWith('\\\\?\\') ? fs.realpathSync.native(log) : fs.realpathSync(log);
}
// Callers may supply an explicit log after locate's marker fallback. Its root
// identity still has to match the caller; a parent's/subagent's log is refused.
export function currentSession({ engine, session, log, host = hostContext() }) {
  assert(ENGINES.includes(engine), `engine must be ${ENGINES.join(', ')}`);
  const given = session ?? environmentSession(engine, host.env);
  if (!log) {
    const found = locateLog({ engine, home: host.home, env: host.env, session: given });
    log = found.log;
    session = found.session;
  } else session = given;
  const admitted = resolveSessionLog(engine, log, host);
  assert(
    text(session),
    'current session identity is unavailable; use succession.mjs marker and locate, then supply --session and --log',
  );
  // The Copilot log is already resolved; resolving it again could follow a changed link.
  log = engine === 'copilot' ? admitted : resolveTranscript(log);
  const observed = readSessionIdentity(engine, readSessionText(engine, log), log);
  const established = establishLog(engine, log, observed, session);
  assert(established.ok, `cannot establish current session: ${established.reason}`);
  return { engine, session: observed.session, log };
}
function localStorage(workspace) {
  const local = localDirectory(workspace);
  if (!fs.existsSync(local)) return false;
  assert(
    fs.lstatSync(local).isDirectory() && !fs.lstatSync(local).isSymbolicLink(),
    `${local} is not a plain directory`,
  );
  const tracked = spawnSync('git', ['-C', workspace, 'ls-files', '--', LOCAL_DIRECTORY], { encoding: 'utf8' });
  const ignored = spawnSync('git', ['-C', workspace, 'check-ignore', '-q', '--', `${LOCAL_DIRECTORY}/`]);
  assert(
    tracked.status === 0 && tracked.stdout.trim() === '' && ignored.status === 0,
    `${local} must be wholly untracked and the directory itself ignored`,
  );
  return true;
}
export function initialize({
  caller,
  workspace,
  task,
  storage = 'auto',
  runRoot = null,
  compactions,
  turns,
  host = hostContext(),
}) {
  const thresholds = limits(compactions, turns);
  assert(text(task) && !/[\r\n\x00-\x1f]/.test(task), 'task must be a nonempty single-line title');
  assert(['auto', 'local', 'external'].includes(storage), 'storage must be auto, local or external');
  workspace = fs.realpathSync(workspace);
  const existing = lookup(caller.engine, caller.session, host);
  if (existing?.status === 'disabled' && existing.workspace === workspace && existing.task === task) {
    owner(existing, caller);
    return withChainLock(existing.root, () => {
      const s = readChain(existing.root);
      assert(s.status === 'disabled', 'chain changed while re-enabling; inspect its current state');
      observeState(s);
      s.status = 'active';
      return save(s);
    });
  }
  if (existing && !['disabled', 'complete'].includes(existing.status)) {
    assert(
      existing.workspace === workspace && existing.task === task,
      'session already has a chain; use its root or disable it before starting another task',
    );
    assert(existing.status === 'active', `chain is ${existing.status}; use its recorded recovery/continuation`);
    return existing; // Re-invocation never resets counts or overwrites policy.
  }
  const id = uuid();
  let root;
  if (runRoot) {
    runRoot = fs.realpathSync(runRoot);
    assert(
      localStorage(workspace) && isWithin(path.join(localDirectory(workspace), 'runs'), runRoot),
      'Run records must be inside this checkout’s established local runs directory',
    );
    root = path.join(runRoot, 'control', 'successor');
  } else {
    const local = storage !== 'external' && localStorage(workspace);
    assert(
      storage !== 'local' || local,
      'local storage is not established; use external storage or establish the ignored directory first',
    );
    root = local
      ? path.join(localDirectory(workspace), 'successions', id)
      : path.join(machineBase(host), 'successions', id);
  }
  assert(canonicalLocation(root) === root, `succession root crosses a symlink: ${root}`);
  assert(
    !fs.existsSync(controlFile(root)),
    `succession state already exists at ${root}; read it instead of reinitializing`,
  );
  fs.mkdirSync(root, { recursive: true });
  const s = {
    format: FORMAT,
    version: 1,
    id,
    task,
    root,
    workspace,
    runRoot,
    counts: runRoot ? path.join(runRoot, 'control', 'coordinator-counts.json') : path.join(root, 'counts.json'),
    status: 'active',
    generation: 1,
    owner: caller,
    retired: [],
    transfer: null,
    thresholds,
    createdAt: now(),
    updatedAt: now(),
  };
  return withChainLock(root, () => {
    observeState(s);
    save(s);
    register(s, caller, host);
    return s;
  });
}
function observeState(s, caller = s.owner) {
  const before = readCounts(s.counts);
  // Every caller holds the chain lock, which also serializes the producer-log index.
  const obs = observationFor(caller.engine, caller.log, readSessionText(caller.engine, caller.log), before, {
    producerIndexFile: path.join(s.root, 'antigravity-producer-logs.json'),
  });
  assert(obs.session === caller.session, 'observed log no longer belongs to the recorded session');
  const counts = mergeObservation(before, { engine: caller.engine, log: caller.log, observation: obs });
  writeCounts(s.counts, counts);
  return { countsReport: assessSuccession(counts, s.thresholds), lastStep: obs.lastStep };
}
export function titles(s) {
  const label = `${s.task} [${s.id.slice(0, 8)}]`;
  return {
    current: `CURRENT — ${label} #${s.generation}`,
    successor: `STARTING — ${label} #${s.generation + 1}`,
    retired: `RETIRED — ${label} #${s.generation} → #${s.generation + 1}`,
    ...(s.transfer ? { cancelledSuccessor: cancelledTitle(s) } : {}),
  };
}
export function report(s) {
  const counts = readCounts(s.counts);
  // An observation may have persisted before a failed ownership commit.
  // State, not the most recently observed log, selects the current owner.
  const entry = counts.sessions.find((v) => v.session === s.owner.session);
  assert(entry?.engine === s.owner.engine && entry.log === s.owner.log, 'counts do not establish the committed owner');
  const countsReport = assessSuccession({ ...counts, current: s.owner.session }, s.thresholds);
  // Keep staged observations in the raw evidence, not in predecessor history.
  countsReport.earlierSessions = countsReport.earlierSessions.filter(
    (v) => v.session !== s.transfer?.successor?.session,
  );
  return {
    ...s,
    ...(s.transfer ? { transfer: { ...s.transfer, next: transferNext(s.transfer) } } : {}),
    titles: titles(s),
    continuation: path.join(s.root, 'continuation.md'),
    countsReport,
  };
}
// Phase guidance only: the named command still checks its own preconditions,
// and new predecessor input first needs amend-transfer by the predecessor.
function transferNext(t) {
  if (t.phase === 'prepared') return { actor: 'predecessor', command: 'yield' };
  if (t.phase === 'yielded') return { actor: 'successor', command: 'accept' };
  if (t.phase === 'cancelled') return { actor: 'predecessor', command: 'resume-cancelled' };
  return (t.acknowledgedRevision ?? 0) < (t.revision ?? 0)
    ? { actor: 'successor', command: 'reconfirm' }
    : { actor: 'predecessor', command: 'retire' };
}
function retirementReceipt(s) {
  const r = s.lastRetirement;
  atomic(path.join(s.root, 'handoffs', r.nonce, 'retirement.json'), r);
}
// Every retained acknowledgment must still have its committed bytes. Legacy
// confirmed records without history fall back to their single stored hash.
function verifyConfirmations(t) {
  const digest = (file) => crypto.createHash('sha256').update(regular(file)).digest('hex');
  const history =
    t.confirmations ??
    (t.confirmationSha256 ? [{ revision: 0, file: t.confirmation, sha256: t.confirmationSha256 }] : []);
  for (const c of history)
    assert(
      digest(c.file) === c.sha256,
      `confirmation for revision ${c.revision} changed after acknowledgment; reconcile it before transfer`,
    );
  return history.at(-1)?.file ?? t.confirmation;
}
function applyUpdate(root, caller, action, options = {}, host = hostContext()) {
  const s = readChain(root);
  if (
    action === 'resume-cancelled' &&
    s.status === 'active' &&
    s.lastCancellation?.nonce === options.nonce &&
    s.lastCancellation.generation === s.generation
  ) {
    owner(s, caller);
    verifyRecoveryRetry(s, s.lastCancellation, options.recordFile);
    return s;
  }
  if (action === 'finish-transfer' && s.lastRetirement?.nonce === options.nonce) {
    assert(
      s.lastRetirement.recovery?.action === 'finish-transfer' && matches(s.lastRetirement.successor, caller),
      'only the designated successor can retry its committed recovery receipt',
    );
    assert(options.retiredTitle === s.lastRetirement.title, 'retry requires the committed RETIRED title');
    verifyRecoveryRetry(s, s.lastRetirement.recovery, options.recordFile);
    retirementReceipt(s);
    return s;
  }
  if (action === 'retire' && s.lastRetirement?.nonce === options.nonce) {
    assert(
      matches(s.lastRetirement.predecessor, caller),
      'only the committed predecessor can retry its retirement receipt',
    );
    assert(options.retiredTitle === s.lastRetirement.title, 'retry requires the committed RETIRED title');
    retirementReceipt(s);
    return s; // Repair a missing receipt; never repeat the ownership transition.
  }
  if (action === 'reconfirm' && s.transfer?.phase === 'confirmed' && s.transfer.nonce === options.nonce) {
    const history = s.transfer.confirmations ?? [];
    const i = history.findIndex((c) => c.revision === options.revision);
    if (i > 0 && history[i - 1].revision === options.expectedAcknowledgedRevision) {
      assert(matches(s.transfer.successor, caller), 'only the designated successor can reconfirm');
      verifyFrozenSources(s);
      verifyConfirmations(s.transfer);
      return s; // Exact retry of a committed acknowledgment.
    }
  }
  if (action === 'amend-transfer' && s.transfer?.nonce === options.nonce && committedAmendment(s, options)) {
    owner(s, caller);
    return s; // Exact retry; never recapture or republish.
  }
  if (!['accept', 'reconfirm', 'finish-transfer'].includes(action)) owner(s, caller);
  if (action === 'capture') {
    assert(
      s.status === 'active',
      'capture instructions only while active; reconcile an existing frozen transfer first',
    );
    s.instructionSource = captureSources(s, options);
  } else if (action === 'reconcile-source') {
    assert(
      s.status === 'active',
      'reconcile source limitations only while active; this does not recover a frozen transfer',
    );
    s.instructionSource = reconcileSource(s, options);
  } else if (action === 'observe') {
    assert(s.status === 'active', `cannot observe as active owner while ${s.status}`);
    observeState(s);
  } else if (action === 'policy') {
    assert(s.status === 'active', 'change policy only while active');
    s.thresholds = limits(
      options.compactions ?? s.thresholds['compaction-threshold'],
      options.turns ?? s.thresholds['turn-threshold'],
    );
    observeState(s);
  } else if (['disable', 'complete'].includes(action)) {
    assert(s.status === 'active', 'resolve the transfer before disabling or completing the chain');
    s.status = action === 'disable' ? 'disabled' : 'complete';
  } else if (action === 'prepare') {
    assert(s.status === 'active', 'a transfer already exists or the chain is inactive');
    observeState(s);
    s.instructionSource = captureSources(s);
    const content = regular(path.join(root, 'continuation.md'));
    assert(content.trim(), 'write the continuation record before preparing transfer');
    const nonce = uuid();
    const dir = path.join(root, 'handoffs', nonce);
    fs.mkdirSync(dir, { recursive: true });
    const instructions = freezeSources(s, dir);
    fs.writeFileSync(path.join(dir, 'handoff.md'), content, { flag: 'wx', mode: 0o600 });
    s.status = 'transferring';
    s.transfer = {
      nonce,
      phase: 'prepared',
      generation: s.generation + 1,
      handoff: path.join(dir, 'handoff.md'),
      handoffSha256: crypto.createHash('sha256').update(content).digest('hex'),
      instructions,
      successor: null,
      confirmation: null,
    };
  } else if (action === 'amend-transfer') {
    assert(
      ['prepared', 'yielded', 'confirmed'].includes(s.transfer?.phase) && s.transfer.nonce === options.nonce,
      'amend-transfer requires this prepared, yielded or confirmed transfer nonce',
    );
    amendTransferSources(s, options);
  } else if (action === 'cancel-transfer') {
    assert(
      s.transfer?.nonce === options.nonce && ['prepared', 'yielded', 'cancelled'].includes(s.transfer.phase),
      'cancel-transfer requires this prepared or yielded nonce; confirmed transfers cannot be cancelled',
    );
    if (s.transfer.phase === 'cancelled') {
      verifyRecoveryRetry(s, s.transfer.cancellation, options.recordFile);
      return s;
    }
    const evidence = retainRecovery(s, caller, action, options.recordFile, titles(s));
    s.recoveries = [...(s.recoveries ?? []), evidence];
    s.transfer.cancellation = evidence;
    s.transfer.phase = 'cancelled'; // Invalidate accept before any return to task work.
  } else if (action === 'resume-cancelled') {
    assert(
      s.transfer?.nonce === options.nonce && s.transfer.phase === 'cancelled',
      'resume-cancelled requires the invalidated transfer nonce',
    );
    const evidence = retainRecovery(s, caller, action, options.recordFile, titles(s));
    // New input that prevented the old transfer is captured before work resumes.
    s.instructionSource = captureSources(s);
    observeState(s);
    s.recoveries = [...(s.recoveries ?? []), evidence];
    s.lastCancellation = evidence;
    s.transfer = null;
    s.status = 'active';
  } else if (action === 'yield') {
    assert(
      s.transfer?.phase === 'prepared' && s.transfer.nonce === options.nonce,
      'yield requires the prepared transfer nonce',
    );
    verifyFrozenSources(s);
    verifyCurrentSource(s);
    s.transfer.phase = 'yielded';
  } else if (action === 'accept') {
    assert(
      s.transfer?.phase === 'yielded' && s.transfer.nonce === options.nonce,
      'accept requires a yielded transfer with the matching nonce',
    );
    assert(
      !matches(s.owner, caller) && !s.retired.some((r) => matches(r, caller)),
      'a successor must be a fresh session',
    );
    assert(
      !readCounts(s.counts).sessions.some((r) => r.session === caller.session),
      'successor session was already used in this chain',
    );
    assert(
      !(s.recoveries ?? []).some(
        (r) => ['cancel-transfer', 'resume-cancelled'].includes(r.action) && matches(r.successor ?? {}, caller),
      ),
      'a cancelled successor must not be reused',
    );
    const confirmation = path.join(path.dirname(s.transfer.handoff), 'confirmation.md');
    const instructions = verifyFrozenSources(s);
    const confirmationText = regular(confirmation);
    assert(
      confirmationText.includes(instructions.sha256),
      `record continuity, instruction-source digest and UI verification in ${confirmation} before accepting`,
    );
    for (const amendment of s.transfer.amendments ?? [])
      for (const id of [...amendment.newEntryIds, ...(amendment.newLimitationIds ?? [])]) {
        assert(
          confirmationText.includes(id),
          `record the disposition of amended entry ${id} in ${confirmation} before accepting`,
        );
      }
    register(s, caller, host);
    s.transfer.successor = caller;
    s.transfer.confirmation = confirmation;
    s.transfer.confirmationSha256 = crypto.createHash('sha256').update(confirmationText).digest('hex');
    s.transfer.acknowledgedRevision = s.transfer.revision ?? 0;
    s.transfer.confirmations = [
      { revision: s.transfer.acknowledgedRevision, file: confirmation, sha256: s.transfer.confirmationSha256 },
    ];
    s.transfer.phase = 'confirmed';
  } else if (action === 'reconfirm') {
    const t = s.transfer;
    assert(t?.phase === 'confirmed' && t.nonce === options.nonce, 'reconfirm requires the confirmed transfer nonce');
    assert(matches(t.successor, caller), 'only the designated successor can reconfirm');
    assert(
      Number.isSafeInteger(options.revision) && options.revision === (t.revision ?? 0),
      'reconfirm must name the current transfer revision',
    );
    const previous = t.acknowledgedRevision ?? 0;
    assert(
      Number.isSafeInteger(options.expectedAcknowledgedRevision) && options.expectedAcknowledgedRevision === previous,
      'expected acknowledged revision must match the previous acknowledgment',
    );
    assert(options.revision > previous, 'current transfer revision is already acknowledged');
    const instructions = verifyFrozenSources(s);
    const file = path.join(path.dirname(t.handoff), 'revisions', String(options.revision), 'confirmation.md');
    const content = regular(file);
    assert(content.includes(instructions.sha256), 'reconfirmation must name the current instruction-source digest');
    for (const amendment of t.amendments.filter((v) => v.revision > previous))
      for (const id of [...amendment.newEntryIds, ...(amendment.newLimitationIds ?? [])]) {
        assert(content.includes(id), `record the disposition of amended entry ${id} before reconfirming`);
      }
    verifyConfirmations(t);
    const history = t.confirmations ?? [
      {
        revision: previous,
        file: t.confirmation,
        sha256: t.confirmationSha256 ?? crypto.createHash('sha256').update(regular(t.confirmation)).digest('hex'),
      },
    ];
    t.confirmations = [
      ...history,
      { revision: options.revision, file, sha256: crypto.createHash('sha256').update(content).digest('hex') },
    ];
    t.acknowledgedRevision = options.revision;
  } else if (action === 'retire' || action === 'finish-transfer') {
    assert(
      s.transfer?.phase === 'confirmed' && s.transfer.nonce === options.nonce,
      'retire requires the successor’s matching confirmation',
    );
    assert(
      options.retiredTitle === titles(s).retired,
      'verify the predecessor’s exact RETIRED title in Orca, then pass it with --retired-title',
    );
    assert(
      (s.transfer.acknowledgedRevision ?? 0) === (s.transfer.revision ?? 0),
      `the designated successor must reconfirm transfer revision ${s.transfer.revision} before ownership transfers; its acknowledgment covers revision ${s.transfer.acknowledgedRevision ?? 0}`,
    );
    const acknowledged = verifyFrozenSources(s);
    verifyCurrentSource(s);
    const latest = verifyConfirmations(s.transfer);
    if (action === 'finish-transfer') {
      assert(
        regular(latest).includes(acknowledged.sha256),
        'confirmed instruction evidence is missing from the confirmation',
      );
    }
    const recovery =
      action === 'finish-transfer' ? retainRecovery(s, caller, action, options.recordFile, titles(s)) : null;
    // All fallible log observation precedes the ownership commit. The counts
    // file may advance first; report() still selects the committed owner.
    observeState(s, s.transfer.successor);
    s.lastRetirement = {
      nonce: s.transfer.nonce,
      generation: s.transfer.generation,
      predecessor: s.owner,
      successor: s.transfer.successor,
      title: options.retiredTitle,
      at: now(),
    };
    if (recovery) {
      s.lastRetirement.recovery = recovery;
      s.recoveries = [...(s.recoveries ?? []), recovery];
    }
    s.retired.push(s.owner);
    s.owner = s.transfer.successor;
    s.generation = s.transfer.generation;
    s.transfer = null;
    s.status = 'active';
    save(s); // The sole ownership commit; the receipt below is derived evidence.
    retirementReceipt(s);
    return s;
  } else throw new Error(`unknown succession action ${action}`);
  return save(s);
}

export function update(root, caller, action, options = {}, host = hostContext()) {
  return withChainLock(root, () => applyUpdate(root, caller, action, options, host));
}

function matchesHookTranscript(transcript, expected) {
  const actual = resolveTranscript(transcript);
  if (actual === expected) return true;
  // Claude can vary the casing of a Windows project folder (D--code vs d--code).
  // Case-sensitive directories can contain both names, so verify file identity.
  if (process.platform !== 'win32' || actual.toLowerCase() !== expected.toLowerCase()) return false;
  const a = fs.statSync(actual, { bigint: true });
  const b = fs.statSync(expected, { bigint: true });
  return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

function verifyHookTranscript(event, s) {
  if (event.transcript)
    assert(
      matchesHookTranscript(event.transcript, event.ownerTranscript(s.owner.log)),
      'hook transcript differs from the recorded session log',
    );
}

function hookReminder(s, event, caller, skill, observe) {
  const { name } = event;
  let message;
  let continueOnStop = false;
  if (!matches(s.owner, caller) && !matches(s.transfer?.successor ?? {}, caller)) {
    message = `This session is retired from succession chain ${s.id}. Its current owner is ${s.owner.engine}/${s.owner.session}. Do not resume its task here. Records: ${s.root}.`;
  } else if (s.status === 'transferring') {
    message =
      `Succession transfer ${s.transfer.nonce} is ${s.transfer.phase}. Load ${skill}; read ${controlFile(s.root)}. ` +
      (s.transfer.phase === 'cancelled'
        ? 'Follow references/recovery.md to reconcile UI and run resume-cancelled. Start no task work until that command commits the predecessor active again.'
        : 'Preserve the yield/confirmation/retirement boundary; start no task work until ownership transfers.');
  } else {
    try {
      verifyHookTranscript(event, s);
      const counts = observe();
      const due = counts.due;
      const unverified = counts.turns.unverified;
      const unobservableCompactions = !counts.compactions.observable;
      // On Copilot, unverified turns alone would add a model step at every later
      // stop, so its prompt reminders report them instead.
      continueOnStop = due || (Boolean(unverified) && caller.engine !== 'copilot');
      const copilotLimitWarning =
        caller.engine === 'copilot' && name !== 'Stop'
          ? unverified && unobservableCompactions
            ? 'New turns are not being counted, so the turn limit will not trigger for the rest of this session. Some compactions are not being counted, so the compaction limit may not trigger. The user can request a handoff. '
            : unverified
              ? 'New turns are not being counted, so the turn limit will not trigger for the rest of this session; the user can request a handoff. '
              : unobservableCompactions
                ? 'Some compactions are not being counted, so the compaction limit may not trigger; the user can request a handoff. '
                : ''
          : '';
      const turnText = !unverified
        ? `${counts.turns.count}/${counts.turns.threshold} turns`
        : counts.turns.count > 0
          ? `${counts.turns.count}/${counts.turns.threshold} established turns (turn observation is unverified: ${unverified})`
          : `no established turn count (turn observation is unverified: ${unverified})`;
      const compactionText = counts.compactions.observable
        ? `${counts.compactions.count}/${counts.compactions.threshold} compactions`
        : counts.compactions.count > 0
          ? `${counts.compactions.count}/${counts.compactions.threshold} established compactions (other compactions not established: ${counts.compactions.unobservable})`
          : `compactions not established (threshold ${counts.compactions.threshold}: ${counts.compactions.unobservable})`;
      message =
        `Succession ${s.id}, observed in the session log: ${compactionText}, ${turnText}${counts.lowerBound ? ' (known lower bound)' : ''}. ` +
        `Load ${skill}; preserve ${path.join(s.root, 'continuation.md')}. ` +
        (due
          ? `Succession is due${unverified ? ' from established counts' : ''}. Start no new work batch; prepare and transfer at the next safe checkpoint.`
          : unverified
            ? 'This reminder establishes no due status and authorizes no transfer. ' +
              (name === 'Stop'
                ? 'Report the unverified turn observation and update the continuation record after consequential decisions.'
                : `${copilotLimitWarning}Run the helper observe check in this session before task work; do not add to counts from this reminder.`)
            : name === 'Stop'
              ? 'Update the continuation record after consequential decisions.'
              : `${copilotLimitWarning}This hook can run before the current prompt or compaction is written to the log. Run the helper observe check in this session before task work; use that result to decide whether succession is due. Do not add to counts from this reminder.`);
      if (event.persistent && due && name !== 'Stop') {
        message += ' Recheck the session log with the observe command before acting on a newly arrived event.';
      }
    } catch (e) {
      continueOnStop = true;
      message = `Succession observation is unverified: ${e.message}. Load ${skill}; preserve ${s.root} and report the blocker before new work. Do not reset counts.`;
    }
  }
  return { continueOnStop, message };
}

function observedAntigravityTurn(s, caller) {
  try {
    const session = readCounts(s.counts).sessions.find((entry) => matches(entry, caller));
    return (
      session?.turns.ids.reduce((latest, id) => {
        const step = /^step-(\d+)$/.exec(id);
        return step ? Math.max(latest, Number(step[1])) : latest;
      }, -1) ?? -1
    );
  } catch {
    return -1;
  }
}

function deliverAntigravityHook(root, event, caller, skill) {
  return withChainLock(root, () => {
    const s = readChain(root);
    if (['disabled', 'complete'].includes(s.status)) return {};
    const deliveries = s.antigravityHookDelivery ?? {};
    const prior = Object.hasOwn(deliveries, caller.session) ? deliveries[caller.session] : {};
    const priorStepCount = prior.invocationStepCount ?? -1;
    const stepCount = Number.isSafeInteger(event.stepCount) && event.stepCount >= 0 ? event.stepCount : -1;
    if (event.name === 'PreInvocation' && stepCount >= 0 && stepCount <= priorStepCount) return {};

    const next = { ...prior };
    const freshBoundary = event.name === 'PreInvocation' && stepCount > priorStepCount;
    if (freshBoundary) {
      // A continuation recorded before any corroborated boundary belongs to
      // boundary -1, so the first later fresh boundary can continue once.
      if (prior.continuedTurn !== undefined && prior.continuedInvocationStepCount === undefined) {
        next.continuedInvocationStepCount = priorStepCount;
      }
      next.invocationStepCount = stepCount;
    }

    let lastStep = -1;
    let compactions;
    let turnsUnverified = false;
    let continueOnStop;
    let message;
    try {
      ({ continueOnStop, message } = hookReminder(s, event, caller, skill, () => {
        const observed = observeState(s);
        lastStep = observed.lastStep;
        compactions = observed.countsReport.compactions;
        turnsUnverified = Boolean(observed.countsReport.turns.unverified);
        return observed.countsReport;
      }));
    } catch (error) {
      if (freshBoundary) {
        s.antigravityHookDelivery = { ...deliveries, [caller.session]: next };
        save(s);
      }
      throw error;
    }
    const turn = observedAntigravityTurn(s, caller);
    if (event.name === 'PreInvocation') {
      const promptMayBeUnflushed = freshBoundary && stepCount === lastStep + 1;
      const uncoveredDueCheckpoint =
        freshBoundary &&
        compactions !== undefined &&
        compactions.count >= compactions.threshold &&
        compactions.count > (prior.remindedCompactionCount ?? 0);
      const unverifiedFreshBoundary = freshBoundary && turnsUnverified;
      // An uncovered checkpoint, an unverified fresh invocation, or a first
      // invocation ahead of the transcript can require a reminder while the
      // established turn is unchanged.
      if (
        turn >= 0 &&
        turn === prior.remindedTurn &&
        stepCount <= lastStep + 1 &&
        !promptMayBeUnflushed &&
        !uncoveredDueCheckpoint &&
        !unverifiedFreshBoundary
      ) {
        if (freshBoundary) {
          s.antigravityHookDelivery = { ...deliveries, [caller.session]: next };
          save(s);
        }
        return {};
      }
      next.remindedTurn = turn;
      if (compactions) next.remindedCompactionCount = compactions.count;
    } else if (event.name === 'Stop') {
      const boundary = priorStepCount;
      const alreadyContinued =
        boundary >= 0 && prior.continuedInvocationStepCount !== undefined
          ? prior.continuedInvocationStepCount === boundary
          : prior.continuedTurn === turn;
      if (!continueOnStop || alreadyContinued) return {};
      next.continuedTurn = turn;
      if (boundary >= 0) next.continuedInvocationStepCount = boundary;
    }
    if (event.name !== 'SessionStart') s.antigravityHookDelivery = { ...deliveries, [caller.session]: next };
    save(s);
    return event.output(message, continueOnStop);
  });
}

// Hook adapters only observe registered sessions and return reminders. They
// never launch/rename/close an agent or interpret task content as authority.
// Active session hooks can wait for `.lock`; `lockWait` injects test hooks for that wait.
export async function hook(engine, input, { host = hostContext(), skill, eventName, lockWait } = {}) {
  const event = decodeHookEvent(engine, input, { eventName });
  if (!event) return {};
  const s = lookup(engine, event.session, host);
  if (!s || ['disabled', 'complete'].includes(s.status)) return {};
  const caller = { engine, session: event.session };
  if (event.persistent) return deliverAntigravityHook(s.root, event, caller, skill);
  const respond = (current, observe, received = event) => {
    if (['disabled', 'complete'].includes(current.status)) return {};
    const { continueOnStop, message } = hookReminder(current, received, caller, skill, observe);
    return event.output(message, continueOnStop);
  };
  const mayWait = s.status === 'active' && (matches(s.owner, caller) || matches(s.transfer?.successor ?? {}, caller));
  if (!mayWait) return respond(s, () => report(update(s.root, caller, 'observe', {}, host)).countsReport);

  const failWith = (error) => () => {
    throw error;
  };
  try {
    verifyHookTranscript(event, s);
  } catch (error) {
    return respond(s, failWith(error));
  }
  // The chain can change while the hook waits, so the answer comes from the
  // state read under the lock.
  let failed;
  try {
    return await withHookLock(
      s.root,
      () => respond(readChain(s.root), () => report(applyUpdate(s.root, caller, 'observe', {}, host)).countsReport),
      { ...lockWait, engine },
    );
  } catch (error) {
    failed = error;
  }
  // Without the lock or a readable state, one more read shows whether the chain
  // changed. If it did not, or cannot be read, the first error is the one to report.
  let current = s;
  try {
    current = readChain(s.root);
  } catch {
    // Report against the last valid state.
  }
  // The transcript was verified before the wait; a new error there must not replace the first.
  return respond(current, failWith(failed), { ...event, transcript: undefined });
}

export function hookConfig(engine, script, executable = process.execPath, platform = process.platform) {
  assert(ENGINES.includes(engine), `engine must be ${ENGINES.join(', ')}`);
  const quote = (v) => {
    if (platform !== 'win32') return `'${v.replaceAll("'", "'\\''")}'`;
    assert(
      !/["%!^&<>|\r\n]/.test(v),
      'Windows hook command path contains shell metacharacters; choose a safe installation path',
    );
    if (engine === 'codex' || engine === 'copilot') return `'${v.replaceAll("'", "''")}'`;
    return `"${v}"`;
  };
  // Codex executes Windows hooks in PowerShell, which needs & to invoke a quoted path.
  const invoke = platform === 'win32' && ['codex', 'copilot'].includes(engine) ? '& ' : '';
  const command = `${invoke}${quote(executable)} ${quote(script)} hook --engine ${engine}`;
  if (engine === 'antigravity') return antigravityHookDefinitions(command);
  if (engine === 'copilot') {
    const shell = platform === 'win32' ? 'powershell' : 'bash';
    return {
      version: 1,
      hooks: Object.fromEntries(
        Object.keys(COPILOT_HOOK_EVENTS).map((event) => [
          event,
          [{ type: 'command', [shell]: `${command} --event ${event}`, timeoutSec: COPILOT_HOOK_TIMEOUT_SEC }],
        ]),
      ),
    };
  }
  return {
    hooks: Object.fromEntries(
      ['SessionStart', 'UserPromptSubmit', 'Stop'].map((name) => [name, [{ hooks: [{ type: 'command', command }] }]]),
    ),
  };
}
