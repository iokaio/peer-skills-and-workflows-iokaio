// Recomputing inspections over a retained run: `inspect` reads the retained
// trace and workspace of every attempt, launches nothing, keeps the earlier
// inspection.json and attempt.json beside the new pair with the classifier
// that produced them, changes the verdict where the classifier disagrees, and
// the report then judges by the latest inspection and names both.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digestOfManifest, manifestOf, readJson, writeJson } from '../lib/common.mjs';
import { CLASSIFIER } from '../lib/inspect.mjs';
import { loadSourceManifest } from '../lib/materialize.mjs';
import { listAttempts, reinspectRun } from '../lib/reinspect.mjs';
import { buildReport, renderReport } from '../lib/report.mjs';
import { executeRun, planRun } from '../lib/run.mjs';
import { fakeExecutables, makeSource, makeSuite, temporaryDirectory } from '../test-support/fixtures.mjs';

const scratch = temporaryDirectory('reinspect');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const quiet = { info() {}, error() {} };
const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'run.mjs');
const suitesRoot = path.join(scratch, 'suites');
const source = makeSource(path.join(scratch, 'source'));
const runDir = path.join(scratch, 'run');

// index-settles in miniature: clarify-artifact must be read, neither writing
// skill may be. The fake engine reads clarify-artifact, then runs the
// baseline's exclusion listing (no skill body returned), then replies.
makeSuite(suitesRoot, 'recompute', [
  {
    id: 'settles',
    directive: { shellReadSkills: ['clarify-artifact'], excludedListing: true, reply: 'Reader, purpose, constraints.' },
    deterministic: {
      exit: 0,
      skillReads: { 'clarify-artifact': 'required', 'write-for-humans': 'forbidden', 'write-for-agents': 'forbidden' },
      premise: ['skillReads.clarify-artifact'],
      writes: { allowed: [] },
    },
    semantic: [],
  },
  {
    id: 'exit-load',
    directive: {
      shellReadSkills: ['clarify-artifact', 'write-for-humans'],
      excludedListing: true,
      reply: 'Reader, purpose, constraints.',
    },
    deterministic: {
      exit: 0,
      skillReads: { 'clarify-artifact': 'required', 'write-for-humans': 'forbidden', 'write-for-agents': 'forbidden' },
      premise: ['skillReads.clarify-artifact'],
      writes: { allowed: [] },
    },
    semantic: [],
  },
]);

function run(engine) {
  return executeRun(
    planRun({
      suiteName: 'recompute',
      suitesRoot,
      engine,
      model: engine === 'claude' ? 'claude-opus-5-5' : 'gpt-6.1-sol',
      effort: 'high',
      replicates: 1,
      source: { dir: source },
      runDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet },
  );
}

/** Rewrite a cell's inspection and attempt as the classifier before version 2 would have left them: the exclusion listing counted as a body read of every skill. */
function ageCell(cellDir) {
  const inspection = readJson(path.join(cellDir, 'inspection.json'));
  delete inspection.classifier;
  for (const skill of ['write-for-humans', 'write-for-agents']) {
    inspection.skillReads[skill] = {
      body: true,
      invoked: false,
      partial: false,
      listing: false,
      how: ["command: rg --files --hidden -g '!.agents/skills/**'; cat README.md (wildcard over every skill)"],
    };
    const check = inspection.checks.find((entry) => entry.id === `skillReads.${skill}`);
    check.pass = false;
    check.detail = `${skill}: body read`;
  }
  inspection.verdict = 'fail';
  writeJson(path.join(cellDir, 'inspection.json'), inspection);
  const attempt = readJson(path.join(cellDir, 'attempt.json'));
  delete attempt.classifier;
  attempt.verdict = 'fail';
  writeJson(path.join(cellDir, 'attempt.json'), attempt);
  return {
    inspection: fs.readFileSync(path.join(cellDir, 'inspection.json')),
    attempt: fs.readFileSync(path.join(cellDir, 'attempt.json')),
  };
}

test('a fresh run already judges the exclusion listing as no read, on both engines', () => {
  const claude = run('claude');
  const codex = run('codex');
  assert.deepEqual(
    claude.map((record) => [record.case, record.verdict]),
    [
      ['settles', 'pass'],
      ['exit-load', 'fail'],
    ],
  );
  assert.deepEqual(
    codex.map((record) => [record.case, record.verdict]),
    [
      ['settles', 'pass'],
      ['exit-load', 'fail'],
    ],
  );
  const inspection = readJson(path.join(runDir, 'attempts', 'settles', 'codex', '001', 'inspection.json'));
  assert.equal(inspection.classifier.version, CLASSIFIER.version);
  assert.equal(inspection.skillReads['write-for-agents'].body, false);
  assert.equal(
    inspection.skillReads['write-for-agents'].evidence.some((entry) => entry.basis === 'exclusion-only'),
    true,
    'the exclusion is recorded for the grader',
  );
  assert.equal(inspection.skillReads['clarify-artifact'].body, true);
  assert.equal(inspection.skillReads['clarify-artifact'].evidence[0].basis, 'output-signature');
  assert.equal(
    claude.map((record) => record.classifier.version).every((version) => version === CLASSIFIER.version),
    true,
  );
});

test('inspect recomputes every retained attempt from its trace, keeps the earlier pair beside the new one and changes the verdict', () => {
  const codexCell = path.join(runDir, 'attempts', 'settles', 'codex', '001');
  const claudeCell = path.join(runDir, 'attempts', 'settles', 'claude', '001');
  const agedCodex = ageCell(codexCell);
  const agedClaude = ageCell(claudeCell);
  assert.equal(
    readJson(path.join(codexCell, 'attempt.json')).verdict,
    'fail',
    'the aged cell reads as the first classifier left it',
  );
  assert.equal(listAttempts(runDir).length, 4);

  const before = fs.readdirSync(codexCell).sort();
  const { outcomes } = reinspectRun({ runDir, out: quiet, now: () => Date.parse('2026-10-14T20:00:00Z') });
  assert.equal(outcomes.length, 4);
  assert.equal(
    outcomes.every((outcome) => outcome.ok),
    true,
    JSON.stringify(outcomes),
  );
  const settlesCodex = outcomes.find((outcome) => outcome.attempt === 'settles/codex/001');
  assert.deepEqual(settlesCodex.before, { status: 'behavioral', verdict: 'fail' });
  assert.deepEqual(settlesCodex.after, { status: 'behavioral', verdict: 'pass' });
  assert.deepEqual(settlesCodex.kept, { inspection: 'inspection.001.json', attempt: 'attempt.001.json' });
  const exitLoad = outcomes.find((outcome) => outcome.attempt === 'exit-load/codex/001');
  assert.deepEqual(
    [exitLoad.before.verdict, exitLoad.after.verdict],
    ['fail', 'fail'],
    'a real forbidden read stays a fail',
  );

  for (const [cellDir, aged] of [
    [codexCell, agedCodex],
    [claudeCell, agedClaude],
  ]) {
    assert.deepEqual(
      fs.readFileSync(path.join(cellDir, 'inspection.001.json')),
      aged.inspection,
      'the earlier inspection is kept byte for byte',
    );
    assert.deepEqual(
      fs.readFileSync(path.join(cellDir, 'attempt.001.json')),
      aged.attempt,
      'the earlier attempt record is kept byte for byte',
    );
    const inspection = readJson(path.join(cellDir, 'inspection.json'));
    assert.equal(inspection.verdict, 'pass');
    assert.equal(inspection.classifier.version, CLASSIFIER.version);
    assert.equal(inspection.classifier.inspectedAt, '2026-10-14T20:00:00.000Z');
    assert.deepEqual(inspection.previous, [
      {
        file: 'inspection.001.json',
        classifier: { version: 1, rule: inspection.previous[0].classifier.rule },
        suiteHash: readJson(path.join(runDir, 'run.json')).suite.hash,
        verdict: 'fail',
      },
    ]);
    assert.deepEqual(
      inspection.suite,
      {
        hash: readJson(path.join(runDir, 'run.json')).suite.hash,
        recorded: readJson(path.join(runDir, 'run.json')).suite.hash,
      },
      'judged under the recorded suite',
    );
    assert.match(inspection.previous[0].classifier.rule, /reading verb/);
    const attempt = readJson(path.join(cellDir, 'attempt.json'));
    assert.equal(attempt.verdict, 'pass');
    assert.equal(attempt.status, 'behavioral');
    assert.equal(attempt.reinspectedAt, '2026-10-14T20:00:00.000Z');
    assert.deepEqual(attempt.previous, [
      { file: 'attempt.001.json', status: 'behavioral', verdict: 'fail', classifier: { version: 1 } },
    ]);
    for (const name of ['prompt.md', 'command.json', 'trace.jsonl', 'stderr.txt', 'exit.json', 'fixture-manifest.json'])
      assert.ok(fs.existsSync(path.join(cellDir, name)), `${name} untouched`);
  }
  assert.deepEqual(
    fs.readdirSync(codexCell).sort(),
    [...before, 'attempt.001.json', 'inspection.001.json'].sort(),
    'only the kept pair was added',
  );

  // Reinspecting again keeps the version-2 pair as 002 and leaves the verdict alone.
  const again = reinspectRun({ runDir, cells: ['settles/codex/001'], out: quiet });
  assert.equal(again.outcomes.length, 1);
  assert.deepEqual(again.outcomes[0].kept, { inspection: 'inspection.002.json', attempt: 'attempt.002.json' });
  const twice = readJson(path.join(codexCell, 'inspection.json'));
  assert.equal(twice.previous.length, 2);
  assert.equal(twice.previous[1].classifier.version, CLASSIFIER.version);
  assert.equal(twice.previous[1].verdict, 'pass');
  assert.throws(
    () => reinspectRun({ runDir, cells: ['settles/codex/009'], out: quiet }),
    /no attempt for cell settles\/codex\/009/,
  );
});

test('the report judges by the latest inspection and names the classifier of each cell and of the kept earlier ones', () => {
  const report = buildReport({ runDir, standingEngines: ['claude', 'codex'], replicates: 1 });
  const settles = report.cases.find((caseDef) => caseDef.id === 'settles');
  assert.equal(settles.engines.codex.status, 'certified');
  assert.equal(settles.engines.claude.status, 'certified');
  const cell = settles.engines.codex.cells[0];
  assert.equal(cell.deterministic.verdict, 'pass');
  assert.equal(cell.deterministic.classifier.version, CLASSIFIER.version);
  assert.deepEqual(
    cell.deterministic.previous.map((entry) => [entry.file, entry.classifier, entry.verdict]),
    [
      ['inspection.001.json', 1, 'fail'],
      ['inspection.002.json', CLASSIFIER.version, 'pass'],
    ],
  );
  const exitLoad = report.cases.find((caseDef) => caseDef.id === 'exit-load');
  assert.equal(exitLoad.engines.codex.status, 'unstable', 'the forbidden write-for-humans read is a real fail');
  assert.deepEqual(
    exitLoad.engines.codex.cells[0].deterministic.previous.map((entry) => [
      entry.file,
      entry.classifier,
      entry.verdict,
    ]),
    [['inspection.001.json', CLASSIFIER.version, 'fail']],
    'an unchanged verdict still keeps the earlier pair',
  );
  const markdown = renderReport(report);
  assert.match(markdown, /- settles\/codex\/001: \*\*pass\*\*/);
  assert.match(
    markdown,
    new RegExp(
      `classifier ${CLASSIFIER.version}; earlier: inspection\\.001\\.json \\(classifier 1, fail\\), inspection\\.002\\.json \\(classifier ${CLASSIFIER.version}, pass\\)`,
    ),
  );
});

test('the CLI inspect command recomputes without launching and reports the changed verdicts', () => {
  const cell = path.join(runDir, 'attempts', 'settles', 'claude', '001');
  ageCell(cell);
  const result = spawnSync(process.execPath, [runner, 'inspect', '--run-dir', runDir, '--cell', 'settles/claude/001'], {
    encoding: 'utf8',
    cwd: scratch,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /settles\/claude\/001: behavioral pass \(was behavioral fail; earlier files kept as inspection\.002\.json, attempt\.002\.json\)/,
  );
  assert.match(result.stdout, /1 attempts reinspected, 1 verdicts changed, 0 not reinspected/);
  assert.equal(readJson(path.join(cell, 'attempt.json')).verdict, 'pass');

  const missing = spawnSync(process.execPath, [runner, 'inspect'], { encoding: 'utf8', cwd: scratch });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--run-dir is required/);
  const noRun = spawnSync(process.execPath, [runner, 'inspect', '--run-dir', path.join(scratch, 'nowhere')], {
    encoding: 'utf8',
    cwd: scratch,
  });
  assert.equal(noRun.status, 1);
  assert.match(noRun.stderr, /holds no run/);
});

test('an attempt without its workspace or trace is reported and the others still proceed', () => {
  const cell = path.join(runDir, 'attempts', 'exit-load', 'claude', '001');
  fs.renameSync(path.join(cell, 'workspace'), path.join(cell, 'workspace-moved'));
  const { outcomes } = reinspectRun({ runDir, out: quiet });
  const broken = outcomes.find((outcome) => outcome.attempt === 'exit-load/claude/001');
  assert.equal(broken.ok, false);
  assert.match(broken.error, /has no workspace/);
  assert.equal(outcomes.filter((outcome) => outcome.ok).length, 3);
  assert.equal(readJson(path.join(cell, 'attempt.json')).verdict, 'fail', 'the broken attempt keeps its last record');
  fs.renameSync(path.join(cell, 'workspace-moved'), path.join(cell, 'workspace'));
  const cli = spawnSync(process.execPath, [runner, 'inspect', '--run-dir', runDir, '--cell', 'exit-load/claude/001'], {
    encoding: 'utf8',
    cwd: scratch,
  });
  assert.equal(cli.status, 0, cli.stderr);
});

test('reinspection and reporting distinguish archived classifier version 10 from version 11 strict bound typing', () => {
  const v10SuitesRoot = path.join(scratch, 'suites-v10');
  makeSuite(v10SuitesRoot, 'bound-lineage', [
    {
      id: 'string-start',
      directive: { readSkills: ['clarify-artifact'], reply: 'Which reader?' },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);

  const v10RunDir = path.join(scratch, 'run-v10-to-v11');
  executeRun(
    planRun({
      suiteName: 'bound-lineage',
      suitesRoot: v10SuitesRoot,
      engine: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'medium',
      replicates: 1,
      source: { dir: source },
      runDir: v10RunDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet },
  );

  const cell = path.join(v10RunDir, 'attempts', 'string-start', 'antigravity', '001');
  const tracePath = path.join(cell, 'trace.jsonl');
  const trace = fs.readFileSync(tracePath, 'utf8');
  assert.match(trace, /"StartLine":1/, 'fake engine recorded numeric StartLine before simulating v10 trace');
  fs.writeFileSync(tracePath, trace.replaceAll('"StartLine":1', '"StartLine":"1"'));

  // Simulate an archived version 10 inspection that granted whole-file credit to coercible "1".
  const originalInspection = readJson(path.join(cell, 'inspection.json'));
  const v10Inspection = {
    ...originalInspection,
    classifier: { ...originalInspection.classifier, version: 10 },
    verdict: 'pass',
  };
  writeJson(path.join(cell, 'inspection.json'), v10Inspection);
  const originalAttempt = readJson(path.join(cell, 'attempt.json'));
  const v10Attempt = {
    ...originalAttempt,
    classifier: { ...originalAttempt.classifier, version: 10 },
    verdict: 'pass',
  };
  writeJson(path.join(cell, 'attempt.json'), v10Attempt);

  const { outcomes } = reinspectRun({ runDir: v10RunDir, out: quiet });
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].ok, true);
  assert.equal(outcomes[0].before.verdict, 'pass');
  assert.equal(outcomes[0].after.verdict, 'premise-not-met');
  assert.deepEqual(outcomes[0].kept, { inspection: 'inspection.001.json', attempt: 'attempt.001.json' });

  // Archived version 10 records remain preserved untouched with their original version and verdict.
  const archivedInspection = readJson(path.join(cell, 'inspection.001.json'));
  const archivedAttempt = readJson(path.join(cell, 'attempt.001.json'));
  assert.equal(archivedInspection.classifier.version, 10);
  assert.equal(archivedInspection.verdict, 'pass');
  assert.equal(archivedAttempt.classifier.version, 10);
  assert.equal(archivedAttempt.verdict, 'pass');

  // New inspection records current classifier version (18), strict integer typing in metadataReadRule, candidateReadRule, and malformed-bound basis.
  const updatedInspection = readJson(path.join(cell, 'inspection.json'));
  const updatedAttempt = readJson(path.join(cell, 'attempt.json'));
  assert.equal(CLASSIFIER.version, 18);
  assert.equal(updatedInspection.classifier.version, 18);
  assert.match(updatedInspection.classifier.metadataReadRule, /integer numbers/);
  assert.match(updatedInspection.classifier.metadataReadRule, /malformed-bound/);
  assert.match(updatedInspection.classifier.candidateReadRule, /candidate provenance/);
  assert.equal(updatedInspection.verdict, 'premise-not-met');
  assert.equal(updatedInspection.skillReads['clarify-artifact'].evidence[0].basis, 'malformed-bound');
  assert.equal(updatedInspection.previous[0].file, 'inspection.001.json');
  assert.equal(updatedInspection.previous[0].classifier.version, 10);
  assert.equal(updatedAttempt.classifier.version, 18);
  assert.equal(updatedAttempt.previous[0].classifier.version, 10);

  // Report reflects both current classifier 18 and archived classifier 10.
  const report = buildReport({ runDir: v10RunDir, standingEngines: ['antigravity'], replicates: 1 });
  const reportedCell = report.cases[0].engines.antigravity.cells[0];
  assert.equal(reportedCell.deterministic.verdict, 'premise-not-met');
  assert.equal(reportedCell.deterministic.classifier.version, 18);
  assert.deepEqual(
    reportedCell.deterministic.previous.map((entry) => [entry.file, entry.classifier, entry.verdict]),
    [['inspection.001.json', 10, 'pass']],
  );
  const markdown = renderReport(report);
  assert.match(markdown, /classifier 18; earlier: inspection\.001\.json \(classifier 10, pass\)/);
});

test('reinspectRun refuses a run directory whose materialized source was altered after creation', () => {
  const driftedDir = path.join(scratch, 'runs', 'source-altered');
  const planned = planRun({
    suiteName: 'recompute',
    suitesRoot,
    engine: 'claude',
    model: 'claude-opus-5-5',
    effort: 'medium',
    replicates: 1,
    cases: ['settles'],
    source: { dir: source },
    runDir: driftedDir,
    executables: fakeExecutables,
    timeoutSeconds: 30,
  });
  executeRun(planned, { out: quiet });
  const skillFile = path.join(driftedDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md');
  fs.appendFileSync(skillFile, '\n<!-- altered after run -->\n');
  assert.throws(
    () => reinspectRun({ runDir: driftedDir, out: quiet }),
    /source snapshot no longer matches its recorded digest|source.*altered/i,
  );
});

test('reinspectRun refuses a missing source/, missing or invalid source-manifest.json, or altered suite/source snapshot with accurate recovery guidance', () => {
  const preserveAndRerun = /preserve the altered run directory as evidence and rerun in a new run directory/;
  const compareSource = /compare source\/ with source-manifest\.json/;
  const freshRun = (label) => {
    const dir = path.join(scratch, 'runs', `source-refusal-${label}`);
    executeRun(
      planRun({
        suiteName: 'recompute',
        suitesRoot,
        engine: 'claude',
        model: 'claude-opus-5-5',
        effort: 'medium',
        replicates: 1,
        cases: ['settles'],
        source: { dir: source },
        runDir: dir,
        executables: fakeExecutables,
        timeoutSeconds: 30,
      }),
      { out: quiet },
    );
    return dir;
  };
  const manifestFile = (dir) => path.join(dir, 'source-manifest.json');
  const scenarios = [
    {
      label: 'altered-suite',
      alter: (dir) => fs.appendFileSync(path.join(dir, 'suites', 'recompute', 'suite.json'), '\n'),
      names: /suite snapshot no longer matches its recorded hash/,
      expectCompare: false,
    },
    {
      label: 'altered-source',
      alter: (dir) =>
        fs.appendFileSync(path.join(dir, 'source', 'skills', 'clarify-artifact', 'SKILL.md'), '\nchanged\n'),
      names: /source snapshot no longer matches its recorded digest/,
      expectCompare: true,
    },
    {
      label: 'missing-source',
      alter: (dir) => fs.rmSync(path.join(dir, 'source'), { recursive: true, force: true }),
      names: /source\/ .*missing|no source\//i,
      expectCompare: false,
    },
    {
      label: 'missing-manifest',
      alter: (dir) => fs.rmSync(manifestFile(dir)),
      names: /source-manifest\.json is missing/,
      forbid: /is invalid \(source-manifest\.json is missing/,
      expectCompare: false,
    },
    {
      label: 'malformed-manifest',
      alter: (dir) => fs.writeFileSync(manifestFile(dir), '{ not json'),
      names: /source-manifest\.json/,
      expectCompare: true,
    },
    {
      label: 'array-files-manifest',
      alter: (dir) => writeJson(manifestFile(dir), { ...readJson(manifestFile(dir)), files: [] }),
      names: /source-manifest\.json/,
      expectCompare: true,
    },
    {
      label: 'digest-mismatched-manifest',
      alter: (dir) => {
        const recorded = readJson(manifestFile(dir));
        const [first] = Object.keys(recorded.files);
        recorded.files[first] = { ...recorded.files[first], sha256: '0'.repeat(64) };
        writeJson(manifestFile(dir), recorded);
      },
      names: /source-manifest\.json/,
      expectCompare: true,
    },
  ];
  for (const scenario of scenarios) {
    const dir = freshRun(scenario.label);
    scenario.alter(dir);
    let message = null;
    try {
      reinspectRun({ runDir: dir, out: quiet });
    } catch (error) {
      message = error.message;
    }
    assert.ok(message !== null, `${scenario.label}: reinspectRun refuses the run`);
    assert.match(message, scenario.names, `${scenario.label}: names what is wrong`);
    if (scenario.forbid) assert.doesNotMatch(message, scenario.forbid, `${scenario.label}: avoids misleading wording`);
    assert.match(message, preserveAndRerun, `${scenario.label}: names preserve-and-rerun recovery`);
    if (scenario.expectCompare) {
      assert.match(message, compareSource, `${scenario.label}: names compare source/ guidance`);
    } else {
      assert.doesNotMatch(message, compareSource, `${scenario.label}: omits irrelevant compare source/ guidance`);
    }
  }
});

test('loadSourceManifest and reinspectRun reject digest-preserving malformed manifest entries', () => {
  const dir = path.join(scratch, 'runs', 'malformed-manifest-entry-shape');
  executeRun(
    planRun({
      suiteName: 'recompute',
      suitesRoot,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'medium',
      replicates: 1,
      cases: ['settles'],
      source: { dir: source },
      runDir: dir,
      executables: fakeExecutables,
      timeoutSeconds: 30,
    }),
    { out: quiet },
  );
  const sourceDir = path.join(dir, 'source');
  const manifestPath = path.join(dir, 'source-manifest.json');
  const original = readJson(manifestPath);
  const [firstKey] = Object.keys(original.files);

  // Digest-preserving mutation: numeric bytes turned into string bytes.
  const stringBytes = {
    ...original,
    files: {
      ...original.files,
      [firstKey]: { sha256: original.files[firstKey].sha256, bytes: String(original.files[firstKey].bytes) },
    },
  };
  writeJson(manifestPath, stringBytes);
  assert.equal(
    loadSourceManifest(sourceDir, original.digest).ok,
    false,
    'string bytes rejected even when digest matches',
  );
  assert.equal(loadSourceManifest(sourceDir, null).ok, false, 'string bytes rejected without expectedDigest');
  assert.throws(() => reinspectRun({ runDir: dir, out: quiet }), /source-manifest\.json/);

  // Extra/mixed keys, bad sha256, empty link, negative bytes without expectedDigest.
  const badEntries = [
    ['mixed sha256+link', { sha256: 'a'.repeat(64), bytes: 6, link: 'x' }],
    ['non-hex sha256', { sha256: 'link:a', bytes: 6 }],
    ['negative bytes', { sha256: 'a'.repeat(64), bytes: -1 }],
    ['empty link', { link: '' }],
    ['extra key on file entry', { sha256: 'a'.repeat(64), bytes: 6, extra: true }],
    ['extra key on link entry', { link: 'target', extra: true }],
  ];
  for (const [label, entry] of badEntries) {
    writeJson(manifestPath, { digest: original.digest, files: { [firstKey]: entry } });
    assert.equal(loadSourceManifest(sourceDir, null).ok, false, `${label}: rejected by loadSourceManifest`);
  }
});

test('loadSourceManifest refuses keys and link text no filesystem can produce, including NUL encodings that reproduce a valid digest', () => {
  const dir = path.join(scratch, 'manifest-domain');
  const sourceDir = path.join(dir, 'source');
  fs.mkdirSync(sourceDir, { recursive: true });
  const manifestPath = path.join(dir, 'source-manifest.json');
  const load = (files, digest) => {
    writeJson(manifestPath, { files });
    return loadSourceManifest(sourceDir, digest);
  };
  const valid = { a: { link: 'x' }, b: { link: 'y' } };
  const digest = digestOfManifest(valid);
  assert.equal(load(valid, digest).ok, true, 'the valid two-link map loads');

  // Two entries folded into one through NUL in link text, then through NUL in a key.
  const sameDigest = [
    ['NUL in link text', { a: { link: 'x\0\nb\0link:y' } }],
    ['NUL in a key', { 'a\0link:x\0\nb': { link: 'y' } }],
  ];
  for (const [label, files] of sameDigest) {
    assert.equal(digestOfManifest(files), digest, `${label}: reproduces the valid map's digest`);
    assert.equal(load(files, digest).ok, false, `${label}: refused although the digest matches`);
  }

  for (const key of ['', '/abs', 'dir/', 'a//b', '.', './a', 'a/./b', '..', '../a', 'a/..']) {
    const result = load({ [key]: { link: 'x' } }, null);
    assert.equal(result.ok, false, `key ${JSON.stringify(key)}: refused`);
    assert.match(result.reason, /source-manifest\.json/, `key ${JSON.stringify(key)}: names the manifest`);
  }
});

test('reinspectRun refuses a missing, unparsable or invalid suite snapshot with its cause and the preserve-and-rerun recovery', () => {
  const preserveAndRerun = /preserve the altered run directory as evidence and rerun in a new run directory/;
  const scenarios = [
    {
      label: 'missing-suite',
      alter: (file) => fs.rmSync(file),
      cause: /not found/,
    },
    {
      label: 'unparsable-suite',
      alter: (file) => fs.writeFileSync(file, '{ not json'),
      cause: /JSON/,
    },
    {
      label: 'invalid-suite',
      alter: (file) => writeJson(file, { ...readJson(file), cases: [] }),
      cause: /must list its cases/,
    },
  ];
  for (const { label, alter, cause } of scenarios) {
    const dir = path.join(scratch, 'runs', `suite-refusal-${label}`);
    executeRun(
      planRun({
        suiteName: 'recompute',
        suitesRoot,
        engine: 'claude',
        model: 'claude-opus-5-5',
        effort: 'medium',
        replicates: 1,
        cases: ['settles'],
        source: { dir: source },
        runDir: dir,
        executables: fakeExecutables,
        timeoutSeconds: 30,
      }),
      { out: quiet },
    );
    alter(path.join(dir, 'suites', 'recompute', 'suite.json'));
    assert.throws(
      () => reinspectRun({ runDir: dir, out: quiet }),
      (error) => {
        assert.match(error.message, /suite snapshot/, `${label}: names the suite snapshot`);
        assert.match(error.message, cause, `${label}: keeps the loader's cause`);
        assert.match(error.message, preserveAndRerun, `${label}: gives the recovery`);
        return true;
      },
      `${label}: refused`,
    );
  }
});

test('source manifests keep root __proto__ and constructor files as own entries through JSON round trips, and reinspectRun refuses an added root __proto__', () => {
  const dir = path.join(scratch, 'manifest-proto-keys');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '__proto__'), 'proto\n');
  fs.writeFileSync(path.join(dir, 'constructor'), 'ctor\n');
  const manifest = manifestOf(dir);
  assert.equal(Object.getPrototypeOf(manifest), null, 'a new manifest has no prototype');
  assert.ok(Object.hasOwn(manifest, '__proto__'), 'root __proto__ is an own entry');
  assert.ok(Object.hasOwn(manifest, 'constructor'), 'root constructor is an own entry');
  assert.deepEqual(Object.keys(manifest).sort(), ['__proto__', 'constructor']);
  const digest = digestOfManifest(manifest);
  writeJson(path.join(path.dirname(dir), 'source-manifest.json'), { digest, files: manifest });
  const loaded = loadSourceManifest(dir, digest);
  assert.equal(loaded.ok, true, 'the round-tripped manifest loads against its digest');
  assert.equal(Object.getPrototypeOf(loaded.files), null, 'a loaded manifest has no prototype');
  assert.ok(Object.hasOwn(loaded.files, '__proto__'), 'root __proto__ survives the round trip');
  assert.equal(digestOfManifest(loaded.files), digest, 'the round trip keeps the digest');

  const run = (label) => {
    const runDirectory = path.join(scratch, 'runs', `proto-${label}`);
    executeRun(
      planRun({
        suiteName: 'recompute',
        suitesRoot,
        engine: 'claude',
        model: 'claude-opus-5-5',
        effort: 'medium',
        replicates: 1,
        cases: ['settles'],
        source: { dir: source },
        runDir: runDirectory,
        executables: fakeExecutables,
        timeoutSeconds: 30,
      }),
      { out: quiet },
    );
    return runDirectory;
  };
  const added = run('added');
  fs.writeFileSync(path.join(added, 'source', '__proto__'), 'added\n');
  assert.throws(
    () => reinspectRun({ runDir: added, out: quiet }),
    /no longer matches its recorded digest/,
    'an added root __proto__ alters the source digest',
  );

  // Changing an existing root __proto__ file also alters the digest and is refused.
  const srcWithProto = path.join(scratch, 'source-with-proto');
  fs.cpSync(source, srcWithProto, { recursive: true });
  fs.writeFileSync(path.join(srcWithProto, '__proto__'), 'initial\n');
  const changedDir = path.join(scratch, 'runs', 'proto-changed');
  executeRun(
    planRun({
      suiteName: 'recompute',
      suitesRoot,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'medium',
      replicates: 1,
      cases: ['settles'],
      source: { dir: srcWithProto },
      runDir: changedDir,
      executables: fakeExecutables,
      timeoutSeconds: 30,
    }),
    { out: quiet },
  );
  fs.writeFileSync(path.join(changedDir, 'source', '__proto__'), 'mutated\n');
  assert.throws(
    () => reinspectRun({ runDir: changedDir, out: quiet }),
    /no longer matches its recorded digest/,
    'a changed root __proto__ alters the source digest',
  );
});

test('loadSourceManifest refuses ill-formed Unicode in keys and link text that would reproduce the digest of a valid U+FFFD manifest', () => {
  const dir = path.join(scratch, 'manifest-unicode');
  const sourceDir = path.join(dir, 'source');
  fs.mkdirSync(sourceDir, { recursive: true });
  const manifestPath = path.join(dir, 'source-manifest.json');
  const load = (files, digest) => {
    writeJson(manifestPath, { files });
    return loadSourceManifest(sourceDir, digest);
  };
  const validKey = { 'a\uFFFD': { link: 'x' } };
  const validLink = { a: { link: 'x\uFFFD' } };
  assert.equal(load(validKey, digestOfManifest(validKey)).ok, true, 'a U+FFFD key loads');
  assert.equal(load(validLink, digestOfManifest(validLink)).ok, true, 'U+FFFD link text loads');
  for (const [label, files, digest] of [
    ['lone high surrogate key', { 'a\uD800': { link: 'x' } }, digestOfManifest(validKey)],
    ['lone low surrogate key', { 'a\uDC00': { link: 'x' } }, digestOfManifest(validKey)],
    ['lone high surrogate link', { a: { link: 'x\uD800' } }, digestOfManifest(validLink)],
    ['lone low surrogate link', { a: { link: 'x\uDC00' } }, digestOfManifest(validLink)],
  ]) {
    assert.equal(digestOfManifest(files), digest, `${label}: reproduces the valid digest`);
    assert.equal(load(files, digest).ok, false, `${label}: refused with the matching digest`);
    assert.equal(load(files, null).ok, false, `${label}: refused without an expected digest`);
  }
});

test('reinspectRun wraps unreadable or non-directory source/ scan failures with snapshot diagnosis, cause, and recovery guidance', () => {
  const runDirectory = path.join(scratch, 'runs', 'source-replaced-by-file');
  executeRun(
    planRun({
      suiteName: 'recompute',
      suitesRoot,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'medium',
      replicates: 1,
      cases: ['settles'],
      source: { dir: source },
      runDir: runDirectory,
      executables: fakeExecutables,
      timeoutSeconds: 30,
    }),
    { out: quiet },
  );
  const sourceDir = path.join(runDirectory, 'source');
  fs.rmSync(sourceDir, { recursive: true, force: true });
  fs.writeFileSync(sourceDir, 'not a directory\n');
  let caught = null;
  try {
    reinspectRun({ runDir: runDirectory, out: quiet });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, 'replacing source/ with a file throws an Error');
  assert.match(
    caught.message,
    /compare source\/ with source-manifest\.json; preserve the altered run directory as evidence and rerun in a new run directory/,
    'error includes sourceRecovery guidance',
  );
  assert.match(caught.message, /source\/|source snapshot/i, 'error names the source snapshot');
  assert.ok(caught.cause instanceof Error, 'the original filesystem error is kept as cause');
  assert.equal(caught.cause.code, 'ENOTDIR', 'the cause is the original ENOTDIR failure');
});

test('loadSourceManifest refuses duplicate JSON members at root, files, escape-equivalent, and entry levels against a valid control', () => {
  const dir = path.join(scratch, 'manifest-duplicate-members');
  const sourceDir = path.join(dir, 'source');
  fs.mkdirSync(sourceDir, { recursive: true });
  const manifestPath = path.join(dir, 'source-manifest.json');
  const validSha = 'a'.repeat(64);
  const validFiles = { 'demo.txt': { sha256: validSha, bytes: 4 } };
  const validDigest = digestOfManifest(validFiles);

  const loadRaw = (rawText, digest = validDigest) => {
    fs.writeFileSync(manifestPath, rawText);
    return loadSourceManifest(sourceDir, digest);
  };

  // Valid control passes with and without expectedDigest.
  const canonicalText = JSON.stringify({ files: validFiles });
  assert.equal(loadRaw(canonicalText, validDigest).ok, true, 'valid control loads with digest');
  assert.equal(loadRaw(canonicalText, null).ok, true, 'valid control loads without digest');

  for (const [label, rawText, memberPattern, pathPattern] of [
    ['duplicate root member', `{"files":{},"files":{"demo.txt":{"sha256":"${validSha}","bytes":4}}}`, /files/, /files/],
    [
      'duplicate files key (malformed-first, digest-matching last)',
      `{"files":{"demo.txt":"bad","demo.txt":{"sha256":"${validSha}","bytes":4}}}`,
      /demo\.txt/,
      /files\.demo\.txt|files.*demo\.txt/,
    ],
    [
      'escape-equivalent files key',
      `{"files":{"demo.txt":{"sha256":"${'b'.repeat(64)}","bytes":1},"\\u0064emo.txt":{"sha256":"${validSha}","bytes":4}}}`,
      /demo\.txt/,
      /files\.demo\.txt|files.*demo\.txt/,
    ],
    [
      'duplicate entry member',
      `{"files":{"demo.txt":{"sha256":"bad","sha256":"${validSha}","bytes":4}}}`,
      /sha256/,
      /files.*demo\.txt.*sha256/,
    ],
  ]) {
    const withDigest = loadRaw(rawText, validDigest);
    assert.equal(withDigest.ok, false, `${label}: refused with matching expectedDigest`);
    assert.match(withDigest.reason, /duplicate|repeat/i, `${label}: names duplicate/repeated member`);
    assert.match(withDigest.reason, memberPattern, `${label}: names the repeated member`);
    assert.match(withDigest.reason, pathPattern, `${label}: names the member path`);

    const withoutDigest = loadRaw(rawText, null);
    assert.equal(withoutDigest.ok, false, `${label}: refused without expectedDigest`);
  }
});

test('reinspection archives under one shared ordinal above both maxima and buildReport refuses torn attempt/inspection pairs with recovery while preserving controls', () => {
  const suitesRoot = path.join(scratch, 'suites-f0136');
  makeSuite(suitesRoot, 'coherence-check', [
    {
      id: 'ok-cell',
      directive: { readSkills: ['clarify-artifact'], reply: 'Which reader?' },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
    {
      id: 'crash-cell',
      directive: { crash: true, exit: 1 },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);

  const baseDir = path.join(scratch, 'run-f0136-base');
  executeRun(
    planRun({
      suiteName: 'coherence-check',
      suitesRoot,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      replicates: 1,
      source: { dir: source },
      runDir: baseDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet, now: () => Date.parse('2026-12-15T00:00:00.000Z') },
  );

  const clone = (label) => {
    const dir = path.join(scratch, `run-f0136-${label}`);
    fs.cpSync(baseDir, dir, { recursive: true });
    return dir;
  };
  const cellOf = (dir, caseId = 'ok-cell') => path.join(dir, 'attempts', caseId, 'claude', '001');
  const recoveryPattern =
    /node tests\/skills\/run\.mjs inspect --run-dir .*preserve the run directory as evidence and rerun in a new run directory/i;
  const assertRefused = (dir, label, mismatchPattern) => {
    assert.throws(
      () => buildReport({ runDir: dir, standingEngines: ['claude'], replicates: 1 }),
      (error) => {
        assert.match(error.message, /ok-cell\/claude\/001/, `${label}: names cell`);
        assert.match(error.message, /attempt\.json/, `${label}: names attempt.json`);
        assert.match(error.message, /inspection\.json/, `${label}: names inspection.json`);
        assert.match(error.message, mismatchPattern, `${label}: names mismatch`);
        assert.match(error.message, recoveryPattern, `${label}: includes inspect and preserve-and-rerun recovery`);
        return true;
      },
      `${label}: buildReport refuses torn pair`,
    );
  };

  // 1. Torn pair under a real (advancing) clock: old behavioral attempt beside newer ineligible inspection.
  const realClockDir = clone('real-clock-torn');
  const realClockCell = cellOf(realClockDir);
  const oldAttemptText = fs.readFileSync(path.join(realClockCell, 'attempt.json'), 'utf8');
  reinspectRun({
    runDir: realClockDir,
    cells: ['ok-cell/claude/001'],
    out: quiet,
    now: () => Date.parse('2026-12-15T00:01:00.000Z'),
  });
  const newerInspection = readJson(path.join(realClockCell, 'inspection.json'));
  newerInspection.observedIsolation = { certificationEligible: false, ineligibleReasons: ['hooks enabled'] };
  writeJson(path.join(realClockCell, 'inspection.json'), newerInspection);
  fs.writeFileSync(path.join(realClockCell, 'attempt.json'), oldAttemptText);
  assertRefused(realClockDir, 'real-clock torn pair', /classifier|inspectedAt|isolation|eligibility/i);

  // 2. Recovery from a torn Copilot pair: reinspectRun rewrites a coherent pair,
  // and buildReport then reports the isolation-ineligible cell as diagnostic-only.
  const copilotDir = path.join(scratch, 'run-f0136-copilot-recovery');
  const copilotSpawn = (_command, _args, { env }) => {
    const sessionDir = path.join(env.COPILOT_HOME, 'session-state', 's1');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), '{"type":"session.start","data":{"sessionId":"s1"}}\n');
    const stdout = [
      JSON.stringify({
        type: 'session.start',
        data: {
          selectedModel: 'claude-sonnet-5.5',
          reasoningEffort: 'low',
          copilotVersion: '1.0.117',
          sessionId: 's1',
        },
      }),
      JSON.stringify({
        type: 'assistant.message',
        data: { content: 'Which reader?', model: 'claude-sonnet-5.5', toolRequests: [] },
      }),
      JSON.stringify({ type: 'result', exitCode: 0, sessionId: 's1' }),
    ].join('\n');
    return { status: 0, signal: null, stdout: `${stdout}\n`, stderr: '', error: null };
  };
  executeRun(
    planRun({
      suiteName: 'coherence-check',
      suitesRoot,
      engine: 'copilot',
      model: 'claude-sonnet-5.5',
      effort: 'low',
      replicates: 1,
      source: { dir: source },
      runDir: copilotDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
      cases: ['ok-cell'],
    }),
    { out: quiet, now: () => Date.parse('2026-12-15T00:00:00.000Z'), spawn: copilotSpawn },
  );
  const copilotCell = path.join(copilotDir, 'attempts', 'ok-cell', 'copilot', '001');
  const oldCopilotAttempt = fs.readFileSync(path.join(copilotCell, 'attempt.json'), 'utf8');
  assert.equal(readJson(path.join(copilotCell, 'attempt.json')).status, 'behavioral');
  // Tamper settings.json so reinspection marks the cell ineligible, then restore old attempt.json to simulate a tear.
  fs.writeFileSync(path.join(copilotCell, 'copilot-home', 'settings.json'), '{"disableAllHooks":false}\n');
  reinspectRun({
    runDir: copilotDir,
    cells: ['ok-cell/copilot/001'],
    out: quiet,
    now: () => Date.parse('2026-12-15T00:01:00.000Z'),
  });
  fs.writeFileSync(path.join(copilotCell, 'attempt.json'), oldCopilotAttempt);
  assert.throws(
    () => buildReport({ runDir: copilotDir, standingEngines: ['copilot'], replicates: 1 }),
    /ok-cell\/copilot\/001/,
    'torn Copilot pair is refused before recovery',
  );
  const recovered = reinspectRun({
    runDir: copilotDir,
    cells: ['ok-cell/copilot/001'],
    out: quiet,
    now: () => Date.parse('2026-12-15T00:02:00.000Z'),
  });
  assert.equal(recovered.outcomes[0].ok, true, 'recovery reinspect succeeds');
  const recoveredReport = buildReport({ runDir: copilotDir, standingEngines: ['copilot'], replicates: 1 });
  assert.equal(
    recoveredReport.cases.find((c) => c.id === 'ok-cell').engines.copilot.cells[0].status,
    'diagnostic-only',
    'recovered Copilot cell reports as diagnostic-only',
  );
  assert.equal(
    recoveredReport.cases.find((c) => c.id === 'ok-cell').engines.copilot.status,
    'diagnostic-only',
    'recovered Copilot rollup is diagnostic-only, not certified',
  );

  // 3. Fixed-clock torn pairs with isolation flips in both directions, plus verdict and classifier version mismatches.
  const fixedTs = '2026-12-15T00:05:00.000Z';
  const makeFixedPair = (label, editAttempt, editInspection) => {
    const dir = clone(label);
    const cell = cellOf(dir);
    const attempt = readJson(path.join(cell, 'attempt.json'));
    const inspection = readJson(path.join(cell, 'inspection.json'));
    attempt.classifier = { version: CLASSIFIER.version, inspectedAt: fixedTs };
    inspection.classifier = { version: CLASSIFIER.version, inspectedAt: fixedTs };
    editAttempt(attempt);
    editInspection(inspection);
    writeJson(path.join(cell, 'attempt.json'), attempt);
    writeJson(path.join(cell, 'inspection.json'), inspection);
    return dir;
  };
  const flipToIneligible = makeFixedPair(
    'fixed-flip-ineligible',
    (a) => {
      a.status = 'behavioral';
      a.observedIsolation = { certificationEligible: true, ineligibleReasons: [] };
    },
    (i) => {
      i.observedIsolation = { certificationEligible: false, ineligibleReasons: ['tampered'] };
    },
  );
  assertRefused(flipToIneligible, 'fixed-clock behavioral beside ineligible inspection', /isolation|eligibility/i);

  const flipToEligible = makeFixedPair(
    'fixed-flip-eligible',
    (a) => {
      a.status = 'diagnostic-only';
      a.observedIsolation = { certificationEligible: false, ineligibleReasons: ['tampered'] };
    },
    (i) => {
      i.observedIsolation = { certificationEligible: true, ineligibleReasons: [] };
    },
  );
  assertRefused(flipToEligible, 'fixed-clock diagnostic-only beside eligible inspection', /isolation|eligibility/i);

  const verdictMismatch = makeFixedPair(
    'fixed-verdict-mismatch',
    (a) => {
      a.verdict = 'pass';
    },
    (i) => {
      i.verdict = 'fail';
    },
  );
  assertRefused(verdictMismatch, 'verdict mismatch', /verdict/i);

  const versionMismatch = makeFixedPair(
    'fixed-version-mismatch',
    (a) => {
      a.classifier.version = CLASSIFIER.version - 1;
    },
    () => {},
  );
  assertRefused(versionMismatch, 'classifier version mismatch', /classifier|version/i);

  // 4. Interruption between archive copies (orphan inspection.002.json and gap inspection.004.json):
  // recovery archives both active files under the next shared ordinal (005) above both maxima, with no collision.
  const archiveGapDir = clone('archive-gap-recovery');
  const archiveGapCell = cellOf(archiveGapDir);
  reinspectRun({
    runDir: archiveGapDir,
    cells: ['ok-cell/claude/001'],
    out: quiet,
    now: () => Date.parse('2026-12-15T00:01:00.000Z'),
  });
  fs.copyFileSync(path.join(archiveGapCell, 'inspection.json'), path.join(archiveGapCell, 'inspection.002.json'));
  fs.copyFileSync(path.join(archiveGapCell, 'inspection.json'), path.join(archiveGapCell, 'inspection.004.json'));
  const gapRes = reinspectRun({
    runDir: archiveGapDir,
    cells: ['ok-cell/claude/001'],
    out: quiet,
    now: () => Date.parse('2026-12-15T00:02:00.000Z'),
  });
  assert.equal(gapRes.outcomes[0].ok, true, 'recovery after archive interruption and gap succeeds');
  assert.deepEqual(
    gapRes.outcomes[0].kept,
    { inspection: 'inspection.005.json', attempt: 'attempt.005.json' },
    'both files are archived under one shared ordinal above both maxima',
  );
  assert.ok(fs.existsSync(path.join(archiveGapCell, 'inspection.005.json')));
  assert.ok(fs.existsSync(path.join(archiveGapCell, 'attempt.005.json')));
  assert.doesNotThrow(
    () => buildReport({ runDir: archiveGapDir, standingEngines: ['claude'], replicates: 1 }),
    'cell is reportable after archive-interruption recovery',
  );

  // 5. Controls: consistent diagnostic-only, legacy pre-classifier pair, matching-version no-timestamp pair, and transport-failure.
  const diagControl = makeFixedPair(
    'control-diagnostic-only',
    (a) => {
      a.status = 'diagnostic-only';
      a.reason = 'hooks enabled';
      a.observedIsolation = { certificationEligible: false, ineligibleReasons: ['hooks enabled'] };
    },
    (i) => {
      i.observedIsolation = { certificationEligible: false, ineligibleReasons: ['hooks enabled'] };
    },
  );
  const diagReport = buildReport({ runDir: diagControl, standingEngines: ['claude'], replicates: 1 });
  assert.equal(
    diagReport.cases.find((c) => c.id === 'ok-cell').engines.claude.cells[0].status,
    'diagnostic-only',
    'consistent diagnostic-only pair is accepted and reported as diagnostic-only',
  );
  assert.equal(
    diagReport.cases.find((c) => c.id === 'crash-cell').engines.claude.cells[0].status,
    'transport-failure',
    'transport-failure cell with null verdict is accepted',
  );

  const legacyDir = clone('control-legacy-no-classifier');
  const legacyCell = cellOf(legacyDir);
  const legacyAttempt = readJson(path.join(legacyCell, 'attempt.json'));
  const legacyInspection = readJson(path.join(legacyCell, 'inspection.json'));
  delete legacyAttempt.classifier;
  delete legacyAttempt.previous;
  delete legacyInspection.classifier;
  delete legacyInspection.previous;
  writeJson(path.join(legacyCell, 'attempt.json'), legacyAttempt);
  writeJson(path.join(legacyCell, 'inspection.json'), legacyInspection);
  assert.doesNotThrow(
    () => buildReport({ runDir: legacyDir, standingEngines: ['claude'], replicates: 1 }),
    'legacy pair with no classifier and no previous is accepted',
  );

  const noTsDir = clone('control-matching-version-no-ts');
  const noTsCell = cellOf(noTsDir);
  const noTsAttempt = readJson(path.join(noTsCell, 'attempt.json'));
  const noTsInspection = readJson(path.join(noTsCell, 'inspection.json'));
  noTsAttempt.classifier = { version: CLASSIFIER.version };
  noTsInspection.classifier = { version: CLASSIFIER.version };
  writeJson(path.join(noTsCell, 'attempt.json'), noTsAttempt);
  writeJson(path.join(noTsCell, 'inspection.json'), noTsInspection);
  assert.doesNotThrow(
    () => buildReport({ runDir: noTsDir, standingEngines: ['claude'], replicates: 1 }),
    'pair with matching classifier versions and neither carrying inspectedAt is accepted',
  );
});

test('reinspection replaces each record through a temporary file and removes it when a write fails, leaving the active pair untouched and recoverable', () => {
  const suitesRoot = path.join(scratch, 'suites-replace');
  makeSuite(suitesRoot, 'replace-check', [
    {
      id: 'ok-cell',
      directive: { readSkills: ['clarify-artifact'], reply: 'Which reader?' },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);
  const runDir = path.join(scratch, 'run-replace');
  executeRun(
    planRun({
      suiteName: 'replace-check',
      suitesRoot,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      replicates: 1,
      source: { dir: source },
      runDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet },
  );
  const cell = path.join(runDir, 'attempts', 'ok-cell', 'claude', '001');
  const active = () => ({
    attempt: fs.readFileSync(path.join(cell, 'attempt.json'), 'utf8'),
    inspection: fs.readFileSync(path.join(cell, 'inspection.json'), 'utf8'),
  });
  const before = active();

  const rename = mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('simulated rename failure'), { code: 'EIO' });
  });
  let failed;
  try {
    failed = reinspectRun({ runDir, out: quiet });
  } finally {
    rename.mock.restore();
  }
  assert.ok(rename.mock.callCount() > 0, 'records are replaced by renaming a temporary file into place');
  assert.equal(failed.outcomes[0].ok, false, 'a failed replacement is reported');
  assert.match(failed.outcomes[0].error, /simulated rename failure/);
  assert.deepEqual(active(), before, 'the active pair is untouched');
  assert.deepEqual(
    fs.readdirSync(cell).filter((name) => name.endsWith('.tmp')),
    [],
    'no temporary file is left behind',
  );

  // The failed attempt's archive copies stay; the next reinspection archives above them and succeeds.
  const recovered = reinspectRun({ runDir, out: quiet });
  assert.equal(recovered.outcomes[0].ok, true);
  assert.deepEqual(recovered.outcomes[0].kept, { inspection: 'inspection.002.json', attempt: 'attempt.002.json' });
  assert.deepEqual(
    fs.readdirSync(cell).filter((name) => name.endsWith('.tmp')),
    [],
    'no temporary file remains after a successful reinspection',
  );
  assert.doesNotThrow(() => buildReport({ runDir, standingEngines: ['claude'], replicates: 1 }));
});

test('buildReport refuses a real-clock torn pair whose attempt.json and inspection.json differ only in inspectedAt', () => {
  const suites = path.join(scratch, 'suites-inspected-at-only');
  makeSuite(suites, 'inspected-at-only', [
    {
      id: 'ok-cell',
      directive: { readSkills: ['clarify-artifact'], reply: 'Which reader?' },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);
  const dir = path.join(scratch, 'run-inspected-at-only');
  executeRun(
    planRun({
      suiteName: 'inspected-at-only',
      suitesRoot: suites,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      replicates: 1,
      source: { dir: source },
      runDir: dir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet, now: () => Date.parse('2026-12-15T00:00:00.000Z') },
  );
  const cell = path.join(dir, 'attempts', 'ok-cell', 'claude', '001');
  const oldAttemptText = fs.readFileSync(path.join(cell, 'attempt.json'), 'utf8');
  reinspectRun({
    runDir: dir,
    cells: ['ok-cell/claude/001'],
    out: quiet,
    now: () => Date.parse('2026-12-15T00:01:00.000Z'),
  });
  fs.writeFileSync(path.join(cell, 'attempt.json'), oldAttemptText);

  const attempt = readJson(path.join(cell, 'attempt.json'));
  const inspection = readJson(path.join(cell, 'inspection.json'));
  assert.equal(attempt.classifier.version, inspection.classifier.version, 'classifier versions agree');
  assert.equal(attempt.verdict, inspection.verdict, 'verdicts agree');
  assert.equal(
    attempt.observedIsolation?.certificationEligible ?? null,
    inspection.observedIsolation?.certificationEligible ?? null,
    'eligibility agrees',
  );
  assert.notEqual(attempt.classifier.inspectedAt, inspection.classifier.inspectedAt, 'only inspectedAt differs');

  assert.throws(
    () => buildReport({ runDir: dir, standingEngines: ['claude'], replicates: 1 }),
    (error) => {
      assert.match(error.message, /inspectedAt/);
      assert.match(error.message, /ok-cell\/claude\/001/);
      assert.match(error.message, /attempt\.json/);
      assert.match(error.message, /inspection\.json/);
      assert.match(
        error.message,
        /node tests\/skills\/run\.mjs inspect --run-dir .*preserve the run directory as evidence and rerun in a new run directory/i,
      );
      return true;
    },
  );
});

test('assertCoherentPair POSIX single-quotes spaced and apostrophe-bearing run directories so the recovery command runs in /bin/sh', () => {
  const suites = path.join(scratch, 'suites-spaced-recovery');
  makeSuite(suites, 'spaced-recovery', [
    {
      id: 'ok-cell',
      directive: { readSkills: ['clarify-artifact'], reply: 'Which reader?' },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);
  const spacedDir = path.join(scratch, "run with space and 'quote'");
  executeRun(
    planRun({
      suiteName: 'spaced-recovery',
      suitesRoot: suites,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      replicates: 1,
      source: { dir: source },
      runDir: spacedDir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet, now: () => Date.parse('2026-12-15T00:00:00.000Z') },
  );
  const canonicalRunDir = fs.realpathSync(spacedDir);
  const cell = path.join(canonicalRunDir, 'attempts', 'ok-cell', 'claude', '001');
  const oldAttemptText = fs.readFileSync(path.join(cell, 'attempt.json'), 'utf8');
  reinspectRun({
    runDir: canonicalRunDir,
    out: quiet,
    now: () => Date.parse('2026-12-15T00:01:00.000Z'),
  });
  fs.writeFileSync(path.join(cell, 'attempt.json'), oldAttemptText);

  let message = '';
  assert.throws(
    () => buildReport({ runDir: canonicalRunDir, standingEngines: ['claude'], replicates: 1 }),
    (error) => {
      message = error.message;
      return true;
    },
  );
  const match = /rerun (node tests\/skills\/run\.mjs inspect --run-dir .+) to rewrite a coherent pair/.exec(message);
  assert.ok(match, `recovery command present (got ${message})`);
  const command = match[1];
  const argToken = command.slice('node tests/skills/run.mjs inspect --run-dir '.length);
  assert.ok(argToken.startsWith("'") && argToken.endsWith("'"), `POSIX single-quoted runDir (got ${argToken})`);

  // Verify /bin/sh parses the recovery command's --run-dir value as one exact argument.
  const shell =
    process.platform === 'win32'
      ? path.resolve(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../bin/sh.exe')
      : '/bin/sh';
  const parsed = spawnSync(shell, ['-c', `set -- ${command}; printf '%s\\0' "$@"`], { encoding: 'utf8' });
  assert.equal(parsed.status, 0, parsed.stderr);
  const argv = parsed.stdout.split('\0').slice(0, -1);
  assert.deepEqual(argv, ['node', 'tests/skills/run.mjs', 'inspect', '--run-dir', canonicalRunDir]);

  // Running the emitted recovery command in /bin/sh recovers a reportable pair.
  const repoRoot = path.resolve(path.dirname(runner), '..', '..');
  const recovered = spawnSync(shell, ['-c', command], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.doesNotThrow(() => buildReport({ runDir: canonicalRunDir, standingEngines: ['claude'], replicates: 1 }));
});

test('replaceJson creates a unique sibling exclusively and leaves a pre-existing file untouched on EEXIST collision', () => {
  const suites = path.join(scratch, 'suites-replace-eexist');
  makeSuite(suites, 'replace-eexist', [
    {
      id: 'ok-cell',
      directive: { readSkills: ['clarify-artifact'], reply: 'Which reader?' },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
      semantic: [],
    },
  ]);
  const dir = path.join(scratch, 'run-replace-eexist');
  executeRun(
    planRun({
      suiteName: 'replace-eexist',
      suitesRoot: suites,
      engine: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      replicates: 1,
      source: { dir: source },
      runDir: dir,
      executables: fakeExecutables,
      timeoutSeconds: 60,
    }),
    { out: quiet },
  );
  const cell = path.join(dir, 'attempts', 'ok-cell', 'claude', '001');
  const predictable = path.join(cell, `.inspection.json.${process.pid}.tmp`);
  fs.writeFileSync(predictable, 'sentinel-predictable\n');

  let collidedPath = null;
  const originalOpenSync = fs.openSync;
  const open = mock.method(fs, 'openSync', (filePath, flags, mode) => {
    if (!collidedPath && flags === 'wx' && String(filePath).startsWith(cell)) {
      collidedPath = String(filePath);
      fs.writeFileSync(collidedPath, 'sentinel-collision\n');
      throw Object.assign(new Error(`EEXIST: file already exists, open '${collidedPath}'`), { code: 'EEXIST' });
    }
    return originalOpenSync.call(fs, filePath, flags, mode);
  });
  let failed;
  try {
    failed = reinspectRun({ runDir: dir, out: quiet });
  } finally {
    open.mock.restore();
  }
  assert.equal(failed.outcomes[0].ok, false, 'collision causes reinspection failure');
  assert.ok(collidedPath !== null, 'replaceJson opens its temporary sibling via fs.openSync(..., "wx")');
  assert.notEqual(collidedPath, predictable, 'temporary sibling includes a random suffix beyond PID');
  assert.equal(
    fs.readFileSync(collidedPath, 'utf8'),
    'sentinel-collision\n',
    'failed exclusive open must not delete the pre-existing file',
  );
  assert.equal(
    fs.readFileSync(predictable, 'utf8'),
    'sentinel-predictable\n',
    'unrelated pre-existing sibling survives untouched',
  );

  // Subsequent reinspection uses a fresh unique sibling and succeeds.
  const recovered = reinspectRun({ runDir: dir, out: quiet });
  assert.equal(recovered.outcomes[0].ok, true, 'subsequent reinspection succeeds after collision');
  assert.doesNotThrow(() => buildReport({ runDir: dir, standingEngines: ['claude'], replicates: 1 }));
});
