// Recompute the inspection and verdict of every retained attempt in a run
// from its retained trace, workspace and exit record, launching nothing. The
// previous inspection.json and attempt.json are kept beside the new ones as
// the next numbered pair (inspection.001.json, attempt.001.json, ...), each
// still carrying the classifier that produced it, so a report can say which
// classifier judged each cell and the earlier judgment stays auditable.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isoNow, ordinal, readJson } from './common.mjs';
import { ENGINE_DEFAULT_VERBOSITY, engineFor } from './engines.mjs';
import { CLASSIFIER_BEFORE_RECORDS, inspectAttempt, skillSignatures } from './inspect.mjs';
import { attemptRecord, readAttempt } from './attempt.mjs';
import { loadSourceManifest, PRESERVE_AND_RERUN, verifySourceSnapshot } from './materialize.mjs';
import { loadRevisedSuite } from './revise.mjs';
import { resolveRunDir } from './run.mjs';
import { loadSuite } from './suite.mjs';

/** Every attempt directory of a run, originals and retries, as `{ cell, attemptDir }` in order. */
export function listAttempts(runDir) {
  const attemptsRoot = path.join(runDir, 'attempts');
  const found = [];
  if (!fs.existsSync(attemptsRoot)) return found;
  const directories = (dir) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()
      : [];
  for (const caseId of directories(attemptsRoot)) {
    for (const engine of directories(path.join(attemptsRoot, caseId))) {
      for (const replicate of directories(path.join(attemptsRoot, caseId, engine)).filter((name) =>
        /^\d{3}$/.test(name),
      )) {
        const cellDir = path.join(attemptsRoot, caseId, engine, replicate);
        const cell = `${caseId}/${engine}/${replicate}`;
        found.push({ cell, attemptDir: cellDir });
        for (const retry of directories(cellDir).filter((name) => /^retry-\d{2}$/.test(name)))
          found.push({ cell, attemptDir: path.join(cellDir, retry) });
      }
    }
  }
  return found;
}

/**
 * The one archive ordinal both earlier files of a reinspection are kept
 * under: one above the highest existing `inspection.NNN.json` or
 * `attempt.NNN.json`, so a gap or an orphan left by an interrupted
 * reinspection never collides with a kept file.
 */
function nextArchiveOrdinal(attemptDir) {
  let highest = 0;
  for (const entry of fs.readdirSync(attemptDir)) {
    const match = /^(?:inspection|attempt)\.(\d{3,})\.json$/.exec(entry);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return ordinal(highest + 1);
}

/**
 * Replace `file` with `value` as JSON through a temporary sibling renamed
 * into place, so `file` always holds a whole generation. The sibling's name
 * carries the process ID and a random suffix and is created exclusively; only
 * a sibling this call created is removed when anything fails, so a failed
 * exclusive open never deletes a file that was already there.
 */
function replaceJson(file, value) {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let created = false;
  try {
    const descriptor = fs.openSync(temporary, 'wx');
    created = true;
    try {
      fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporary, file);
  } catch (error) {
    if (created) fs.rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Recompute one retained attempt. Returns `{ previous, record, inspection,
 * kept }`: the record before, the record after, the new inspection and the
 * names of the files the earlier pair was kept under.
 */
export function reinspectAttempt({
  attemptDir,
  suite,
  skills,
  signatures,
  sourceRoot = null,
  sourceManifest = undefined,
  suiteHash,
  recordedSuiteHash,
  now = Date.now,
}) {
  const previous = readAttempt(attemptDir);
  if (!previous) throw new Error(`${attemptDir} holds no attempt record`);
  for (const name of ['command.json', 'trace.jsonl', 'exit.json', 'fixture-manifest.json']) {
    if (!fs.existsSync(path.join(attemptDir, name)))
      throw new Error(`${attemptDir} lacks ${name}; the attempt cannot be reinspected`);
  }
  const workspace = path.join(attemptDir, 'workspace');
  if (!fs.existsSync(workspace)) throw new Error(`${attemptDir} has no workspace/; file changes cannot be recomputed`);
  const command = readJson(path.join(attemptDir, 'command.json'));
  const caseDef = suite.cases.find((candidate) => candidate.id === command.case);
  if (!caseDef) throw new Error(`${attemptDir}: case '${command.case}' is not in the run's suite snapshot`);
  const engine = engineFor(command.engine);
  const exit = readJson(path.join(attemptDir, 'exit.json'));
  const fixtureManifest = readJson(path.join(attemptDir, 'fixture-manifest.json')).files;
  const trace = fs.readFileSync(path.join(attemptDir, 'trace.jsonl'), engine.acceptsTraceBytes ? undefined : 'utf8');
  const events = engine.events(trace);
  const finalReply = engine.finalReply(attemptDir, events);
  const effective = engine.effectiveSettings(events);
  const stderrFile = path.join(attemptDir, 'stderr.txt');
  const stderr = fs.existsSync(stderrFile) ? fs.readFileSync(stderrFile, 'utf8') : '';

  const observedIsolation = engine.observeIsolation?.({ attemptDir, command, workspace, sourceRoot, events }) ?? null;
  const earlier = readJson(path.join(attemptDir, 'inspection.json'));
  const resolvedManifest =
    sourceManifest !== undefined
      ? sourceManifest
      : sourceRoot
        ? (() => {
            const loaded = loadSourceManifest(sourceRoot);
            return loaded.ok ? loaded.files : { invalid: loaded.reason };
          })()
        : null;
  const inspection = inspectAttempt({
    caseDef,
    skills,
    events,
    finalReply,
    workspace,
    fixtureManifest,
    exit,
    effective,
    signatures,
    sourceRoot,
    sourceManifest: resolvedManifest,
    now,
  });
  if (observedIsolation) inspection.observedIsolation = observedIsolation;
  inspection.suite = { hash: suiteHash, recorded: recordedSuiteHash };
  // Both records are prepared before anything is archived or written.
  const archive = nextArchiveOrdinal(attemptDir);
  const kept = { inspection: `inspection.${archive}.json`, attempt: `attempt.${archive}.json` };
  inspection.previous = [
    ...(earlier.previous ?? []),
    {
      file: kept.inspection,
      classifier: earlier.classifier ?? CLASSIFIER_BEFORE_RECORDS,
      suiteHash: earlier.suite?.hash ?? recordedSuiteHash,
      verdict: earlier.verdict ?? null,
    },
  ];
  const record = attemptRecord({
    attemptDir,
    caseDef,
    engine: command.engine,
    model: previous.model,
    effort: previous.effort,
    // An attempt recorded before the verbosity dimension existed ran at the engine default.
    verbosity: previous.verbosity ?? command.requested?.verbosity ?? ENGINE_DEFAULT_VERBOSITY,
    replicate: previous.replicate,
    retryOf: previous.retryOf ?? null,
    timeoutSeconds: command.requested?.timeoutSeconds ?? null,
    exit,
    finalReply,
    effective,
    inspection,
    observedIsolation,
    stderr,
    startedAt: previous.startedAt ?? exit.startedAt ?? null,
  });
  record.reinspectedAt = isoNow(now);
  record.previous = [
    ...(previous.previous ?? []),
    {
      file: kept.attempt,
      status: previous.status,
      verdict: previous.verdict ?? null,
      classifier: previous.classifier ?? { version: CLASSIFIER_BEFORE_RECORDS.version },
    },
  ];
  for (const name of ['inspection', 'attempt'])
    fs.copyFileSync(
      path.join(attemptDir, `${name}.json`),
      path.join(attemptDir, kept[name]),
      fs.constants.COPYFILE_EXCL,
    );
  // Each file is replaced whole, in two separate replacements: inspection.json
  // first, then attempt.json. An interruption between them leaves a torn pair
  // that buildReport refuses through assertCoherentPair (report.mjs) when the
  // two disagree on a compared field, until a complete reinspection rewrites
  // it. A change of status alone under a repeated clock, with every compared
  // field equal, is not detected.
  replaceJson(path.join(attemptDir, 'inspection.json'), inspection);
  replaceJson(path.join(attemptDir, 'attempt.json'), record);
  return { previous, record, inspection, kept };
}

/**
 * Recompute every retained attempt of the run at `runDir` (or only `cells`,
 * as `<case>/<engine>/<replicate>` keys, when given). Nothing is launched and
 * no attempt is removed. `suite`, when given, names a revised suite
 * (directory or tree-ish, see revise.mjs) whose deterministic expectations
 * judge the attempts instead of the recorded suite's; its fixtures and
 * prompts must match. Returns the per-attempt outcomes; an attempt that
 * cannot be reinspected is reported with its error and the others proceed.
 */
export function reinspectRun({
  runDir,
  cells = null,
  out = console,
  now = Date.now,
  suite: revision = null,
  repo = null,
}) {
  const { location, existing } = resolveRunDir(runDir);
  if (!existing) throw new Error(`${location} holds no run`);
  const rerun = PRESERVE_AND_RERUN;
  let suite;
  try {
    suite = loadSuite(existing.suite.name, path.join(location, 'suites'));
  } catch (error) {
    throw new Error(`the run's suite snapshot could not be loaded (${error.message}); ${rerun}`, { cause: error });
  }
  if (suite.hash !== existing.suite.hash)
    throw new Error(
      `the run's suite snapshot no longer matches its recorded hash ${existing.suite.hash}; the run directory was altered; ${rerun}`,
    );
  const { manifest: sourceManifest } = verifySourceSnapshot(location, existing.source);
  let revised = null;
  if (revision !== null) {
    revised = loadRevisedSuite(location, existing, revision, { repo });
    suite = revised.suite;
    out.info?.(
      `judging against revised suite ${revised.hash} (recorded ${existing.suite.hash}); deterministic expectations changed in: ${
        revised.diff
          .filter((entry) => entry.deterministic)
          .map((entry) => entry.case)
          .join(', ') || 'no case'
      }`,
    );
  }
  const skills = existing.skills ?? suite.skills;
  const signatures = skillSignatures(path.join(location, 'source'), skills);
  for (const skill of skills) {
    if (!signatures[skill])
      throw new Error(
        `the run's source at ${path.join(location, 'source')} has no skills/${skill}/SKILL.md; the run directory was altered`,
      );
  }
  const selected = listAttempts(location).filter((entry) => cells === null || cells.includes(entry.cell));
  if (cells !== null) {
    for (const cell of cells)
      if (!selected.some((entry) => entry.cell === cell))
        throw new Error(`run ${location} has no attempt for cell ${cell}`);
  }
  const outcomes = [];
  for (const entry of selected) {
    const label = path.relative(path.join(location, 'attempts'), entry.attemptDir).split(path.sep).join('/');
    try {
      const { previous, record, kept } = reinspectAttempt({
        attemptDir: entry.attemptDir,
        suite,
        skills,
        signatures,
        sourceRoot: path.join(location, 'source'),
        sourceManifest,
        suiteHash: suite.hash,
        recordedSuiteHash: existing.suite.hash,
        now,
      });
      const change =
        previous.verdict === record.verdict && previous.status === record.status
          ? 'unchanged'
          : `was ${previous.status}${previous.verdict ? ` ${previous.verdict}` : ''}`;
      out.info?.(
        `${label}: ${record.status}${record.verdict ? ` ${record.verdict}` : ''} (${change}; earlier files kept as ${kept.inspection}, ${kept.attempt})`,
      );
      outcomes.push({
        attempt: label,
        ok: true,
        before: { status: previous.status, verdict: previous.verdict },
        after: { status: record.status, verdict: record.verdict },
        kept,
      });
    } catch (error) {
      out.error?.(`${label}: not reinspected: ${error.message}`);
      outcomes.push({ attempt: label, ok: false, error: error.message });
    }
  }
  return {
    runDir: location,
    suite: {
      recorded: existing.suite.hash,
      judged: suite.hash,
      revised: revised
        ? { hash: revised.hash, source: revised.source, retained: revised.retained, diff: revised.diff }
        : null,
    },
    outcomes,
  };
}
