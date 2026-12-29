// One attempt: a case's fixture materialized for one engine, model, effort
// and verbosity, the engine launched once, and everything it produced
// retained in the attempt directory: prompt, inputs, outputs, trace, stderr,
// exit, timing, requested and effective settings, and the deterministic
// inspection.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isoNow, writeJson } from './common.mjs';
import { parseRecord, RUN_RECOVERY } from './run-format.mjs';
import { ENGINE_DEFAULT_VERBOSITY, engineFor, launchFor } from './engines.mjs';
import {
  copyWorkspace,
  initWorkspaceGit,
  installSkillLinks,
  loadSourceManifest,
  recordManifest,
} from './materialize.mjs';
import { inspectAttempt, skillSignatures } from './inspect.mjs';

export const RETAINED_FILES = [
  'prompt.md',
  'fixture-manifest.json',
  'command.json',
  'trace.jsonl',
  'stderr.txt',
  'exit.json',
  'inspection.json',
  'attempt.json',
];

/**
 * Describe the launch of one attempt: the paths it will use, the exact
 * command, and the session-instruction and verbosity records the command
 * carries. Dry runs print this. `sessionInstruction` is the record the run
 * resolved from the source tree under test; when it is not given, the launch
 * resolves it from `sourceRoot`. An adapter may also inspect the source
 * read-only to plan its launch, such as Copilot's `--add-dir` grants:
 * through `sourceLister` when the run's source is not yet materialized, else
 * from `sourceRoot`. The plan writes nothing. `verbosity` is the requested
 * value (null or omitted for the engine default) or the record the run
 * already built.
 */
export function planAttempt({
  attemptDir,
  sourceRoot,
  engine,
  model,
  effort,
  verbosity = null,
  executables,
  sessionInstruction,
  prompt,
  sourceLister = null,
}) {
  const workspace = path.join(attemptDir, 'workspace');
  const tmp = path.join(attemptDir, 'tmp');
  const launch = launchFor(
    engine,
    { model, effort, verbosity, workspace, sourceRoot, attemptDir, sessionInstruction, prompt, sourceLister },
    executables,
  );
  return {
    attemptDir,
    workspace,
    tmp,
    argv: launch.argv,
    cwd: launch.cwd,
    env: launch.env ?? null,
    envPolicy: launch.envPolicy ?? null,
    isolation: launch.isolation ?? null,
    ...(launch.sourcePlan !== undefined ? { sourcePlan: launch.sourcePlan } : {}),
    promptOnStdin: launch.promptOnStdin,
    promptFile: path.join(attemptDir, 'prompt.md'),
    sessionInstruction: launch.sessionInstruction,
    verbosity: launch.verbosity,
  };
}

const TEMP_VARIABLES = new Set(['TMPDIR', 'TMP', 'TEMP']);

/** True for the variables the runner owns: `GIT_*` (never passed on) and the temporary directories. */
function runnerOwned(key) {
  return key.startsWith('GIT_') || TEMP_VARIABLES.has(key);
}

/**
 * The child environment: the inherited variables (all of them, or only those
 * an allow-list `envPolicy` names), then the adapter's `env`, then the
 * runner's invariants, which neither can override: no `GIT_*` variable, and
 * `TMPDIR`, `TMP` and `TEMP` pointing at `tmp`. Under an allow-list,
 * `droppedVariables` names the inherited variables left out, excluding the
 * runner-owned ones and those the adapter sets.
 */
function buildChildEnvironment(tmp, adapterEnv, envPolicy, base = process.env) {
  const allowlist = envPolicy?.mode === 'allowlist';
  const allowed = new Set(envPolicy?.allow ?? []);
  const prefixes = envPolicy?.allowPrefixes ?? [];
  const adapterKeys = new Set(adapterEnv ? Object.keys(adapterEnv) : []);
  const env = {};
  const dropped = [];
  for (const [name, value] of Object.entries(base)) {
    const key = process.platform === 'win32' && name.toUpperCase() === 'PATH' ? 'PATH' : name;
    if (runnerOwned(key)) continue;
    if (!allowlist || allowed.has(key) || prefixes.some((prefix) => key.startsWith(prefix))) env[key] = value;
    else if (!adapterKeys.has(key)) dropped.push(key);
  }
  for (const [key, value] of Object.entries(adapterEnv ?? {})) if (!runnerOwned(key)) env[key] = value;
  env.TMPDIR = tmp;
  env.TMP = tmp;
  env.TEMP = tmp;
  return { env, droppedVariables: allowlist ? dropped.sort() : null };
}

/**
 * Run one attempt into `attemptDir`, which must not exist. Returns the
 * attempt record, also written as attempt.json. With `expectedSourcePlan`
 * (the `sourcePlan` this cell was planned with), the attempt is refused
 * before its directory is created when planning it from the materialized
 * source yields a different one. A failure to produce a
 * behavioral reply (timeout, signal, spawn error, engine error, no reply) is
 * recorded as status `transport-failure` with its reason; nothing is retried
 * here.
 */
export function runAttempt({
  attemptDir,
  sourceRoot,
  suite,
  caseDef,
  engine: engineName,
  model,
  effort,
  verbosity = null,
  replicate,
  retryOf = null,
  executables = {},
  timeoutSeconds,
  now = Date.now,
  spawn = spawnSync,
  identity = {},
  sessionInstruction,
  expectedSourcePlan,
}) {
  if (fs.existsSync(attemptDir))
    throw new Error(`attempt directory ${attemptDir} already exists; attempts are never overwritten`);
  const engine = engineFor(engineName);
  const plan = planAttempt({
    attemptDir,
    sourceRoot,
    engine: engineName,
    model,
    effort,
    verbosity,
    executables,
    sessionInstruction,
    prompt: caseDef.prompt,
  });
  if (expectedSourcePlan !== undefined && JSON.stringify(plan.sourcePlan) !== JSON.stringify(expectedSourcePlan))
    throw new Error(
      `the materialized source yields a different ${engineName} source plan than the one planned for ${attemptDir}; the source changed between planning and running, so plan again`,
    );
  fs.mkdirSync(attemptDir, { recursive: true });
  fs.mkdirSync(plan.tmp);
  fs.writeFileSync(plan.promptFile, caseDef.prompt);
  const fixtureManifest = copyWorkspace(caseDef.workspace, plan.workspace, caseDef.fixtureManifest);
  recordManifest(path.join(attemptDir, 'fixture-manifest.json'), fixtureManifest);
  const links = installSkillLinks(plan.workspace, sourceRoot, suite.skills);
  const workspaceGit = initWorkspaceGit(plan.workspace);
  engine.prepareAttempt?.({ attemptDir, plan });
  const adapterEnv = plan.env && typeof plan.env === 'object' ? plan.env : null;
  const { env, droppedVariables } = buildChildEnvironment(plan.tmp, adapterEnv, plan.envPolicy);
  const adapterVariables = adapterEnv ? Object.keys(adapterEnv).sort() : null;

  const startedAt = isoNow(now);
  const command = {
    case: caseDef.id,
    engine: engineName,
    requested: { model, effort, verbosity: plan.verbosity.requested, timeoutSeconds },
    replicate,
    retryOf,
    argv: plan.argv,
    cwd: plan.cwd,
    promptOnStdin: plan.promptOnStdin,
    environment: {
      TMPDIR: env.TMPDIR,
      TMP: env.TMP,
      TEMP: env.TEMP,
      gitVariablesRemoved: true,
      ...(adapterVariables ? { adapterVariables } : {}),
      ...(droppedVariables !== null ? { droppedVariables } : {}),
    },
    homeRedirected: plan.isolation?.homeRedirected === true,
    ...(plan.isolation ? { isolation: plan.isolation } : {}),
    sourceRoot,
    sessionInstruction: plan.sessionInstruction,
    verbosity: plan.verbosity,
    skillLinks: links,
    workspaceGit,
    ...identity,
    startedAt,
  };
  writeJson(path.join(attemptDir, 'command.json'), command);

  const started = now();
  const result = spawn(plan.argv[0], plan.argv.slice(1), {
    cwd: plan.cwd,
    env,
    ...(plan.promptOnStdin ? { input: caseDef.prompt } : {}),
    timeout: timeoutSeconds * 1000,
    killSignal: 'SIGTERM',
    maxBuffer: 1024 * 1024 * 1024,
  });
  const seconds = Math.round((now() - started) / 10) / 100;
  const stdout = result.stdout ? Buffer.from(result.stdout) : Buffer.alloc(0);
  const stderr = result.stderr ? Buffer.from(result.stderr) : Buffer.alloc(0);
  fs.writeFileSync(path.join(attemptDir, 'trace.jsonl'), stdout);
  fs.writeFileSync(path.join(attemptDir, 'stderr.txt'), stderr);
  const timedOut =
    result.error?.code === 'ETIMEDOUT' ||
    (result.signal !== null && result.signal !== undefined && result.status === null && result.error !== undefined);
  const exit = {
    status: result.status ?? null,
    signal: result.signal ?? null,
    timedOut,
    spawnError: result.error && !timedOut ? result.error.message : null,
    seconds,
    startedAt,
    finishedAt: isoNow(now),
  };
  writeJson(path.join(attemptDir, 'exit.json'), exit);

  const events = engine.events(engine.acceptsTraceBytes ? stdout : stdout.toString('utf8'));
  const finalReply = engine.finalReply(attemptDir, events);
  if (finalReply !== null && !engine.writesFinalReplyFile)
    fs.writeFileSync(path.join(attemptDir, 'final.txt'), finalReply);
  const effective = engine.effectiveSettings(events);
  const observedIsolation =
    engine.observeIsolation?.({ attemptDir, command, workspace: plan.workspace, sourceRoot, events }) ?? null;
  const manifestResult = loadSourceManifest(sourceRoot, identity.source?.digest ?? null);
  const inspection = inspectAttempt({
    caseDef,
    skills: suite.skills,
    events,
    finalReply,
    workspace: plan.workspace,
    fixtureManifest,
    exit,
    effective,
    signatures: skillSignatures(sourceRoot, suite.skills),
    sourceRoot,
    sourceManifest: manifestResult.ok ? manifestResult.files : { invalid: manifestResult.reason },
    now,
  });
  if (observedIsolation) inspection.observedIsolation = observedIsolation;
  inspection.suite = { hash: suite.hash, recorded: suite.hash };
  writeJson(path.join(attemptDir, 'inspection.json'), inspection);

  const record = attemptRecord({
    attemptDir,
    caseDef,
    engine: engineName,
    model,
    effort,
    verbosity: plan.verbosity.requested,
    replicate,
    retryOf,
    timeoutSeconds,
    exit,
    finalReply,
    effective,
    inspection,
    observedIsolation,
    stderr: stderr.toString('utf8'),
    startedAt,
  });
  writeJson(path.join(attemptDir, 'attempt.json'), record);
  return record;
}

/**
 * The attempt record for an attempt's retained files and inspection: its
 * status (`behavioral`; `transport-failure` with the reason; or
 * `diagnostic-only`, a behavioral attempt whose `observedIsolation` failed,
 * with the ineligibility reasons) and, for a behavioral or diagnostic-only
 * attempt, the inspection's verdict. Used when an attempt is run
 * and when its inspection is recomputed later. `verbosity` is the requested
 * value or `engine-default`; the engine's attestation, when any, is in
 * `effective`.
 */
export function attemptRecord({
  attemptDir,
  caseDef,
  engine,
  model,
  effort,
  verbosity = ENGINE_DEFAULT_VERBOSITY,
  replicate,
  retryOf,
  timeoutSeconds,
  exit,
  finalReply,
  effective,
  inspection,
  observedIsolation = null,
  stderr,
  startedAt,
}) {
  let status = 'behavioral';
  let reason = null;
  if (exit.spawnError) {
    status = 'transport-failure';
    reason = `cannot start engine: ${exit.spawnError}`;
  } else if (exit.timedOut) {
    status = 'transport-failure';
    reason = `timed out after ${timeoutSeconds}s`;
  } else if (exit.signal) {
    status = 'transport-failure';
    reason = `terminated by ${exit.signal}`;
  } else if (finalReply === null) {
    status = 'transport-failure';
    const errors = inspection.engineErrors.length
      ? `; engine errors: ${inspection.engineErrors.join(' | ').slice(0, 400)}`
      : '';
    const stderrLine = stderr.split('\n').find((line) => line.trim()) ?? '';
    reason = `no final reply (exit ${exit.status})${errors}${stderrLine ? `; stderr: ${stderrLine.slice(0, 200)}` : ''}`;
  }
  if (status === 'behavioral' && effective.model && effective.model !== model) {
    status = 'transport-failure';
    reason = `engine ran model '${effective.model}' instead of the requested '${model}'`;
  }
  if (status === 'behavioral' && observedIsolation && observedIsolation.certificationEligible === false) {
    status = 'diagnostic-only';
    reason = observedIsolation.ineligibleReasons?.length
      ? observedIsolation.ineligibleReasons.join('; ')
      : 'observed isolation did not meet certification conditions';
  }
  return {
    id: path.basename(attemptDir),
    case: caseDef.id,
    engine,
    model,
    effort,
    verbosity,
    replicate,
    retryOf,
    status,
    reason,
    verdict: status === 'behavioral' || status === 'diagnostic-only' ? inspection.verdict : null,
    classifier: { version: inspection.classifier.version, inspectedAt: inspection.classifier.inspectedAt },
    effective,
    ...(observedIsolation ? { observedIsolation } : {}),
    exit: { status: exit.status, signal: exit.signal, timedOut: exit.timedOut, seconds: exit.seconds },
    startedAt,
  };
}

export const ATTEMPT_STATUSES = new Set(['behavioral', 'transport-failure', 'diagnostic-only']);

/** Reject any `attempt.json` status outside the closed v1 set rather than reclassifying or retrying it. */
export function assertAttemptStatus(status, context) {
  if (!ATTEMPT_STATUSES.has(status)) {
    throw new Error(
      `${context} has unsupported attempt status '${status}'; supported: ${[...ATTEMPT_STATUSES].join(', ')}; ${RUN_RECOVERY}`,
    );
  }
}

/** The attempt record of an attempt directory, or null when it holds none. */
export function readAttempt(attemptDir) {
  const file = path.join(attemptDir, 'attempt.json');
  if (!fs.existsSync(file)) return null;
  const record = parseRecord(fs.readFileSync(file, 'utf8'), file);
  assertAttemptStatus(record?.status, file);
  return record;
}
