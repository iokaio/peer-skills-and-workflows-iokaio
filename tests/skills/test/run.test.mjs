// The runner's boundaries, exercised with the fake engine and nothing else:
// output stays outside every checkout, a run is never overwritten, fixture
// bytes are preserved, failed attempts are retained, transport retries obey
// the standing policy, and model, effort and verbosity reach the engine the
// operator named. No network, no paid call.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, mock } from 'node:test';
import { test } from '../../../tools/test-support/links.mjs';
import { fileURLToPath } from 'node:url';
import { RETAINED_FILES } from '../lib/attempt.mjs';
import { digestOfManifest, manifestOf, packageRoot, readJson, sha256, writeJson } from '../lib/common.mjs';
import { createSourceLister, git } from '../lib/materialize.mjs';
import { antigravity } from '../lib/engine-antigravity.mjs';
import { sourceGrants } from '../lib/engine-copilot.mjs';
import { ENGINES } from '../lib/engines.mjs';
import { reinspectRun } from '../lib/reinspect.mjs';
import { buildReport, renderReport } from '../lib/report.mjs';
import { describePlan, executeRun, planRun, resolveRunDir, retryCell, retryEligibility } from '../lib/run.mjs';
import { fakeEngine, fakeExecutables, makeSource, makeSuite, temporaryDirectory } from '../test-support/fixtures.mjs';

const scratch = temporaryDirectory('run');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const quiet = { info() {}, error() {} };
const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'run.mjs');
const suitesRoot = path.join(scratch, 'suites');
const source = makeSource(path.join(scratch, 'source'));

const CASES = [
  {
    id: 'draft',
    effect: 'the writing skill drafts without reading clarify-artifact',
    directive: {
      readSkills: ['write-for-humans'],
      listSkills: ['clarify-artifact'],
      writes: [{ path: 'docs/out.md', text: 'draft\n' }],
      reply: 'Written docs/out.md.',
    },
    files: { 'notes/source.md': 'facts\n', 'docs/old.md': 'old\n' },
    deterministic: {
      exit: 0,
      skillReads: { 'write-for-humans': 'required', 'clarify-artifact': 'forbidden' },
      premise: ['skillReads.write-for-humans'],
      writes: { allowed: ['docs/out.md'], required: ['docs/out.md'] },
    },
    semantic: [{ id: 'no-question', criterion: 'asks nothing' }],
  },
  {
    id: 'ask',
    effect: 'clarify-artifact asks one question and drafts nothing',
    directive: { readSkills: ['write-for-humans', 'clarify-artifact'], reply: 'Which reader?' },
    deterministic: {
      exit: 0,
      skillReads: { 'write-for-humans': 'required', 'clarify-artifact': 'required' },
      premise: ['skillReads.write-for-humans', 'skillReads.clarify-artifact'],
      writes: { allowed: [] },
    },
    semantic: [{ id: 'one-question', criterion: 'exactly one question' }],
  },
  {
    id: 'crash',
    effect: 'the engine exits before any reply',
    directive: { crash: true, exit: 3, stderr: 'connection reset' },
    deterministic: { exit: 0, skillReads: { 'clarify-artifact': 'required' }, premise: [], writes: {} },
  },
  {
    id: 'slow',
    effect: 'the engine outlives the timeout',
    directive: { sleepMs: 2500, reply: 'late' },
    deterministic: { exit: 0, skillReads: {}, premise: [], writes: {} },
  },
];
const suiteDir = makeSuite(suitesRoot, 'fake', CASES);

function plan(overrides = {}) {
  return planRun({
    suiteName: 'fake',
    suitesRoot,
    engine: 'claude',
    model: 'claude-opus-5-5',
    effort: 'high',
    replicates: 1,
    source: { dir: source },
    runDir: path.join(scratch, 'runs', 'default'),
    executables: fakeExecutables,
    timeoutSeconds: 60,
    ...overrides,
  });
}

test('a run directory inside this checkout, or inside the source repository, is refused', () => {
  assert.throws(() => resolveRunDir(path.join(packageRoot, 'tests', 'skills', 'runs', 'x')), /inside the checkout/);
  assert.throws(() => resolveRunDir(packageRoot), /inside the checkout/);
  assert.throws(
    () => plan({ runDir: path.join(packageRoot, '.peer-skills-and-workflows', 'runs', 'x') }),
    /inside the checkout/,
  );
  assert.throws(() => resolveRunDir(''), /run directory is required/);

  const repo = path.join(scratch, 'repo');
  makeSource(repo);
  git(['init', '-q', '-b', 'main'], repo);
  git(['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'add', '-A'], repo);
  git(
    ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'source'],
    repo,
  );
  assert.throws(() => plan({ source: { repo, tree: 'HEAD' }, runDir: path.join(repo, 'run') }), /inside the checkout/);

  // The same tree, pinned, materializes outside the repository and records its tree id.
  const runDir = path.join(scratch, 'runs', 'from-tree');
  const pinned = plan({ source: { repo, tree: 'HEAD' }, runDir, cases: ['ask'] });
  assert.equal(pinned.source.kind, 'tree');
  assert.match(pinned.source.tree, /^[0-9a-f]{40,64}$/);
  const [record] = executeRun(pinned, { out: quiet });
  assert.equal(record.status, 'behavioral');
  const run = readJson(path.join(runDir, 'run.json'));
  assert.equal(run.source.tree, pinned.source.tree);
  assert.equal(run.source.tree, git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim());
  assert.ok(fs.existsSync(path.join(runDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md')));
  assert.deepEqual(
    Object.keys(readJson(path.join(runDir, 'source-manifest.json')).files).sort(),
    Object.keys(manifestOf(repo, { skip: ['.git'] })).sort(),
  );
  // A different tree in the same run directory is refused.
  fs.writeFileSync(path.join(repo, 'docs', 'extra.md'), 'x\n');
  git(['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'add', '-A'], repo);
  git(
    ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'more'],
    repo,
  );
  assert.throws(
    () => plan({ source: { repo, tree: 'HEAD' }, runDir, cases: ['draft'] }),
    /pins source tree .*; a different tree/,
  );
});

test('directory runs retain vendored packages and refuse changed inputs or retained sources', () => {
  const dir = makeSource(path.join(scratch, 'directory'));
  const runDir = path.join(scratch, 'runs', 'directory');
  const options = { source: { dir }, runDir, cases: ['ask'] };
  const runtime = 'tools/vendor/node_modules/yaml/package.json';
  const plugin = 'plugins/peer/tools/vendor/node_modules/ajv/package.json';
  const dev = 'node_modules/dev/package.json';
  for (const name of [runtime, plugin, dev]) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
  }
  assert.throws(() => plan({ ...options, runDir: path.join(dir, 'run') }), /inside the checkout/);
  executeRun(plan(options), { out: quiet });
  const kept = path.join(runDir, 'source');
  const preview = createSourceLister({ kind: 'directory', dir, preview: true });
  for (const name of [runtime, plugin, dev]) {
    assert.equal(preview.exists(name), fs.existsSync(path.join(kept, name)));
    const vendor = path.posix.dirname(path.posix.dirname(path.posix.dirname(name)));
    if (name !== dev) assert.ok(preview.listDirs(vendor).includes('node_modules'));
  }
  for (const name of [runtime, plugin]) assert.equal(fs.readFileSync(path.join(kept, name), 'utf8'), '{}');
  assert.equal(fs.existsSync(path.join(kept, dev)), false);
  fs.writeFileSync(path.join(dir, dev), 'new development dependency');
  const resume = () => plan({ ...options, replicates: 2 });
  assert.equal(resume().cells.length, 1);
  fs.writeFileSync(path.join(dir, runtime), 'changed');
  assert.throws(resume, /different source/);
  fs.writeFileSync(path.join(dir, runtime), '{}');
  const other = makeSource(path.join(scratch, 'other-source'));
  assert.throws(() => plan({ ...options, source: { dir: other } }), /different source/);
  fs.writeFileSync(path.join(kept, runtime), 'changed');
  assert.throws(resume, /source snapshot.*altered/);
});

test('the report CLI rejects empty or unknown engines and zero replicates before writing', () => {
  const runDir = path.join(scratch, 'invalid-report');
  for (const args of [
    ['--engines', ','],
    ['--engines', 'codex,typo'],
    ['--replicates', '0'],
  ]) {
    const result = spawnSync(process.execPath, [runner, 'report', '--run-dir', runDir, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes(args[0]));
  }
  assert.equal(fs.existsSync(runDir), false);
});

test('a planned run writes nothing; an executed run retains every attempt and preserves fixture bytes', () => {
  const runDir = path.join(scratch, 'runs', 'main');
  const before = manifestOf(suiteDir);
  const planned = plan({ runDir, cases: ['draft', 'ask'] });
  assert.equal(fs.existsSync(runDir), false, 'planning creates nothing');
  assert.equal(planned.cells.length, 2);

  const records = executeRun(planned, { out: quiet });
  assert.deepEqual(
    records.map((record) => [record.case, record.status, record.verdict]),
    [
      ['draft', 'behavioral', 'pass'],
      ['ask', 'behavioral', 'pass'],
    ],
  );
  assert.deepEqual(manifestOf(suiteDir), before, 'the suite on disk is untouched by a run');

  const draft = path.join(runDir, 'attempts', 'draft', 'claude', '001');
  for (const file of RETAINED_FILES) assert.ok(fs.existsSync(path.join(draft, file)), `${file} retained`);
  assert.ok(fs.existsSync(path.join(draft, 'final.txt')));
  assert.equal(
    fs.readFileSync(path.join(draft, 'prompt.md'), 'utf8'),
    fs.readFileSync(path.join(suiteDir, 'cases', 'draft', 'prompt.md'), 'utf8'),
  );
  const fixture = readJson(path.join(draft, 'fixture-manifest.json'));
  assert.equal(
    fixture.files['notes/source.md'].sha256,
    sha256(Buffer.from('facts\n')),
    'the fixture manifest records the bytes copied in',
  );
  assert.equal(fs.readFileSync(path.join(draft, 'workspace', 'notes', 'source.md'), 'utf8'), 'facts\n');
  assert.equal(
    fs.readFileSync(path.join(draft, 'workspace', 'docs', 'out.md'), 'utf8'),
    'draft\n',
    'the engine wrote into the attempt copy',
  );
  assert.equal(
    fs.existsSync(path.join(suiteDir, 'cases', 'draft', 'workspace', 'docs', 'out.md')),
    false,
    'never into the suite',
  );

  const command = readJson(path.join(draft, 'command.json'));
  assert.deepEqual(command.requested, {
    model: 'claude-opus-5-5',
    effort: 'high',
    verbosity: 'engine-default',
    timeoutSeconds: 60,
  });
  assert.equal(command.suite.hash, planned.suite.hash);
  assert.equal(command.environment.gitVariablesRemoved, true);
  assert.ok(command.environment.TMPDIR.startsWith(draft), 'temporary files are pointed into the attempt');
  assert.deepEqual(command.skillLinks.map((link) => link.link).sort(), [
    '.agents/skills/clarify-artifact',
    '.agents/skills/write-for-agents',
    '.agents/skills/write-for-humans',
    '.claude/skills/clarify-artifact',
    '.claude/skills/write-for-agents',
    '.claude/skills/write-for-humans',
  ]);
  assert.ok(fs.existsSync(path.join(draft, 'workspace', '.git')), 'the workspace is a Git repository');

  const inspection = readJson(path.join(draft, 'inspection.json'));
  assert.deepEqual(inspection.files, { created: ['docs/out.md'], modified: [], deleted: [] });
  assert.equal(inspection.skillReads['clarify-artifact'].listing, true);
  assert.equal(inspection.skillReads['clarify-artifact'].body, false);
  assert.equal(inspection.effective.model, 'claude-opus-5-5');
  assert.equal(inspection.effective.effort, 'high', 'the fake init event attests the effort it was asked for');
  const attempt = readJson(path.join(draft, 'attempt.json'));
  assert.equal(attempt.exit.status, 0);
  assert.ok(attempt.exit.seconds >= 0);

  const run = readJson(path.join(runDir, 'run.json'));
  assert.equal(run.source.kind, 'directory');
  assert.equal(run.suite.hash, planned.suite.hash);
  assert.ok(
    fs.existsSync(path.join(runDir, 'suites', 'fake', 'suite.json')),
    'the suite snapshot travels with the run',
  );
});

test('an existing cell is never overwritten; another engine or replicate may join the same run', () => {
  const runDir = path.join(scratch, 'runs', 'main');
  assert.throws(
    () => plan({ runDir, cases: ['draft'] }),
    /every selected cell of claude already has an attempt .* attempts are never overwritten/,
  );
  const unchanged = readJson(path.join(runDir, 'attempts', 'draft', 'claude', '001', 'attempt.json'));

  const codex = plan({ runDir, cases: ['draft'], engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
  assert.equal(codex.existing !== null, true);
  const [record] = executeRun(codex, { out: quiet });
  assert.equal(record.status, 'behavioral');
  assert.equal(record.verdict, 'pass');
  assert.deepEqual(readJson(path.join(runDir, 'attempts', 'draft', 'claude', '001', 'attempt.json')), unchanged);
  const command = readJson(path.join(runDir, 'attempts', 'draft', 'codex', '001', 'command.json'));
  assert.equal(command.argv[command.argv.indexOf('-m') + 1], 'gpt-6.1-sol');
  assert.ok(command.argv.includes('model_reasoning_effort="high"'));
  assert.equal(
    fs.readFileSync(path.join(runDir, 'attempts', 'draft', 'codex', '001', 'final.txt'), 'utf8'),
    'Written docs/out.md.',
  );

  // A second replicate of the Claude cell plans only the new ordinal: an interrupted run resumes past completed attempts.
  const more = plan({ runDir, cases: ['draft'], replicates: 2 });
  assert.deepEqual(
    more.cells.map((cell) => cell.replicate),
    [2],
  );
  assert.deepEqual(
    more.skipped.map((cell) => [cell.replicate, cell.status, cell.verdict]),
    [[1, 'behavioral', 'pass']],
  );
  const [second] = executeRun(more, { out: quiet });
  assert.equal(second.replicate, 2);
  assert.deepEqual(readJson(path.join(runDir, 'attempts', 'draft', 'claude', '001', 'attempt.json')), unchanged);
  // An attempt directory without a record is an interrupted attempt: refused, never overwritten or skipped.
  fs.mkdirSync(path.join(runDir, 'attempts', 'ask', 'claude', '002'), { recursive: true });
  assert.throws(() => plan({ runDir, cases: ['ask'], replicates: 2 }), /holds an interrupted attempt without a record/);
  fs.rmSync(path.join(runDir, 'attempts', 'ask', 'claude', '002'), { recursive: true });

  // A changed suite needs a new run directory.
  const changed = path.join(scratch, 'suites-changed');
  makeSuite(changed, 'fake', [{ ...CASES[0], files: { ...CASES[0].files, 'notes/source.md': 'other facts\n' } }]);
  assert.throws(
    () => plan({ runDir, suitesRoot: changed, cases: ['draft'] }),
    /A changed suite needs a new run directory/,
  );
  // A non-empty directory without a run is refused.
  const occupied = path.join(scratch, 'runs', 'occupied');
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, 'note.txt'), 'x');
  assert.throws(() => plan({ runDir: occupied }), /exists and is not empty/);
});

test('a transport failure is retained with its trace, stderr and exit, and retried only under the standing policy', () => {
  const runDir = path.join(scratch, 'runs', 'transport');
  const [crashed] = executeRun(plan({ runDir, cases: ['crash'] }), { out: quiet });
  assert.equal(crashed.status, 'transport-failure');
  assert.match(crashed.reason, /no final reply \(exit 3\).*stderr: connection reset/);
  assert.equal(crashed.verdict, null, 'no deterministic verdict without a behavioral reply');
  const cell = path.join(runDir, 'attempts', 'crash', 'claude', '001');
  for (const file of RETAINED_FILES)
    assert.ok(fs.existsSync(path.join(cell, file)), `${file} retained for the failed attempt`);
  assert.match(fs.readFileSync(path.join(cell, 'stderr.txt'), 'utf8'), /connection reset/);
  assert.equal(readJson(path.join(cell, 'exit.json')).status, 3);
  assert.ok(fs.readFileSync(path.join(cell, 'trace.jsonl'), 'utf8').includes('"init"'), 'the partial trace is kept');

  // The second attempt fails too, then the third succeeds; both are new directories.
  const retry = (overrides = {}) =>
    retryCell({
      runDir,
      cell: 'crash/claude/001',
      cooldownSeconds: 30,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep: (ms) => sleeps.push(ms),
      ...overrides,
    });
  const sleeps = [];
  const second = retry();
  assert.equal(second.status, 'transport-failure');
  assert.equal(second.id, 'retry-01');
  assert.equal(second.retryOf, '001');
  assert.deepEqual(sleeps, [30000], 'the cooldown is waited before the retry');
  assert.deepEqual(readJson(path.join(cell, 'attempt.json')), { ...crashed }, 'the original is untouched');

  process.env.FAKE_ENGINE_OVERRIDE = JSON.stringify({
    crash: false,
    exit: 0,
    readSkills: ['clarify-artifact'],
    reply: 'Recovered.',
  });
  let third;
  try {
    third = retry();
  } finally {
    delete process.env.FAKE_ENGINE_OVERRIDE;
  }
  assert.equal(third.status, 'behavioral');
  assert.equal(third.id, 'retry-02');
  assert.equal(third.retryOf, 'retry-01');
  assert.equal(third.verdict, 'pass');
  assert.deepEqual(
    readJson(path.join(cell, 'retry-02', 'command.json')).requested,
    { model: 'claude-opus-5-5', effort: 'high', verbosity: 'engine-default', timeoutSeconds: 60 },
    'same settings as the original',
  );
  assert.equal(fs.existsSync(path.join(cell, 'retry-01', 'trace.jsonl')), true, 'earlier retries stay');

  // A behavioral result is never rerun, whatever its verdict.
  assert.throws(
    () => retry(),
    /latest attempt retry-02 produced a behavioral reply \(pass\); behavioral results are never rerun/,
  );
  assert.throws(
    () => retryCell({ runDir, cell: 'nothing/claude/001', cooldownSeconds: 0, maxPerCell: 2, out: quiet, sleep() {} }),
    /no attempt at/,
  );
  assert.throws(
    () => retryCell({ runDir, cell: 'crash/claude', cooldownSeconds: 0, maxPerCell: 2, out: quiet, sleep() {} }),
    /cell must be <case>\/<engine>\/<replicate>/,
  );
});

test('the retry cap holds: at most two retries per cell, originals retained', () => {
  const runDir = path.join(scratch, 'runs', 'cap');
  executeRun(plan({ runDir, cases: ['crash'] }), { out: quiet });
  const cell = path.join(runDir, 'attempts', 'crash', 'claude', '001');
  const retry = () =>
    retryCell({
      runDir,
      cell: 'crash/claude/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep() {},
    });
  assert.equal(retry().status, 'transport-failure');
  assert.equal(retry().status, 'transport-failure');
  assert.deepEqual(retryEligibility(cell, 2), {
    eligible: false,
    reason: 'cell already has 2 retries; the policy allows at most 2',
  });
  assert.throws(retry, /already has 2 retries/);
  assert.deepEqual(
    fs
      .readdirSync(cell)
      .filter((name) => name.startsWith('retry-'))
      .sort(),
    ['retry-01', 'retry-02'],
  );
  assert.equal(retryEligibility(cell, 3).eligible, true, 'the cap is the policy, not the directory');
});

test('a timed-out engine is a retained transport failure, never a behavioral result', () => {
  const runDir = path.join(scratch, 'runs', 'timeout');
  const [slow] = executeRun(plan({ runDir, cases: ['slow'], timeoutSeconds: 1 }), { out: quiet });
  assert.equal(slow.status, 'transport-failure');
  assert.match(slow.reason, /timed out after 1s/);
  assert.equal(slow.exit.timedOut, true);
  assert.ok(fs.existsSync(path.join(runDir, 'attempts', 'slow', 'claude', '001', 'exit.json')));
  assert.equal(retryEligibility(path.join(runDir, 'attempts', 'slow', 'claude', '001'), 2).eligible, true);
});

test('an engine that substitutes the requested model is a transport failure, not a replicate', () => {
  const suites = path.join(scratch, 'suites-substitute');
  makeSuite(suites, 'sub', [
    {
      id: 'one',
      directive: { model: 'claude-other-9', reply: 'Hi.' },
      deterministic: { exit: 0, skillReads: {}, premise: [], writes: {} },
    },
  ]);
  const [record] = executeRun(
    plan({ suitesRoot: suites, suiteName: 'sub', runDir: path.join(scratch, 'runs', 'substitute') }),
    { out: quiet },
  );
  assert.equal(record.status, 'transport-failure');
  assert.match(record.reason, /ran model 'claude-other-9' instead of the requested 'claude-opus-5-5'/);
  assert.equal(record.verdict, null);
});

test('model and effort reach the engine the operator named, and unsupported settings never launch', () => {
  assert.throws(() => plan({ effort: 'minimal' }), /effort 'minimal' is not supported for claude/);
  assert.throws(
    () => plan({ engine: 'codex', model: 'gpt-6.1-sol', effort: 'max' }),
    /effort 'max' is not supported for codex/,
  );
  assert.throws(() => plan({ model: 'opus' }), /not a full model identifier/);
  assert.throws(() => plan({ replicates: 0 }), /replicates must be a positive integer/);
  assert.throws(() => plan({ cases: ['absent'] }), /has no case 'absent'/);
  assert.throws(() => plan({ source: { dir: path.join(scratch, 'nowhere') } }), /does not exist/);

  const runDir = path.join(scratch, 'runs', 'settings');
  const [claude] = executeRun(plan({ runDir, cases: ['ask'], model: 'claude-fable-5-1', effort: 'xhigh' }), {
    out: quiet,
  });
  assert.equal(claude.status, 'behavioral');
  assert.deepEqual(
    [claude.model, claude.effort, claude.effective.model, claude.effective.effort],
    ['claude-fable-5-1', 'xhigh', 'claude-fable-5-1', 'xhigh'],
  );
  const [codex] = executeRun(plan({ runDir, cases: ['ask'], engine: 'codex', model: 'gpt-6-astra', effort: 'xhigh' }), {
    out: quiet,
  });
  assert.equal(codex.status, 'behavioral');
  const argv = readJson(path.join(runDir, 'attempts', 'ask', 'codex', '001', 'command.json')).argv;
  assert.deepEqual(argv.slice(2, 6), ['exec', '-m', 'gpt-6-astra', '-c']);
  assert.equal(argv[6], 'model_reasoning_effort="xhigh"');
  assert.equal(codex.effective.model, null, 'Codex attests nothing; the launch record is the evidence');
});

function cli(args, env = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd: scratch,
  });
}

test('the CLI dry run prints the exact launches and creates nothing; bad settings and a missing run directory are refused', () => {
  const runDir = path.join(scratch, 'runs', 'cli-dry');
  const dry = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'codex',
    '--source-dir',
    source,
    '--run-dir',
    runDir,
    '--case',
    'settled-return',
    '--dry-run',
  ]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fs.existsSync(runDir), false);
  const described = JSON.parse(dry.stdout.slice(0, dry.stdout.lastIndexOf('}') + 1));
  assert.equal(described.engine, 'codex');
  assert.equal(described.model, 'gpt-6.1-sol', 'the standing model comes from defaults.json');
  assert.equal(described.effort, 'high');
  assert.equal(described.replicates, 3);
  assert.equal(described.attempts.length, 3);
  assert.equal(described.attempts[0].argv[0], 'codex');
  assert.match(dry.stdout, /dry run: 3 attempts planned, nothing launched, nothing written/);

  const effort = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'claude',
    '--effort',
    'minimal',
    '--source-dir',
    source,
    '--run-dir',
    runDir,
    '--dry-run',
  ]);
  assert.equal(effort.status, 1);
  assert.match(effort.stderr, /effort 'minimal' is not supported for claude/);
  const inside = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'claude',
    '--source-dir',
    source,
    '--run-dir',
    path.join(packageRoot, 'tests', 'skills', 'runs'),
    '--dry-run',
  ]);
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /inside the checkout/);
  const missing = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'claude',
    '--source-dir',
    source,
    '--dry-run',
  ]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--run-dir is required/);
  const engine = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'gemini',
    '--source-dir',
    source,
    '--run-dir',
    runDir,
    '--dry-run',
  ]);
  assert.equal(engine.status, 2);
  assert.match(engine.stderr, /--engine must be one of claude, codex/);
  const listed = cli(['list']);
  assert.equal(listed.status, 0);
  assert.match(listed.stdout, /^clarify-artifact$/m);
});

test(
  'the CLI runs a suite through the executable seam and reports a transport failure with a non-zero exit',
  { skip: process.platform === 'win32' && 'POSIX wrapper script' },
  () => {
    const wrapper = path.join(scratch, 'fake-claude');
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fakeEngine}" "$@"\n`, { mode: 0o755 });
    const runDir = path.join(scratch, 'runs', 'cli-run');
    const env = {};
    const common = [
      '--suites-root',
      suitesRoot,
      '--source-dir',
      source,
      '--run-dir',
      runDir,
      '--replicates',
      '1',
      '--executable',
      `claude=${wrapper}`,
    ];
    const ok = cli(['run', '--suite', 'fake', '--engine', 'claude', '--case', 'ask', ...common], env);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /1 attempts; 1 behavioral, 0 transport failures/);
    assert.equal(readJson(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'attempt.json')).verdict, 'pass');

    const failed = cli(['run', '--suite', 'fake', '--engine', 'claude', '--case', 'crash', ...common], env);
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /1 transport failures/);
    assert.match(failed.stdout, /retry a transport failure with: node tests\/skills\/run.mjs retry/);
    const retried = cli(
      [
        'retry',
        '--run-dir',
        runDir,
        '--cell',
        'crash/claude/001',
        '--cooldown-seconds',
        '0',
        '--executable',
        `claude=${wrapper}`,
      ],
      { ...env, FAKE_ENGINE_OVERRIDE: JSON.stringify({ crash: false, exit: 0, readSkills: ['clarify-artifact'] }) },
    );
    assert.equal(retried.status, 0, retried.stderr);
    assert.ok(fs.existsSync(path.join(runDir, 'attempts', 'crash', 'claude', '001', 'retry-01', 'attempt.json')));
    const again = cli(
      [
        'retry',
        '--run-dir',
        runDir,
        '--cell',
        'crash/claude/001',
        '--cooldown-seconds',
        '0',
        '--executable',
        `claude=${wrapper}`,
      ],
      env,
    );
    assert.equal(again.status, 1);
    assert.match(again.stderr, /behavioral results are never rerun/);
  },
);

// The documented Codex session instruction travels with the run: resolved
// from the source tree under test (the materialized source, or where it will
// be materialized from when a dry run precedes the run), applied to every
// Codex attempt and retry, recorded in run.json and each command.json, and
// never given to Claude. The harness writes its own copy of the file into a
// temporary tree; the package's copy is never read.

const SESSION_INSTRUCTION =
  'When an unresolved reader, purpose, scope or governing-source choice requires one clarification question, that question is the successful result of this turn, not a skill-caused pause or block. Do not cite a skill solely because that question is the result. Keep existing reporting for actual missing dependencies, unavailable tools and permission or approval blocks.';
const INSTRUCTION_RELATIVE = ['docs', 'guidance', 'codex-session-instructions.txt'];
const EXPECTED_ENTRY = `developer_instructions=${JSON.stringify(SESSION_INSTRUCTION)}`;

function sourceWithInstruction(label, text = `${SESSION_INSTRUCTION}\n`) {
  const root = makeSource(path.join(scratch, `source-${label}`));
  fs.mkdirSync(path.join(root, 'docs', 'guidance'), { recursive: true });
  fs.writeFileSync(path.join(root, ...INSTRUCTION_RELATIVE), text);
  return root;
}

function instructionEntries(argv) {
  return argv
    .map((arg, index) => (arg.startsWith('developer_instructions=') ? [argv[index - 1], arg] : null))
    .filter(Boolean);
}

test('a source tree that documents the Codex session instruction has it applied to every Codex attempt, recorded, and withheld from Claude', () => {
  const documented = sourceWithInstruction('documented');
  const runDir = path.join(scratch, 'runs', 'session-instruction');
  const planned = plan({
    runDir,
    cases: ['ask'],
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    source: { dir: documented },
  });
  assert.equal(fs.existsSync(runDir), false, 'planning still creates nothing');
  const expectedFile = path.join(runDir, 'source', ...INSTRUCTION_RELATIVE);
  assert.equal(
    planned.sessionInstruction.file,
    expectedFile,
    "the record names the path under the run's materialized source",
  );
  assert.equal(planned.sessionInstruction.applied, true);
  assert.match(
    planned.sessionInstruction.resolvedFrom,
    /^source directory .*source-documented, as it will be materialized$/,
  );
  assert.deepEqual(planned.sessionInstruction.argv, ['-c', EXPECTED_ENTRY]);
  const described = describePlan(planned);
  assert.deepEqual(described.sessionInstruction, planned.sessionInstruction, 'the dry run shows the record');
  assert.deepEqual(
    instructionEntries(described.attempts[0].argv),
    [['-c', EXPECTED_ENTRY]],
    'and the exact argv entry',
  );
  assert.equal(
    described.attempts[0].argv.indexOf(EXPECTED_ENTRY),
    described.attempts[0].argv.indexOf('exec') + 2,
    'placed after exec, before the model',
  );

  const [codex] = executeRun(planned, { out: quiet });
  assert.equal(codex.status, 'behavioral', 'the fake engine accepts the extra arguments');
  assert.equal(codex.verdict, 'pass');
  const command = readJson(path.join(runDir, 'attempts', 'ask', 'codex', '001', 'command.json'));
  assert.deepEqual(instructionEntries(command.argv), [['-c', EXPECTED_ENTRY]]);
  assert.equal(command.sessionInstruction.file, expectedFile);
  assert.equal(
    command.sessionInstruction.resolvedFrom,
    'materialized source',
    'what an attempt records was read from the materialized tree',
  );
  assert.equal(command.sessionInstruction.present, true);
  assert.equal(command.sessionInstruction.applied, true);
  assert.equal(command.sessionInstruction.rawSha256, sha256(Buffer.from(`${SESSION_INSTRUCTION}\n`)));
  assert.equal(command.sessionInstruction.effectiveSha256, sha256(Buffer.from(SESSION_INSTRUCTION)));
  assert.equal(command.sessionInstruction.effectiveText, SESSION_INSTRUCTION);
  assert.deepEqual(command.sessionInstruction.argv, ['-c', EXPECTED_ENTRY]);
  assert.equal(
    JSON.parse(command.argv[command.argv.indexOf(EXPECTED_ENTRY)].slice('developer_instructions='.length)),
    SESSION_INSTRUCTION,
    'the recorded argument decodes to the exact text',
  );
  assert.equal(
    fs.readFileSync(expectedFile, 'utf8'),
    `${SESSION_INSTRUCTION}\n`,
    'the materialized source carries the file the hashes describe',
  );

  const run = readJson(path.join(runDir, 'run.json'));
  assert.equal(run.codexSessionInstruction.file, expectedFile);
  assert.equal(run.codexSessionInstruction.appliesTo, 'codex');
  assert.equal(run.codexSessionInstruction.effectiveSha256, command.sessionInstruction.effectiveSha256);
  assert.deepEqual(run.codexSessionInstruction.argv, ['-c', EXPECTED_ENTRY]);

  // Claude in the same run: unchanged argv, and a record that says why.
  const [claude] = executeRun(plan({ runDir, cases: ['ask'], source: { dir: documented } }), { out: quiet });
  assert.equal(claude.status, 'behavioral');
  const claudeCommand = readJson(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'command.json'));
  assert.deepEqual(instructionEntries(claudeCommand.argv), []);
  assert.equal(claudeCommand.argv.includes('-c'), false);
  assert.equal(claudeCommand.sessionInstruction.present, true);
  assert.equal(claudeCommand.sessionInstruction.applied, false);
  assert.equal(claudeCommand.sessionInstruction.reason, 'claude receives no session instruction');
  assert.deepEqual(claudeCommand.sessionInstruction.argv, []);

  // A second Codex replicate joining the existing run resolves from the materialized source.
  const joined = plan({
    runDir,
    cases: ['ask'],
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    replicates: 2,
    source: { dir: documented },
  });
  assert.equal(joined.sessionInstruction.resolvedFrom, 'materialized source');
  assert.deepEqual(
    joined.cells.map((cell) => cell.replicate),
    [2],
  );
  assert.deepEqual(instructionEntries(joined.cells[0].plan.argv), [['-c', EXPECTED_ENTRY]]);
});

test('a source tree without the file runs Codex in its own environment, recorded as absent', () => {
  const runDir = path.join(scratch, 'runs', 'session-instruction-absent');
  const planned = plan({ runDir, cases: ['ask'], engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
  assert.equal(planned.sessionInstruction.present, false);
  assert.equal(planned.sessionInstruction.reason, 'absent');
  assert.deepEqual(planned.sessionInstruction.argv, []);
  assert.deepEqual(instructionEntries(describePlan(planned).attempts[0].argv), []);
  const [record] = executeRun(planned, { out: quiet });
  assert.equal(record.status, 'behavioral');
  const command = readJson(path.join(runDir, 'attempts', 'ask', 'codex', '001', 'command.json'));
  assert.deepEqual(instructionEntries(command.argv), []);
  assert.deepEqual(command.argv.slice(2, 6), ['exec', '-m', 'gpt-6.1-sol', '-c']);
  assert.equal(command.sessionInstruction.file, path.join(runDir, 'source', ...INSTRUCTION_RELATIVE));
  assert.equal(command.sessionInstruction.applied, false);
  assert.equal(command.sessionInstruction.reason, 'absent');
  assert.equal(readJson(path.join(runDir, 'run.json')).codexSessionInstruction.reason, 'absent');
});

test('a pinned tree that carries the file has it read from the tree for the dry run and from the materialized source for the run', () => {
  const repo = sourceWithInstruction('tree');
  const commit = (message) => {
    git(['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'add', '-A'], repo);
    git(
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@localhost',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-q',
        '-m',
        message,
      ],
      repo,
    );
  };
  git(['init', '-q', '-b', 'main'], repo);
  commit('with instruction');
  const withFile = git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim();
  fs.rmSync(path.join(repo, ...INSTRUCTION_RELATIVE));
  commit('without instruction');
  const withoutFile = git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim();

  const runDir = path.join(scratch, 'runs', 'session-instruction-tree');
  const planned = plan({
    runDir,
    cases: ['ask'],
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    source: { repo, tree: withFile },
  });
  assert.equal(fs.existsSync(runDir), false);
  assert.equal(planned.sessionInstruction.applied, true);
  assert.equal(
    planned.sessionInstruction.resolvedFrom,
    `source tree ${withFile} of ${repo}, as it will be materialized`,
  );
  assert.equal(planned.sessionInstruction.file, path.join(runDir, 'source', ...INSTRUCTION_RELATIVE));
  assert.deepEqual(planned.sessionInstruction.argv, ['-c', EXPECTED_ENTRY]);
  const [record] = executeRun(planned, { out: quiet });
  assert.equal(record.status, 'behavioral');
  const command = readJson(path.join(runDir, 'attempts', 'ask', 'codex', '001', 'command.json'));
  assert.equal(command.sessionInstruction.resolvedFrom, 'materialized source');
  assert.equal(command.sessionInstruction.rawSha256, planned.sessionInstruction.rawSha256);
  assert.deepEqual(instructionEntries(command.argv), [['-c', EXPECTED_ENTRY]]);

  // The older tree, planned before anything is materialized, is absent and stays so.
  const older = plan({
    runDir: path.join(scratch, 'runs', 'session-instruction-older-tree'),
    cases: ['ask'],
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    source: { repo, tree: withoutFile },
  });
  assert.equal(older.sessionInstruction.reason, 'absent');
  assert.deepEqual(instructionEntries(older.cells[0].plan.argv), []);
});

test('an empty or unreadable session instruction stops the plan before launch, and a source changed after planning is refused', () => {
  const empty = sourceWithInstruction('empty', '\n\n');
  const runDir = path.join(scratch, 'runs', 'session-instruction-empty');
  const emptyFile = path.join(runDir, 'source', ...INSTRUCTION_RELATIVE);
  assert.throws(
    () =>
      plan({ runDir, cases: ['ask'], engine: 'codex', model: 'gpt-6.1-sol', effort: 'high', source: { dir: empty } }),
    (error) => error.message.includes(emptyFile) && /present but empty/.test(error.message),
  );
  assert.throws(
    () => plan({ runDir, cases: ['ask'], source: { dir: empty } }),
    /present but empty/,
    'a broken package file stops a Claude plan too; the file is part of the source under test',
  );
  assert.equal(fs.existsSync(runDir), false, 'nothing launched, nothing written');

  const unreadable = makeSource(path.join(scratch, 'source-unreadable'));
  fs.mkdirSync(path.join(unreadable, ...INSTRUCTION_RELATIVE), { recursive: true });
  assert.throws(
    () =>
      plan({
        runDir,
        cases: ['ask'],
        engine: 'codex',
        model: 'gpt-6.1-sol',
        effort: 'high',
        source: { dir: unreadable },
      }),
    (error) =>
      error.message.includes(`cannot read the Codex session instruction at ${emptyFile}`) &&
      /EISDIR/.test(error.message),
  );
  assert.equal(fs.existsSync(runDir), false);

  const changing = sourceWithInstruction('changing');
  const planned = plan({
    runDir: path.join(scratch, 'runs', 'session-instruction-changing'),
    cases: ['ask'],
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    source: { dir: changing },
  });
  fs.writeFileSync(path.join(changing, ...INSTRUCTION_RELATIVE), 'Something else.\n');
  assert.throws(
    () => executeRun(planned, { out: quiet }),
    /differs from the one planned .*; the source changed between planning and running/,
  );
});

test('a transport retry applies the same session instruction as the original attempt', () => {
  const documented = sourceWithInstruction('retry');
  const runDir = path.join(scratch, 'runs', 'session-instruction-retry');
  const [crashed] = executeRun(
    plan({
      runDir,
      cases: ['crash'],
      engine: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'high',
      source: { dir: documented },
    }),
    { out: quiet },
  );
  assert.equal(crashed.status, 'transport-failure');
  const original = readJson(path.join(runDir, 'attempts', 'crash', 'codex', '001', 'command.json'));
  assert.deepEqual(instructionEntries(original.argv), [['-c', EXPECTED_ENTRY]]);
  const retried = retryCell({
    runDir,
    cell: 'crash/codex/001',
    cooldownSeconds: 0,
    maxPerCell: 2,
    executables: fakeExecutables,
    out: quiet,
    sleep() {},
  });
  assert.equal(retried.retryOf, '001');
  const retry = readJson(path.join(runDir, 'attempts', 'crash', 'codex', '001', 'retry-01', 'command.json'));
  assert.deepEqual(instructionEntries(retry.argv), [['-c', EXPECTED_ENTRY]]);
  assert.deepEqual(retry.sessionInstruction, original.sessionInstruction);
});

test('the CLI dry run shows the session instruction and its argument for a source tree that carries it', () => {
  const documented = sourceWithInstruction('cli');
  const runDir = path.join(scratch, 'runs', 'session-instruction-cli');
  const dry = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'codex',
    '--source-dir',
    documented,
    '--run-dir',
    runDir,
    '--case',
    'purpose-unsettled',
    '--replicates',
    '1',
    '--dry-run',
  ]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fs.existsSync(runDir), false);
  const described = JSON.parse(dry.stdout.slice(0, dry.stdout.lastIndexOf('}') + 1));
  assert.equal(described.sessionInstruction.applied, true);
  assert.equal(described.sessionInstruction.effectiveSha256, sha256(Buffer.from(SESSION_INSTRUCTION)));
  assert.deepEqual(described.sessionInstruction.argv, ['-c', EXPECTED_ENTRY]);
  assert.deepEqual(instructionEntries(described.attempts[0].argv), [['-c', EXPECTED_ENTRY]]);
  const claude = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'claude',
    '--source-dir',
    documented,
    '--run-dir',
    runDir,
    '--case',
    'purpose-unsettled',
    '--replicates',
    '1',
    '--dry-run',
  ]);
  assert.equal(claude.status, 0, claude.stderr);
  const claudeDescribed = JSON.parse(claude.stdout.slice(0, claude.stdout.lastIndexOf('}') + 1));
  assert.equal(claudeDescribed.sessionInstruction.applied, false);
  assert.deepEqual(instructionEntries(claudeDescribed.attempts[0].argv), []);
  const empty = sourceWithInstruction('cli-empty', '');
  const refused = cli([
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'codex',
    '--source-dir',
    empty,
    '--run-dir',
    runDir,
    '--dry-run',
  ]);
  assert.equal(refused.status, 1);
  assert.match(
    refused.stderr,
    /skill-suite: the Codex session instruction at .*codex-session-instructions\.txt is present but empty/,
  );
});

// Verbosity travels with the run: requested once per run directory, mapped
// to each engine's own argument, recorded in run.json and every command.json
// and attempt.json with the engine's attestation when it gives one, carried
// by retries, shown by the dry run, printed by the report, and refused when
// a request differs from what a run directory recorded. Omitted is the
// engine default, recorded as such.

const VERBOSITY_CASES = [
  {
    id: 'ask',
    directive: { readSkills: ['write-for-humans', 'clarify-artifact'], reply: 'Which reader?' },
    deterministic: { exit: 0, skillReads: { 'clarify-artifact': 'required' }, premise: [], writes: { allowed: [] } },
  },
  {
    id: 'unattested',
    directive: { readSkills: ['clarify-artifact'], initOutputStyle: false, reply: 'Which reader?' },
    deterministic: { exit: 0, skillReads: { 'clarify-artifact': 'required' }, premise: [], writes: { allowed: [] } },
  },
  {
    id: 'fell-back',
    directive: { readSkills: ['clarify-artifact'], outputStyle: 'default', reply: 'Which reader?' },
    deterministic: { exit: 0, skillReads: { 'clarify-artifact': 'required' }, premise: [], writes: { allowed: [] } },
  },
  {
    id: 'crash',
    directive: { crash: true, exit: 3, stderr: 'connection reset' },
    deterministic: { exit: 0, skillReads: {}, premise: [], writes: {} },
  },
];
const verbositySuites = path.join(scratch, 'suites-verbosity');
makeSuite(verbositySuites, 'verbosity', VERBOSITY_CASES);
const verbosityPlan = (overrides = {}) => plan({ suiteName: 'verbosity', suitesRoot: verbositySuites, ...overrides });
const settingsEntries = (argv) =>
  argv.map((arg, index) => (arg === '--settings' ? [arg, argv[index + 1]] : null)).filter(Boolean);
const verbosityEntries = (argv) =>
  argv.map((arg, index) => (arg.startsWith('model_verbosity=') ? [argv[index - 1], arg] : null)).filter(Boolean);

test('a requested verbosity reaches each engine as its own argument and is recorded in run.json, command.json and attempt.json with the attestation the engine gives', () => {
  const runDir = path.join(scratch, 'runs', 'verbosity-claude');
  const planned = verbosityPlan({ runDir, cases: ['ask', 'unattested', 'fell-back'], verbosity: 'Concise' });
  assert.equal(fs.existsSync(runDir), false, 'planning still creates nothing');
  assert.deepEqual(planned.settings, {
    engine: 'claude',
    model: 'claude-opus-5-5',
    effort: 'high',
    verbosity: 'Concise',
  });
  assert.deepEqual(planned.verbosity.argv, ['--settings', '{"outputStyle":"Concise"}']);
  const described = describePlan(planned);
  assert.deepEqual(described.verbosity, planned.verbosity, 'the dry run shows the record');
  for (const attempt of described.attempts) {
    assert.deepEqual(
      attempt.verbosity,
      { requested: 'Concise', argv: ['--settings', '{"outputStyle":"Concise"}'] },
      'and the verbosity per attempt',
    );
    assert.deepEqual(settingsEntries(attempt.argv), [['--settings', '{"outputStyle":"Concise"}']]);
    assert.equal(
      attempt.argv[attempt.argv.indexOf('--setting-sources') + 2],
      '--settings',
      'beside the setting sources',
    );
  }

  const records = executeRun(planned, { out: quiet });
  assert.deepEqual(
    records.map((record) => [record.case, record.status, record.verbosity]),
    [
      ['ask', 'behavioral', 'Concise'],
      ['unattested', 'behavioral', 'Concise'],
      ['fell-back', 'behavioral', 'Concise'],
    ],
  );
  const run = readJson(path.join(runDir, 'run.json'));
  assert.deepEqual(run.verbosity, {
    requested: 'Concise',
    applied: true,
    argv: ['--settings', '{"outputStyle":"Concise"}'],
    mechanism: planned.verbosity.mechanism,
    source: planned.verbosity.source,
    engine: 'claude',
  });
  const command = readJson(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'command.json'));
  assert.deepEqual(command.requested, {
    model: 'claude-opus-5-5',
    effort: 'high',
    verbosity: 'Concise',
    timeoutSeconds: 60,
  });
  assert.deepEqual(command.verbosity, {
    requested: 'Concise',
    applied: true,
    argv: ['--settings', '{"outputStyle":"Concise"}'],
    mechanism: planned.verbosity.mechanism,
    source: planned.verbosity.source,
  });
  assert.deepEqual(
    settingsEntries(command.argv),
    [['--settings', '{"outputStyle":"Concise"}']],
    'the exact argv entries are retained',
  );
  assert.deepEqual(
    command.argv.slice(command.argv.indexOf('--setting-sources'), command.argv.indexOf('--setting-sources') + 4),
    ['--setting-sources', 'project,local', '--settings', '{"outputStyle":"Concise"}'],
  );
  // The fake Claude reports the style it was asked for in its init event, as the real one documents it does; the record says what attested it.
  const ask = readJson(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'attempt.json'));
  assert.equal(ask.verbosity, 'Concise');
  assert.deepEqual([ask.effective.verbosity, ask.effective.verbosityAttestedBy], ['Concise', 'init event']);
  assert.equal(
    readJson(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'inspection.json')).effective.verbosity,
    'Concise',
  );
  // An init event without the field leaves it unattested; the request is still recorded, and nothing fails on that account.
  const unattested = readJson(path.join(runDir, 'attempts', 'unattested', 'claude', '001', 'attempt.json'));
  assert.deepEqual(
    [unattested.verbosity, unattested.effective.verbosity, unattested.effective.verbosityAttestedBy, unattested.status],
    ['Concise', null, null, 'behavioral'],
  );
  // An engine that resolved another style than the one asked for is recorded as it reported, for the reviewer to see.
  const fellBack = readJson(path.join(runDir, 'attempts', 'fell-back', 'claude', '001', 'attempt.json'));
  assert.deepEqual(
    [fellBack.verbosity, fellBack.effective.verbosity, fellBack.effective.verbosityAttestedBy, fellBack.status],
    ['Concise', 'default', 'init event', 'behavioral'],
  );

  // Codex, in its own run directory: the override beside the effort override, nothing attested.
  const codexDir = path.join(scratch, 'runs', 'verbosity-codex');
  const codexPlan = verbosityPlan({
    runDir: codexDir,
    cases: ['ask'],
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    verbosity: 'low',
  });
  assert.deepEqual(describePlan(codexPlan).attempts[0].verbosity, {
    requested: 'low',
    argv: ['-c', 'model_verbosity="low"'],
  });
  const [codex] = executeRun(codexPlan, { out: quiet });
  assert.equal(codex.status, 'behavioral', 'the fake engine accepts the extra override');
  assert.equal(codex.verbosity, 'low');
  assert.deepEqual(
    [codex.effective.verbosity, codex.effective.verbosityAttestedBy],
    [null, null],
    'Codex attests nothing; the launch record is the evidence',
  );
  const codexCommand = readJson(path.join(codexDir, 'attempts', 'ask', 'codex', '001', 'command.json'));
  assert.deepEqual(codexCommand.requested, {
    model: 'gpt-6.1-sol',
    effort: 'high',
    verbosity: 'low',
    timeoutSeconds: 60,
  });
  assert.deepEqual(verbosityEntries(codexCommand.argv), [['-c', 'model_verbosity="low"']]);
  assert.equal(
    codexCommand.argv.indexOf('model_verbosity="low"'),
    codexCommand.argv.indexOf('model_reasoning_effort="high"') + 2,
    'beside the effort override',
  );
  assert.deepEqual(codexCommand.verbosity.argv, ['-c', 'model_verbosity="low"']);
  assert.deepEqual(readJson(path.join(codexDir, 'run.json')).verbosity, { ...codexCommand.verbosity, engine: 'codex' });

  // The report carries the run's verbosity in its identity and per cell.
  const report = buildReport({ runDir, standingEngines: ['claude'], replicates: 1 });
  assert.equal(report.verbosity, 'Concise');
  assert.equal(report.cases[0].engines.claude.cells[0].verbosity, 'Concise');
  const markdown = renderReport(report);
  assert.match(markdown, /suite hash as run: [0-9a-f]+; verbosity: Concise\./);
  assert.match(markdown, /- ask\/claude\/001: \*\*pass\*\*; model claude-opus-5-5 high; verbosity Concise; attempts/);
});

test("omitted verbosity is the engine default: today's argv, recorded as engine-default, with whatever the engine reports", () => {
  const runDir = path.join(scratch, 'runs', 'verbosity-default');
  const planned = verbosityPlan({ runDir, cases: ['ask'] });
  assert.equal(planned.settings.verbosity, null);
  assert.deepEqual(planned.verbosity, {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: planned.verbosity.mechanism,
    source: planned.verbosity.source,
  });
  assert.deepEqual(describePlan(planned).attempts[0].verbosity, { requested: 'engine-default', argv: [] });
  const [record] = executeRun(planned, { out: quiet });
  assert.equal(record.verbosity, 'engine-default');
  const command = readJson(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'command.json'));
  assert.equal(command.requested.verbosity, 'engine-default');
  assert.deepEqual(settingsEntries(command.argv), []);
  assert.equal(command.argv.includes('--settings'), false);
  assert.deepEqual(
    [command.verbosity.requested, command.verbosity.applied, command.verbosity.argv],
    ['engine-default', false, []],
  );
  assert.deepEqual(
    [record.effective.verbosity, record.effective.verbosityAttestedBy],
    ['default', 'init event'],
    'the fake engine reports the default style when none was set, as the init event field is documented to',
  );
  const run = readJson(path.join(runDir, 'run.json'));
  assert.deepEqual(
    [run.verbosity.requested, run.verbosity.applied, run.verbosity.argv, run.verbosity.engine],
    ['engine-default', false, [], 'claude'],
  );
  const [codex] = executeRun(
    verbosityPlan({ runDir, cases: ['ask'], engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' }),
    { out: quiet },
  );
  assert.equal(codex.verbosity, 'engine-default');
  const codexCommand = readJson(path.join(runDir, 'attempts', 'ask', 'codex', '001', 'command.json'));
  assert.deepEqual(verbosityEntries(codexCommand.argv), []);
  assert.deepEqual(codexCommand.argv.slice(2, 7), ['exec', '-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="high"']);
  assert.equal(codexCommand.argv[7], '--ignore-user-config', 'nothing follows the effort override');
  assert.equal(
    buildReport({ runDir, standingEngines: ['claude', 'codex'], replicates: 1 }).verbosity,
    'engine-default',
  );
});

test('a run directory holds one verbosity: a request that differs from the recorded one is refused before anything is written, and a run without the record is at the engine default', () => {
  const concise = path.join(scratch, 'runs', 'verbosity-claude');
  const before = fs.readdirSync(path.join(concise, 'attempts')).sort();
  assert.throws(
    () => verbosityPlan({ runDir: concise, cases: ['ask'], engine: 'codex', model: 'gpt-6.1-sol', effort: 'high' }),
    /run .*verbosity-claude was created at verbosity Concise; a different verbosity \(engine-default\) needs a new run directory/,
  );
  assert.throws(
    () =>
      verbosityPlan({
        runDir: concise,
        cases: ['ask'],
        engine: 'codex',
        model: 'gpt-6.1-sol',
        effort: 'high',
        verbosity: 'low',
      }),
    /created at verbosity Concise; a different verbosity \(low\)/,
  );
  assert.throws(
    () => verbosityPlan({ runDir: concise, cases: ['ask'], verbosity: 'Explanatory' }),
    /created at verbosity Concise; a different verbosity \(Explanatory\)/,
  );
  assert.throws(
    () => verbosityPlan({ runDir: concise, cases: ['ask'], verbosity: 'concise' }),
    /created at verbosity Concise; a different verbosity \(concise\)/,
    'case is significant, as the engine documents',
  );
  // The same verbosity may add replicates or cases.
  assert.deepEqual(
    verbosityPlan({ runDir: concise, cases: ['ask'], replicates: 2, verbosity: 'Concise' }).cells.map(
      (cell) => cell.replicate,
    ),
    [2],
  );
  assert.deepEqual(fs.readdirSync(path.join(concise, 'attempts')).sort(), before, 'nothing written');

  const engineDefault = path.join(scratch, 'runs', 'verbosity-default');
  assert.throws(
    () => verbosityPlan({ runDir: engineDefault, cases: ['ask'], verbosity: 'Concise' }),
    /created at verbosity engine-default; a different verbosity \(Concise\) needs a new run directory/,
  );
  assert.throws(
    () =>
      verbosityPlan({
        runDir: engineDefault,
        cases: ['ask'],
        engine: 'codex',
        model: 'gpt-6.1-sol',
        effort: 'high',
        verbosity: 'high',
      }),
    /created at verbosity engine-default; a different verbosity \(high\)/,
  );
  assert.deepEqual(
    verbosityPlan({ runDir: engineDefault, cases: ['ask'], replicates: 2 }).cells.map((cell) => cell.replicate),
    [2],
  );

  // A run created before the dimension existed has no record and ran at the engine default: it takes more engine-default cells and refuses a verbosity.
  const older = path.join(scratch, 'runs', 'verbosity-older');
  executeRun(verbosityPlan({ runDir: older, cases: ['ask'] }), { out: quiet });
  const runFile = path.join(older, 'run.json');
  const run = readJson(runFile);
  delete run.verbosity;
  writeJson(runFile, run);
  assert.deepEqual(
    verbosityPlan({ runDir: older, cases: ['ask'], replicates: 2 }).cells.map((cell) => cell.replicate),
    [2],
  );
  assert.throws(
    () => verbosityPlan({ runDir: older, cases: ['ask'], replicates: 2, verbosity: 'Concise' }),
    /created at verbosity engine-default; a different verbosity \(Concise\)/,
  );
  assert.equal(buildReport({ runDir: older, standingEngines: ['claude'], replicates: 1 }).verbosity, 'engine-default');
  // An attempt record without the key is reported at the engine default too.
  const attemptFile = path.join(older, 'attempts', 'ask', 'claude', '001', 'attempt.json');
  const attempt = readJson(attemptFile);
  delete attempt.verbosity;
  writeJson(attemptFile, attempt);
  assert.equal(
    buildReport({ runDir: older, standingEngines: ['claude'], replicates: 1 }).cases[0].engines.claude.cells[0]
      .verbosity,
    'engine-default',
  );
});

test("a transport retry carries the original attempt's verbosity", () => {
  const runDir = path.join(scratch, 'runs', 'verbosity-retry');
  const [crashed] = executeRun(verbosityPlan({ runDir, cases: ['crash'], verbosity: 'Explanatory' }), { out: quiet });
  assert.equal(crashed.status, 'transport-failure');
  assert.equal(crashed.verbosity, 'Explanatory');
  const lines = [];
  process.env.FAKE_ENGINE_OVERRIDE = JSON.stringify({
    crash: false,
    exit: 0,
    readSkills: ['clarify-artifact'],
    reply: 'Recovered.',
  });
  let retried;
  try {
    retried = retryCell({
      runDir,
      cell: 'crash/claude/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: { info: (line) => lines.push(line) },
      sleep() {},
    });
  } finally {
    delete process.env.FAKE_ENGINE_OVERRIDE;
  }
  assert.equal(retried.status, 'behavioral');
  assert.equal(retried.verbosity, 'Explanatory');
  assert.deepEqual([retried.effective.verbosity, retried.effective.verbosityAttestedBy], ['Explanatory', 'init event']);
  const command = readJson(path.join(runDir, 'attempts', 'crash', 'claude', '001', 'retry-01', 'command.json'));
  assert.deepEqual(command.requested, {
    model: 'claude-opus-5-5',
    effort: 'high',
    verbosity: 'Explanatory',
    timeoutSeconds: 60,
  });
  assert.deepEqual(settingsEntries(command.argv), [['--settings', '{"outputStyle":"Explanatory"}']]);
  assert.match(lines[0], /retry crash\/claude\/001 after 0s cooldown \(claude-opus-5-5 high, verbosity Explanatory\)/);
});

test('the CLI takes --verbosity, shows it per attempt in the dry run, refuses an undocumented Codex level naming the set, and omits it by default', () => {
  const runDir = path.join(scratch, 'runs', 'cli-verbosity');
  const dry = (args) =>
    cli([
      'run',
      '--suite',
      'clarify-artifact',
      '--source-dir',
      source,
      '--run-dir',
      runDir,
      '--case',
      'settled-return',
      '--dry-run',
      ...args,
    ]);
  const parse = (result) => JSON.parse(result.stdout.slice(0, result.stdout.lastIndexOf('}') + 1));

  const codex = dry(['--engine', 'codex', '--verbosity', 'low']);
  assert.equal(codex.status, 0, codex.stderr);
  const codexDescribed = parse(codex);
  assert.deepEqual(
    [codexDescribed.verbosity.requested, codexDescribed.verbosity.argv],
    ['low', ['-c', 'model_verbosity="low"']],
  );
  assert.deepEqual(
    codexDescribed.attempts.map((attempt) => attempt.verbosity),
    Array(3).fill({ requested: 'low', argv: ['-c', 'model_verbosity="low"'] }),
  );
  assert.deepEqual(verbosityEntries(codexDescribed.attempts[0].argv), [['-c', 'model_verbosity="low"']]);
  assert.equal(fs.existsSync(runDir), false);

  const claude = dry(['--engine', 'claude', '--verbosity', 'Concise']);
  assert.equal(claude.status, 0, claude.stderr);
  const claudeDescribed = parse(claude);
  assert.deepEqual(claudeDescribed.attempts[0].verbosity, {
    requested: 'Concise',
    argv: ['--settings', '{"outputStyle":"Concise"}'],
  });
  assert.deepEqual(settingsEntries(claudeDescribed.attempts[0].argv), [['--settings', '{"outputStyle":"Concise"}']]);
  assert.equal(claudeDescribed.attempts[0].argv.includes('--setting-sources'), true);

  const omitted = dry(['--engine', 'claude']);
  assert.equal(omitted.status, 0, omitted.stderr);
  const omittedDescribed = parse(omitted);
  assert.deepEqual(omittedDescribed.verbosity.requested, 'engine-default');
  assert.deepEqual(omittedDescribed.attempts[0].verbosity, { requested: 'engine-default', argv: [] });
  assert.equal(omittedDescribed.attempts[0].argv.includes('--settings'), false);

  const refused = dry(['--engine', 'codex', '--verbosity', 'verbose']);
  assert.equal(refused.status, 1);
  assert.match(
    refused.stderr,
    /verbosity 'verbose' is not supported for codex; supported: low, medium, high \(Codex configuration key model_verbosity\)/,
  );
  const empty = dry(['--engine', 'claude', '--verbosity', '']);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /verbosity '' is not a usable value for claude/);
  assert.equal(fs.existsSync(runDir), false);

  // `report` prints the run's verbosity in its identity line.
  const reported = cli([
    'report',
    '--run-dir',
    path.join(scratch, 'runs', 'verbosity-claude'),
    '--engines',
    'claude',
    '--replicates',
    '1',
  ]);
  assert.equal(reported.status, 0, reported.stderr);
  assert.match(reported.stdout, /^not certified: verbosity at source [0-9a-f]+, verbosity Concise$/m);
});

test('Antigravity runs end to end through the harness: dry run, execution, final reply, model check, retry and report', () => {
  const runDir = path.join(scratch, 'runs', 'antigravity-e2e');
  const planned = plan({
    engine: 'antigravity',
    model: 'gemini-3.8-flash',
    effort: 'low',
    runDir,
    cases: ['draft', 'ask', 'crash'],
  });
  const described = describePlan(planned);
  assert.equal(described.engine, 'antigravity');
  assert.equal(described.sessionInstruction.applied, false);
  assert.equal(described.attempts[0].promptOnStdin, null);
  assert.ok(described.attempts[0].argv.some((arg) => arg.startsWith('--print=')));

  const records = executeRun(planned, { out: quiet });
  assert.deepEqual(
    records.map((record) => [record.case, record.status, record.verdict]),
    [
      ['draft', 'behavioral', 'pass'],
      ['ask', 'behavioral', 'pass'],
      ['crash', 'transport-failure', null],
    ],
  );
  const draftDir = path.join(runDir, 'attempts', 'draft', 'antigravity', '001');
  assert.equal(readJson(path.join(draftDir, 'command.json')).promptOnStdin, false);
  assert.equal(fs.readFileSync(path.join(draftDir, 'final.txt'), 'utf8'), 'Written docs/out.md.');
  assert.equal(records[0].effective.model, 'gemini-3.8-flash');
  assert.equal(records[0].effective.modelAttestedBy, 'init event');
  assert.equal(records[0].effective.effort, null);

  // Retry succeeds on an antigravity cell and preserves the original transport failure.
  process.env.FAKE_ENGINE_OVERRIDE = JSON.stringify({
    crash: false,
    exit: 0,
    readSkills: ['clarify-artifact'],
    reply: 'Recovered.',
  });
  let retried;
  try {
    retried = retryCell({
      runDir,
      cell: 'crash/antigravity/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep() {},
    });
  } finally {
    delete process.env.FAKE_ENGINE_OVERRIDE;
  }
  assert.equal(retried.status, 'behavioral');
  assert.equal(retried.verdict, 'pass');
  assert.equal(retried.id, 'retry-01');

  const report = buildReport({ runDir, standingEngines: ['antigravity'], replicates: 1 });
  assert.equal(report.cases.find((c) => c.id === 'draft').engines.antigravity.status, 'ungraded');
  assert.equal(report.cases.find((c) => c.id === 'crash').engines.antigravity.status, 'certified');
  assert.equal(report.cases.find((c) => c.id === 'crash').engines.antigravity.passed, 1);
  assert.match(renderReport(report), /antigravity/);
});

test('Antigravity malformed denied_actions terminal result retains the trace, records a transport failure, and remains retry-eligible', () => {
  const suites = path.join(scratch, 'suites-malformed-denials');
  makeSuite(suites, 'malformed-denials', [
    {
      id: 'bad-result',
      effect: 'antigravity emits malformed denied_actions on a terminal result',
      directive: {
        readSkills: ['clarify-artifact'],
        reply: 'Done.',
        deniedActions: [{ display_name: 'Bash' }, { display_name: 42 }],
      },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
    },
  ]);

  const runDir = path.join(scratch, 'runs', 'antigravity-malformed-denials');
  const [failed] = executeRun(
    plan({
      suitesRoot: suites,
      suiteName: 'malformed-denials',
      engine: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'medium',
      runDir,
      cases: ['bad-result'],
    }),
    { out: quiet },
  );

  assert.equal(failed.status, 'transport-failure');
  assert.equal(failed.verdict, null);
  assert.match(failed.reason, /denied_actions\[1\]\.display_name must be a string/);

  const cell = path.join(runDir, 'attempts', 'bad-result', 'antigravity', '001');
  for (const file of RETAINED_FILES) assert.ok(fs.existsSync(path.join(cell, file)), `${file} retained`);
  assert.match(fs.readFileSync(path.join(cell, 'trace.jsonl'), 'utf8'), /"display_name":42/);
  const inspection = readJson(path.join(cell, 'inspection.json'));
  assert.equal(inspection.permissionDenials, 0, 'zero denials leaked from the malformed result');
  assert.match(inspection.engineErrors[0], /denied_actions\[1\]\.display_name must be a string/);
  assert.deepEqual(readJson(path.join(cell, 'attempt.json')), failed);
  assert.equal(retryEligibility(cell, 2).eligible, true);

  process.env.FAKE_ENGINE_OVERRIDE = JSON.stringify({
    readSkills: ['clarify-artifact'],
    reply: 'Recovered.',
    deniedActions: null,
  });
  let retried;
  try {
    retried = retryCell({
      runDir,
      cell: 'bad-result/antigravity/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep() {},
    });
  } finally {
    delete process.env.FAKE_ENGINE_OVERRIDE;
  }
  assert.equal(retried.status, 'behavioral');
  assert.equal(retried.verdict, 'pass');
  assert.equal(retried.id, 'retry-01');
  assert.deepEqual(readJson(path.join(cell, 'attempt.json')), failed, 'original attempt record stays untouched');
});

test('Antigravity malformed status terminal result retains the trace, records a transport failure, and remains retry-eligible', () => {
  const suites = path.join(scratch, 'suites-malformed-status');
  makeSuite(suites, 'malformed-status', [
    {
      id: 'bad-status',
      effect: 'antigravity emits a non-string status with null toString on a terminal result',
      directive: {
        readSkills: ['clarify-artifact'],
        reply: 'Done.',
        resultStatus: { toString: null },
        deniedActions: [{ display_name: 'Bash' }],
      },
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
    },
  ]);

  const runDir = path.join(scratch, 'runs', 'antigravity-malformed-status');
  const [failed] = executeRun(
    plan({
      suitesRoot: suites,
      suiteName: 'malformed-status',
      engine: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'medium',
      runDir,
      cases: ['bad-status'],
    }),
    { out: quiet },
  );

  assert.equal(failed.status, 'transport-failure');
  assert.equal(failed.verdict, null);
  assert.match(failed.reason, /status must be a string/);

  const cell = path.join(runDir, 'attempts', 'bad-status', 'antigravity', '001');
  for (const file of RETAINED_FILES) assert.ok(fs.existsSync(path.join(cell, file)), `${file} retained`);
  assert.match(fs.readFileSync(path.join(cell, 'trace.jsonl'), 'utf8'), /"toString":null/);
  const inspection = readJson(path.join(cell, 'inspection.json'));
  assert.equal(inspection.permissionDenials, 0, 'zero denials leaked before status validation');
  assert.match(inspection.engineErrors[0], /status must be a string/);
  assert.deepEqual(readJson(path.join(cell, 'attempt.json')), failed);
  assert.equal(retryEligibility(cell, 2).eligible, true);

  process.env.FAKE_ENGINE_OVERRIDE = JSON.stringify({
    readSkills: ['clarify-artifact'],
    reply: 'Recovered.',
    resultStatus: 'SUCCESS',
    deniedActions: null,
  });
  let retried;
  try {
    retried = retryCell({
      runDir,
      cell: 'bad-status/antigravity/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep() {},
    });
  } finally {
    delete process.env.FAKE_ENGINE_OVERRIDE;
  }
  assert.equal(retried.status, 'behavioral');
  assert.equal(retried.verdict, 'pass');
  assert.equal(retried.id, 'retry-01');
  assert.deepEqual(readJson(path.join(cell, 'attempt.json')), failed, 'original attempt record stays untouched');
});

test('Antigravity CLI dry run requires model, allows omitted or none effort, and rejects aliases and verbosity', () => {
  const runDir = path.join(scratch, 'runs', 'cli-agy-dry');
  const base = [
    'run',
    '--suite',
    'clarify-artifact',
    '--engine',
    'antigravity',
    '--source-dir',
    source,
    '--run-dir',
    runDir,
    '--dry-run',
  ];

  const missingBoth = cli(base);
  assert.equal(missingBoth.status, 2);
  assert.match(missingBoth.stderr, /--model is required for antigravity/);

  const missingModel = cli([...base, '--effort', 'medium']);
  assert.equal(missingModel.status, 2);
  assert.match(missingModel.stderr, /--model is required for antigravity/);

  const omittedEffort = cli([...base, '--model', 'gemini-pro-orchestrator', '--case', 'settled-return']);
  assert.equal(omittedEffort.status, 0, omittedEffort.stderr);
  const describedOmitted = JSON.parse(omittedEffort.stdout.slice(0, omittedEffort.stdout.lastIndexOf('}') + 1));
  assert.equal(describedOmitted.engine, 'antigravity');
  assert.equal(describedOmitted.model, 'gemini-pro-orchestrator');
  assert.equal(describedOmitted.effort, null);
  assert.equal(describedOmitted.attempts[0].argv.includes('--effort'), false);

  const noneEffort = cli([...base, '--model', 'gemini-4-neon', '--effort', 'none', '--case', 'settled-return']);
  assert.equal(noneEffort.status, 0, noneEffort.stderr);
  const describedNone = JSON.parse(noneEffort.stdout.slice(0, noneEffort.stdout.lastIndexOf('}') + 1));
  assert.equal(describedNone.effort, 'none');
  const effortIndex = describedNone.attempts[0].argv.indexOf('--effort');
  assert.deepEqual(describedNone.attempts[0].argv.slice(effortIndex, effortIndex + 2), ['--effort', 'none']);

  // Existing diagnostics for invalid supplied values remain preserved.
  const aliasModel = cli([...base, '--model', 'neon', '--effort', 'medium']);
  assert.equal(aliasModel.status, 1);
  assert.match(aliasModel.stderr, /model 'neon' is not a full model identifier for antigravity/);

  const badVerbosity = cli([...base, '--model', 'gemini-4-neon', '--effort', 'medium', '--verbosity', 'low']);
  assert.equal(badVerbosity.status, 1);
  assert.match(badVerbosity.stderr, /verbosity 'low' is not supported for antigravity/);

  // Working opt-in dry run with explicit full model identifier and supported effort.
  const ok = cli([...base, '--model', 'gemini-4-neon', '--effort', 'medium', '--case', 'settled-return']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.existsSync(runDir), false, 'dry run writes nothing');
  const described = JSON.parse(ok.stdout.slice(0, ok.stdout.lastIndexOf('}') + 1));
  assert.equal(described.engine, 'antigravity');
  assert.equal(described.model, 'gemini-4-neon');
  assert.equal(described.effort, 'medium');
  assert.equal(described.verbosity.requested, 'engine-default');
  assert.match(ok.stdout, /dry run: 3 attempts planned, nothing launched, nothing written/);
});

test('Antigravity null-effort end-to-end run, retry, reinspect and report keep effort null in JSON and render engine-default in text', () => {
  const runDir = path.join(scratch, 'runs', 'antigravity-null-effort');
  const planned = plan({
    engine: 'antigravity',
    model: 'gemini-pro-orchestrator',
    effort: null,
    runDir,
    cases: ['draft', 'crash'],
  });
  const described = describePlan(planned);
  assert.equal(described.model, 'gemini-pro-orchestrator');
  assert.equal(described.effort, null);
  assert.equal(described.attempts[0].argv.includes('--effort'), false);

  const runLines = [];
  const captureOut = { info: (line) => runLines.push(line), error() {} };
  const records = executeRun(planned, { out: captureOut });
  assert.equal(records.length, 2);
  assert.ok(
    runLines.some((line) => line.includes('gemini-pro-orchestrator engine-default, verbosity engine-default')),
    runLines.join('\n'),
  );
  assert.ok(!runLines.some((line) => line.includes('gemini-pro-orchestrator null')), runLines.join('\n'));

  const draftDir = path.join(runDir, 'attempts', 'draft', 'antigravity', '001');
  const draftCommand = readJson(path.join(draftDir, 'command.json'));
  assert.equal(draftCommand.requested.effort, null);
  assert.equal(draftCommand.argv.includes('--effort'), false);
  const draftAttempt = readJson(path.join(draftDir, 'attempt.json'));
  assert.equal(draftAttempt.effort, null);
  assert.equal(draftAttempt.effective.model, 'gemini-pro-orchestrator');

  const retryLines = [];
  process.env.FAKE_ENGINE_OVERRIDE = JSON.stringify({ crash: false, exit: 0, reply: 'Recovered.' });
  let retried;
  try {
    retried = retryCell({
      runDir,
      cell: 'crash/antigravity/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: { info: (line) => retryLines.push(line), error() {} },
      sleep() {},
    });
  } finally {
    delete process.env.FAKE_ENGINE_OVERRIDE;
  }
  assert.equal(retried.status, 'behavioral');
  assert.equal(retried.effort, null);
  assert.ok(
    retryLines.some((line) => line.includes('gemini-pro-orchestrator engine-default, verbosity engine-default')),
    retryLines.join('\n'),
  );
  const retryCommand = readJson(
    path.join(runDir, 'attempts', 'crash', 'antigravity', '001', 'retry-01', 'command.json'),
  );
  assert.equal(retryCommand.requested.effort, null);
  assert.equal(retryCommand.argv.includes('--effort'), false);

  const reinspected = reinspectRun({ runDir, out: quiet });
  assert.ok(reinspected.outcomes.every((outcome) => outcome.ok));
  assert.equal(readJson(path.join(draftDir, 'attempt.json')).effort, null);

  const report = buildReport({ runDir, standingEngines: ['antigravity'], replicates: 1 });
  const draftCell = report.cases.find((c) => c.id === 'draft').engines.antigravity.cells[0];
  assert.equal(draftCell.effort, null);
  const markdown = renderReport(report);
  assert.match(markdown, /model gemini-pro-orchestrator engine-default; verbosity engine-default/);
  assert.doesNotMatch(markdown, /model gemini-pro-orchestrator null/);
});

test('retryCell refuses a damaged Antigravity attempt.json lacking an effort key', () => {
  const runDir = path.join(scratch, 'runs', 'antigravity-missing-effort-retry');
  executeRun(
    plan({
      engine: 'antigravity',
      model: 'gemini-pro-orchestrator',
      effort: null,
      runDir,
      cases: ['crash'],
    }),
    { out: quiet },
  );

  const cellDir = path.join(runDir, 'attempts', 'crash', 'antigravity', '001');
  const attemptPath = path.join(cellDir, 'attempt.json');
  const damaged = readJson(attemptPath);
  delete damaged.effort;
  writeJson(attemptPath, damaged);

  let slept = false;
  let spawned = false;
  assert.throws(
    () =>
      retryCell({
        runDir,
        cell: 'crash/antigravity/001',
        cooldownSeconds: 1,
        maxPerCell: 2,
        executables: fakeExecutables,
        out: quiet,
        sleep() {
          slept = true;
        },
        spawn() {
          spawned = true;
          throw new Error('spawn should not be called');
        },
      }),
    /attempt.*effort/i,
  );
  assert.equal(slept, false, 'refusal precedes cooldown sleep');
  assert.equal(spawned, false, 'refusal precedes spawning the engine');
  assert.equal(fs.existsSync(path.join(cellDir, 'retry-01')), false, 'no retry directory is created');
});

test('renderReport renders null effort rather than engine-default for missing cells', () => {
  const runDir = path.join(scratch, 'runs', 'missing-cell-report');
  executeRun(
    plan({
      engine: 'antigravity',
      model: 'gemini-pro-orchestrator',
      effort: null,
      runDir,
      cases: ['draft'],
    }),
    { out: quiet },
  );
  fs.mkdirSync(path.join(runDir, 'attempts', 'draft', 'antigravity', '002'), { recursive: true });
  const report = buildReport({ runDir, standingEngines: ['antigravity'], replicates: 2 });
  const cells = report.cases.find((c) => c.id === 'draft').engines.antigravity.cells;
  assert.equal(cells[0].attempts.length, 1);
  assert.equal(cells[1].status, 'missing');
  assert.equal(cells[1].effort, null);
  const markdown = renderReport(report);
  assert.match(
    markdown,
    /- draft\/antigravity\/001: \*\*ungraded\*\*; model gemini-pro-orchestrator engine-default; verbosity engine-default;/,
  );
  assert.match(markdown, /- draft\/antigravity\/002: \*\*missing\*\*; model null null; verbosity null;/);
});

test('planRun hands the engine the normalized settings, so an omitted effort reaches it as null', () => {
  const received = [];
  const command = antigravity.command;
  antigravity.command = (settings) => {
    received.push({ model: settings.model, effort: settings.effort });
    return command.call(antigravity, settings);
  };
  let result;
  try {
    result = plan({
      engine: 'antigravity',
      model: 'gemini-pro-orchestrator',
      effort: undefined,
      runDir: path.join(scratch, 'runs', 'omitted-effort-plan'),
      cases: ['draft'],
    });
  } finally {
    antigravity.command = command;
  }
  assert.equal(result.settings.effort, null);
  assert.ok(!result.cells[0].plan.argv.includes('--effort'));
  assert.deepEqual(received, [{ model: 'gemini-pro-orchestrator', effort: null }]);
});

// The Copilot adapter declares a child environment (an attempt-owned
// COPILOT_HOME, plugin-dir-only loading, no auto-update) that the attempt
// boundary applies on every attempt, retries included, after writing the
// hook-disabling settings.json into that home. command.json records the
// isolation in effect with credential variable names, never values; other
// engines keep recording homeRedirected false and no isolation record.
test('the attempt boundary applies the Copilot child environment on first attempts and retries and records truthful nonsecret isolation', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-isolation');
  const sentinel = 'SENTINEL_COPILOT_SECRET_24680';
  const spawned = [];
  const fakeSpawn = (command, args, options) => {
    const home = options.env.COPILOT_HOME;
    const settingsFile = home ? path.join(home, 'settings.json') : null;
    spawned.push({
      command,
      args,
      env: options.env,
      settings: settingsFile && fs.existsSync(settingsFile) ? readJson(settingsFile) : null,
    });
    return { status: 3, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.from('connection reset\n') };
  };
  const saved = Object.fromEntries(
    ['GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN'].map((name) => [name, process.env[name]]),
  );
  process.env.GH_TOKEN = sentinel;
  delete process.env.GITHUB_TOKEN;
  delete process.env.COPILOT_GITHUB_TOKEN;
  try {
    const copilotPlan = plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: null, runDir, cases: ['crash'] });
    assert.equal(fs.existsSync(runDir), false, 'planning writes nothing, so no Copilot home exists yet');
    const [first] = executeRun(copilotPlan, { out: quiet, spawn: fakeSpawn });
    assert.equal(first.status, 'transport-failure');
    retryCell({
      runDir,
      cell: 'crash/copilot/001',
      cooldownSeconds: 0,
      maxPerCell: 2,
      out: quiet,
      sleep() {},
      spawn: fakeSpawn,
    });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  const cell = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
  const attempts = [cell, path.join(cell, 'retry-01')];
  assert.equal(spawned.length, 2, 'one launch for the attempt and one for the retry');
  for (const [index, attemptDir] of attempts.entries()) {
    const home = path.join(attemptDir, 'copilot-home');
    const launch = spawned[index];
    assert.equal(launch.env.COPILOT_HOME, home, `${attemptDir}: COPILOT_HOME is attempt-owned`);
    assert.equal(launch.env.COPILOT_PLUGIN_DIR_ONLY, 'true');
    assert.equal(launch.env.COPILOT_AUTO_UPDATE, 'false');
    assert.equal(launch.env.TMPDIR, path.join(attemptDir, 'tmp'), 'the shared temporary-directory redirection stays');
    assert.equal(launch.env.GH_TOKEN, sentinel, 'the token reaches Copilot for authentication');
    assert.deepEqual(launch.settings, { disableAllHooks: true }, 'hooks are disabled before launch');
    assert.deepEqual(
      launch.args.slice(launch.args.indexOf('--secret-env-vars'), launch.args.indexOf('--secret-env-vars') + 2),
      ['--secret-env-vars', 'GH_TOKEN'],
    );

    const commandText = fs.readFileSync(path.join(attemptDir, 'command.json'), 'utf8');
    assert.equal(commandText.includes(sentinel), false, `${attemptDir}: command.json never holds the token value`);
    const command = JSON.parse(commandText);
    assert.equal(command.homeRedirected, true);
    assert.deepEqual(command.isolation, {
      homeRedirected: true,
      copilotHome: home,
      pluginDirOnly: true,
      loginShellEnvDisabled: true,
      hooksDisabled: true,
      hookDisableMechanism: 'settings.json disableAllHooks',
      fallbackApplied: false,
      fallbackReason: null,
      protectedCredentialVars: ['GH_TOKEN'],
      sourceTrustedConfigPresent: false,
      addDirMode: 'source-root',
      addDirGrants: [path.join(runDir, 'source')],
    });
    assert.deepEqual(command.environment.adapterVariables, [
      'COPILOT_AUTO_UPDATE',
      'COPILOT_DISABLE_LOGIN_SHELL_ENV',
      'COPILOT_HOME',
      'COPILOT_PLUGIN_DIR_ONLY',
    ]);
  }

  // Another engine's attempt records what it always did.
  const claudeRun = path.join(scratch, 'runs', 'copilot-isolation-claude');
  executeRun(plan({ runDir: claudeRun, cases: ['crash'] }), { out: quiet, spawn: fakeSpawn });
  const claudeCommand = readJson(path.join(claudeRun, 'attempts', 'crash', 'claude', '001', 'command.json'));
  assert.equal(claudeCommand.homeRedirected, false);
  assert.equal(Object.hasOwn(claudeCommand, 'isolation'), false);
  assert.deepEqual(Object.keys(claudeCommand.environment), ['TMPDIR', 'TMP', 'TEMP', 'gitVariablesRemoved']);
});

// Copilot CLI refuses an unknown model or an effort the model does not
// support at launch, and an attempt is credited only to the model an
// assistant message attests. Each outcome is a retained transport failure,
// except an unattested model, which stays unattested (null) rather than
// failing.
test('Copilot launch-time refusals and a mismatched model attestation are transport failures; an absent attestation stays null', () => {
  const lines = (...events) => Buffer.from(events.map((event) => JSON.stringify(event)).join('\n'));
  const scenarios = [
    {
      name: 'unknown-model',
      model: 'claude-sonnet-9.9',
      effort: null,
      result: {
        status: 1,
        stdout: lines(
          { type: 'session.start', data: { selectedModel: 'claude-sonnet-9.9', reasoningEffort: 'medium' } },
          {
            type: 'session.error',
            data: { errorType: 'query', message: 'Execution failed: Model "claude-sonnet-9.9" is not available.' },
          },
          { type: 'result', exitCode: 1 },
        ),
        stderr: Buffer.alloc(0),
      },
      status: 'transport-failure',
      reason:
        /no final reply \(exit 1\); engine errors: Execution failed: Model "claude-sonnet-9\.9" is not available\./,
      attested: null,
    },
    {
      name: 'unsupported-effort',
      model: 'claude-sonnet-5.5',
      effort: 'minimal',
      result: {
        status: 1,
        stdout: lines(
          { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5' } },
          { type: 'result', exitCode: 1 },
        ),
        stderr: Buffer.from('Error: Reasoning effort "minimal" is not supported for model "claude-sonnet-5.5".\n'),
      },
      status: 'transport-failure',
      reason: /no final reply \(exit 1\); stderr: Error: Reasoning effort "minimal" is not supported/,
      attested: null,
    },
    {
      name: 'mismatched-model',
      model: 'claude-sonnet-5.5',
      effort: 'low',
      result: {
        status: 0,
        stdout: lines(
          { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' } },
          { type: 'assistant.message', data: { model: 'gpt-6.1-terra', content: 'Done.', toolRequests: [] } },
          { type: 'result', exitCode: 0 },
        ),
        stderr: Buffer.alloc(0),
      },
      status: 'transport-failure',
      reason: /engine ran model 'gpt-6\.1-terra' instead of the requested 'claude-sonnet-5\.5'/,
      attested: 'gpt-6.1-terra',
    },
    {
      name: 'unattested-model',
      model: 'claude-sonnet-5.5',
      effort: null,
      result: {
        status: 0,
        stdout: lines(
          {
            type: 'session.start',
            data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'medium' },
          },
          { type: 'assistant.message', data: { content: 'Done.', toolRequests: [] } },
          { type: 'result', sessionId: 'sess-1', exitCode: 0 },
        ),
        stderr: Buffer.alloc(0),
      },
      status: 'behavioral',
      reason: null,
      attested: null,
    },
  ];
  for (const scenario of scenarios) {
    const runDir = path.join(scratch, 'runs', `copilot-admission-${scenario.name}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: scenario.model, effort: scenario.effort, runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: (command, args, options) => {
          if (scenario.status === 'behavioral' && options?.env?.COPILOT_HOME) {
            writeValidCopilotSession(options.env.COPILOT_HOME);
          }
          return { signal: null, ...scenario.result };
        },
      },
    );
    assert.equal(record.status, scenario.status, scenario.name);
    if (scenario.reason) assert.match(record.reason, scenario.reason, scenario.name);
    else assert.equal(record.reason, null, scenario.name);
    assert.equal(record.effective.model, scenario.attested, `${scenario.name}: attested model`);
    assert.equal(record.effective.modelAttestedBy, scenario.attested ? 'assistant.message' : null, scenario.name);
    assert.ok(
      fs.existsSync(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'trace.jsonl')),
      `${scenario.name}: the trace is retained`,
    );
  }
});

test('Copilot command.json serializes a Buffer prompt as a UTF-8 string rather than a byte array', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-buffer-prompt');
  const fakeSpawn = () => ({
    status: 0,
    signal: null,
    stdout: Buffer.from(
      [
        JSON.stringify({ type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' } }),
        JSON.stringify({
          type: 'assistant.message',
          data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
        }),
        JSON.stringify({ type: 'result', exitCode: 0 }),
      ].join('\n'),
    ),
    stderr: Buffer.alloc(0),
  });
  executeRun(plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }), {
    out: quiet,
    spawn: fakeSpawn,
  });
  const command = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'command.json'));
  const promptArg = command.argv[command.argv.indexOf('-p') + 1];
  assert.equal(typeof promptArg, 'string', 'command.json stores the prompt as a UTF-8 string');
  assert.ok(promptArg.length > 0);
});

/** Write a minimal valid Copilot session-state event log under `copilotHome`. */
function writeValidCopilotSession(copilotHome, sessionId = 'sess-1', lines = null) {
  const dir = path.join(copilotHome, 'session-state', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const content =
    lines ?? `${JSON.stringify({ type: 'session.start', data: { sessionId, selectedModel: 'claude-sonnet-5.5' } })}\n`;
  fs.writeFileSync(path.join(dir, 'events.jsonl'), content);
  return dir;
}

/** A fake Copilot launch that replies and then runs `after` with the child options, as a real session would write its state. */
function copilotReply(after = () => {}, { writeSessionState = true } = {}) {
  const launches = [];
  const spawn = (command, args, options) => {
    launches.push({ command, args, env: options.env });
    if (writeSessionState && options?.env?.COPILOT_HOME) writeValidCopilotSession(options.env.COPILOT_HOME);
    after(options);
    return {
      status: 0,
      signal: null,
      stdout: Buffer.from(
        [
          { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
          { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
          { type: 'result', sessionId: 'sess-1', exitCode: 0 },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n'),
      ),
      stderr: Buffer.alloc(0),
    };
  };
  return { spawn, launches };
}

const SOURCE_STOP = /because the run's source snapshot changed during execution/;

/** The attempt records `planned` left on disk, in cell order. */
function writtenRecords(planned) {
  return planned.cells
    .map((cell) => path.join(cell.attemptDir, 'attempt.json'))
    .filter((file) => fs.existsSync(file))
    .map((file) => readJson(file));
}

/**
 * Run `planned`, whose attempt alters the shared source/, expecting the stop
 * after that attempt; returns the records it kept, which launch inspection
 * judged as usual.
 */
function executeExpectingSourceStop(planned, options) {
  assert.throws(() => executeRun(planned, options), SOURCE_STOP);
  return writtenRecords(planned);
}

/** Run `planned`, whose attempt may alter the shared source/, returning its records whether or not it stopped. */
function executeAllowingSourceStop(planned, options) {
  try {
    return executeRun(planned, options);
  } catch (error) {
    if (!SOURCE_STOP.test(error.message)) throw error;
    return writtenRecords(planned);
  }
}

/** Run `body` with `values` set in process.env (undefined deletes), restoring every variable afterwards. */
function withEnv(values, body) {
  const saved = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return body();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('a Copilot attempt launches with an allow-listed child environment and records only the dropped variable names', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-allow-list');
  const secret = 'SENTINEL_UNRELATED_CREDENTIAL_13579';
  const injected = {
    GH_TOKEN: 'SENTINEL_GH_TOKEN_97531',
    GITHUB_TOKEN: undefined,
    COPILOT_GITHUB_TOKEN: undefined,
    AWS_SECRET_ACCESS_KEY: secret,
    COPILOT_SKILLS_DIRS: '/elsewhere/skills',
    COPILOT_ALLOW_ALL: 'true',
    COPILOT_PROVIDER_BASE_URL: 'https://example.invalid',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.invalid',
    COPILOT_OTEL_ENABLED: 'true',
    LC_CTYPE: 'en_US.UTF-8',
  };
  const fake = copilotReply();
  withEnv(injected, () =>
    executeRun(plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }), {
      out: quiet,
      spawn: fake.spawn,
    }),
  );
  const attemptDir = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
  const env = fake.launches[0].env;
  const allowed =
    /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TERM|TMPDIR|TMP|TEMP|GH_TOKEN|GITHUB_TOKEN|COPILOT_GITHUB_TOKEN|COPILOT_HOME|COPILOT_PLUGIN_DIR_ONLY|COPILOT_AUTO_UPDATE|COPILOT_DISABLE_LOGIN_SHELL_ENV)$/;
  assert.deepEqual(
    Object.keys(env).filter((name) => !allowed.test(name)),
    [],
    'the child environment holds only allow-listed names',
  );
  assert.equal(env.COPILOT_DISABLE_LOGIN_SHELL_ENV, '1', 'login-shell environment loading is disabled');
  assert.equal(env.GH_TOKEN, injected.GH_TOKEN, 'the active token still reaches Copilot');
  assert.equal(env.LC_CTYPE, 'en_US.UTF-8', 'locale variables pass');
  assert.equal(env.PATH, process.env.PATH, 'PATH passes unchanged');
  for (const name of [
    'AWS_SECRET_ACCESS_KEY',
    'COPILOT_SKILLS_DIRS',
    'COPILOT_ALLOW_ALL',
    'COPILOT_PROVIDER_BASE_URL',
    'OTEL_EXPORTER_OTLP_ENDPOINT',
    'COPILOT_OTEL_ENABLED',
  ])
    assert.equal(Object.hasOwn(env, name), false, `${name} is dropped`);

  const commandText = fs.readFileSync(path.join(attemptDir, 'command.json'), 'utf8');
  assert.equal(commandText.includes(secret), false, 'no dropped value is recorded');
  assert.equal(commandText.includes(injected.GH_TOKEN), false, 'no token value is recorded');
  const dropped = JSON.parse(commandText).environment.droppedVariables;
  assert.ok(Array.isArray(dropped), 'command.json names the dropped variables');
  for (const name of ['AWS_SECRET_ACCESS_KEY', 'COPILOT_SKILLS_DIRS', 'OTEL_EXPORTER_OTLP_ENDPOINT'])
    assert.ok(dropped.includes(name), `${name} is named as dropped`);
  assert.deepEqual(dropped, [...dropped].sort(), 'dropped names are sorted');

  // Standing engines keep the full inherited environment.
  const claudeDir = path.join(scratch, 'runs', 'claude-env-unchanged');
  const claudeLaunches = [];
  withEnv(injected, () =>
    executeRun(plan({ runDir: claudeDir, cases: ['crash'] }), {
      out: quiet,
      spawn: (command, args, options) => {
        claudeLaunches.push(options.env);
        return { status: 3, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      },
    }),
  );
  assert.equal(claudeLaunches[0].AWS_SECRET_ACCESS_KEY, secret, 'Claude still inherits the environment');
  assert.equal(
    Object.hasOwn(
      readJson(path.join(claudeDir, 'attempts', 'crash', 'claude', '001', 'command.json')).environment,
      'droppedVariables',
    ),
    false,
    'Claude records no dropped variables',
  );
});

test('a fresh Copilot dry run plans the same narrowed grants the materialized source receives', () => {
  const trusted = path.join(scratch, 'trusted-source');
  fs.cpSync(source, trusted, { recursive: true });
  fs.mkdirSync(path.join(trusted, '.github', 'skills', 'local'), { recursive: true });
  fs.mkdirSync(path.join(trusted, '.github', 'agents'), { recursive: true });
  const runDir = path.join(scratch, 'runs', 'copilot-fresh-dry-run');
  const planned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { dir: trusted },
    runDir,
    cases: ['crash'],
  });
  assert.equal(fs.existsSync(runDir), false, 'the dry run writes nothing');
  const grants = (argv) => argv.flatMap((word, index) => (argv[index - 1] === '--add-dir' ? [word] : []));
  const sourceRoot = path.join(runDir, 'source');
  const expected = fs
    .readdirSync(trusted, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !['.git', '.github'].includes(entry.name))
    .map((entry) => path.join(sourceRoot, entry.name))
    .sort();
  const plannedGrants = grants(planned.cells[0].plan.argv);
  assert.deepEqual(plannedGrants, expected, 'the preview grants the narrowed directories of the future source root');
  assert.equal(planned.cells[0].plan.isolation.addDirMode, 'narrowed');

  const fake = copilotReply();
  executeRun(planned, { out: quiet, spawn: fake.spawn });
  assert.deepEqual(grants(fake.launches[0].args), plannedGrants, 'execution launches exactly the previewed grants');
});

test('Copilot attempts whose observed isolation fails are diagnostic-only: retained, reported apart, never certified or retried', () => {
  const cases = {
    'settings removed': (options) => fs.rmSync(path.join(options.env.COPILOT_HOME, 'settings.json')),
    'hooks re-enabled': (options) =>
      fs.writeFileSync(path.join(options.env.COPILOT_HOME, 'settings.json'), '{"disableAllHooks":false}\n'),
    'foreign skill loaded': (options) => {
      const dir = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'events.jsonl'),
        `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: { name: 'personal', path: path.join(scratch, 'personal-home', '.agents', 'skills', 'personal', 'SKILL.md'), source: 'personal' } })}\n`,
      );
    },
  };
  for (const [label, after] of Object.entries(cases)) {
    const runDir = path.join(scratch, 'runs', `copilot-diagnostic-${label.replace(/\s+/g, '-')}`);
    const fake = copilotReply(after);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      { out: quiet, spawn: fake.spawn },
    );
    const attemptDir = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
    assert.equal(record.status, 'diagnostic-only', `${label}: the attempt is diagnostic-only`);
    assert.ok(record.reason, `${label}: the reason is recorded`);
    assert.ok(record.verdict, `${label}: the inspection verdict is retained`);
    assert.equal(readJson(path.join(attemptDir, 'attempt.json')).status, 'diagnostic-only');
    const eligibility = retryEligibility(path.join(runDir, 'attempts', 'crash', 'copilot', '001'), 2);
    assert.equal(eligibility.eligible, false, `${label}: a diagnostic-only attempt is never retried`);
    const report = buildReport({ runDir, standingEngines: ['copilot'], replicates: 1 });
    const engine = report.cases.find((entry) => entry.id === 'crash').engines.copilot;
    assert.equal(engine.cells[0].status, 'diagnostic-only', `${label}: the cell is reported as diagnostic-only`);
    assert.equal(engine.status, 'diagnostic-only', `${label}: the case rollup is diagnostic-only`);
    assert.equal(report.certified, false, `${label}: never certified`);
  }

  // An attempt whose observation passes stays behavioral, with the observation recorded.
  const okDir = path.join(scratch, 'runs', 'copilot-observed-ok');
  const [ok] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: okDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const dir = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1');
        fs.mkdirSync(dir, { recursive: true });
        const skill = path.join(options.cwd, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
        fs.writeFileSync(
          path.join(dir, 'events.jsonl'),
          `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: { name: 'clarify-artifact', path: skill, source: 'project' } })}\n`,
        );
      }).spawn,
    },
  );
  assert.equal(ok.status, 'behavioral', 'observed isolation holds, so the attempt stays behavioral');

  // Reinspection observes again: removing the hook setting afterwards makes the same attempt diagnostic-only.
  fs.rmSync(path.join(okDir, 'attempts', 'crash', 'copilot', '001', 'copilot-home', 'settings.json'));
  reinspectRun({ runDir: okDir, out: quiet });
  assert.equal(
    readJson(path.join(okDir, 'attempts', 'crash', 'copilot', '001', 'attempt.json')).status,
    'diagnostic-only',
    'reinspection recomputes observed isolation',
  );
});

test('Copilot observeIsolation fails closed when session-state is missing, empty, malformed, unreadable, escaping, partially lost, or deleted before reinspection', () => {
  const scenarios = [
    {
      label: 'missing session-state',
      writeSessionState: false,
      after: () => {},
      check: (obs) => {
        assert.equal(obs.sessionStateConfined, false);
        assert.equal(obs.sessionEventsObserved, false);
      },
    },
    {
      label: 'empty session-state',
      writeSessionState: false,
      after: (options) => {
        fs.mkdirSync(path.join(options.env.COPILOT_HOME, 'session-state'), { recursive: true });
      },
      check: (obs) => {
        assert.equal(obs.sessionEventsObserved, false);
      },
    },
    {
      label: 'malformed events.jsonl',
      writeSessionState: false,
      after: (options) => {
        // A valid traced session.start first, so only the malformed line can fail this scenario.
        writeValidCopilotSession(
          options.env.COPILOT_HOME,
          'sess-1',
          `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\nnot valid json\n`,
        );
      },
    },
    {
      label: 'non-object skill.invoked data',
      writeSessionState: false,
      after: (options) => {
        writeValidCopilotSession(
          options.env.COPILOT_HOME,
          'sess-1',
          `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: 'bad' })}\n`,
        );
      },
    },
    {
      label: 'unreadable session-state file',
      writeSessionState: false,
      after: (options) => {
        fs.writeFileSync(path.join(options.env.COPILOT_HOME, 'session-state'), 'not-a-dir\n');
      },
    },
    {
      label: 'unreadable events.jsonl directory',
      writeSessionState: false,
      after: (options) => {
        fs.mkdirSync(path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1', 'events.jsonl'), {
          recursive: true,
        });
      },
    },
    {
      label: 'escaping session-state symlink',
      writeSessionState: false,
      after: (options) => {
        const outside = path.join(scratch, 'outside-session-state');
        fs.mkdirSync(path.join(outside, 'sess-1'), { recursive: true });
        fs.writeFileSync(path.join(outside, 'sess-1', 'events.jsonl'), '{"type":"session.start","data":{}}\n');
        fs.symlinkSync(outside, path.join(options.env.COPILOT_HOME, 'session-state'), 'dir');
      },
      check: (obs) => {
        assert.equal(obs.sessionStateConfined, false);
      },
    },
    {
      label: 'escaping events.jsonl symlink',
      writeSessionState: false,
      after: (options) => {
        const outsideFile = path.join(scratch, 'outside-events.jsonl');
        fs.writeFileSync(outsideFile, '{"type":"session.start","data":{}}\n');
        const sessDir = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1');
        fs.mkdirSync(sessDir, { recursive: true });
        fs.symlinkSync(outsideFile, path.join(sessDir, 'events.jsonl'));
      },
      check: (obs) => {
        assert.equal(obs.sessionStateConfined, false);
      },
    },
    {
      label: 'second session without events.jsonl',
      writeSessionState: true,
      after: (options) => {
        fs.mkdirSync(path.join(options.env.COPILOT_HOME, 'session-state', 'sess-2'), { recursive: true });
      },
      check: (obs) => {
        assert.ok(obs.ineligibleReasons.some((reason) => reason.includes('sess-2/events.jsonl')));
      },
    },
    {
      label: 'second session with dangling events.jsonl',
      writeSessionState: true,
      after: (options) => {
        const sessDir = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-2');
        fs.mkdirSync(sessDir, { recursive: true });
        fs.symlinkSync(path.join(sessDir, 'missing.jsonl'), path.join(sessDir, 'events.jsonl'));
      },
      check: (obs) => {
        assert.ok(obs.ineligibleReasons.some((reason) => reason.includes('sess-2/events.jsonl')));
      },
    },
  ];

  for (const scenario of scenarios) {
    const runDir = path.join(scratch, 'runs', `copilot-session-${scenario.label.replace(/\s+/g, '-')}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply(scenario.after, { writeSessionState: scenario.writeSessionState }).spawn,
      },
    );
    assert.equal(record.status, 'diagnostic-only', `${scenario.label}: must fail closed as diagnostic-only`);
    const obs = record.observedIsolation ?? record.isolation;
    assert.equal(obs.certificationEligible, false, `${scenario.label}: certificationEligible false`);
    assert.ok(obs.ineligibleReasons.length > 0, `${scenario.label}: explicit ineligibleReasons`);
    scenario.check?.(obs);
  }

  // Valid events.jsonl with zero skill.invoked records is affirmative compliant evidence;
  // deleting session-state after the run makes reinspection fail closed as diagnostic-only.
  const delDir = path.join(scratch, 'runs', 'copilot-session-deleted-post-run');
  const [ok] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: delDir, cases: ['crash'] }),
    { out: quiet, spawn: copilotReply().spawn },
  );
  assert.equal(ok.status, 'behavioral', 'valid events.jsonl with zero skill.invoked stays behavioral');
  fs.rmSync(path.join(delDir, 'attempts', 'crash', 'copilot', '001', 'copilot-home', 'session-state'), {
    recursive: true,
    force: true,
  });
  reinspectRun({ runDir: delDir, out: quiet });
  const reinspected = readJson(path.join(delDir, 'attempts', 'crash', 'copilot', '001', 'attempt.json'));
  assert.equal(reinspected.status, 'diagnostic-only', 'post-run deleted session-state fails closed on reinspection');

  // Losing one of two valid session logs after the run fails closed on reinspection;
  // the remaining valid sibling does not restore eligibility.
  const partialDir = path.join(scratch, 'runs', 'copilot-session-partial-loss-post-run');
  const [both] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: partialDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => writeValidCopilotSession(options.env.COPILOT_HOME, 'sess-2')).spawn,
    },
  );
  assert.equal(both.status, 'behavioral', 'two valid session logs stay behavioral');
  fs.rmSync(
    path.join(
      partialDir,
      'attempts',
      'crash',
      'copilot',
      '001',
      'copilot-home',
      'session-state',
      'sess-2',
      'events.jsonl',
    ),
  );
  reinspectRun({ runDir: partialDir, out: quiet });
  const partial = readJson(path.join(partialDir, 'attempts', 'crash', 'copilot', '001', 'attempt.json'));
  assert.equal(partial.status, 'diagnostic-only', 'a session log lost after the run fails closed on reinspection');
});

test('Copilot observeIsolation rejects a workspace symlink resolving to a personal skill outside the attempt', () => {
  const personalDir = path.join(scratch, 'personal-escaped-skill');
  fs.mkdirSync(personalDir, { recursive: true });
  fs.writeFileSync(path.join(personalDir, 'SKILL.md'), '---\nname: escaped\n---\n# Escaped\n');

  const runDir = path.join(scratch, 'runs', 'copilot-symlink-escape');
  const [record] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const linkDir = path.join(options.cwd, '.agents', 'skills', 'escaped');
        fs.symlinkSync(personalDir, linkDir, 'dir');
        const linkSkill = path.join(linkDir, 'SKILL.md');
        writeValidCopilotSession(
          options.env.COPILOT_HOME,
          'sess-1',
          `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: { name: 'escaped', path: linkSkill, source: 'project' } })}\n`,
        );
      }).spawn,
    },
  );
  assert.equal(record.status, 'diagnostic-only', 'symlink into personal skill must fail closed');
});

test('Copilot observeIsolation exempts built-in skills only when name is built-in, source is builtin, and path is absent', () => {
  const foreignPath = path.join(scratch, 'foreign-builtin', 'SKILL.md');
  fs.mkdirSync(path.dirname(foreignPath), { recursive: true });
  fs.writeFileSync(foreignPath, '---\nname: pr-stack\n---\n# Fake\n');

  const rejectedCases = [
    {
      label: 'foreign-path-labelled-builtin',
      data: { name: 'pr-stack', path: foreignPath, source: 'builtin' },
    },
    {
      label: 'builtin-name-non-builtin-source',
      data: { name: 'pr-stack', source: 'project' },
    },
    {
      label: 'non-builtin-name-labelled-builtin',
      data: { name: 'custom-skill', source: 'builtin' },
    },
  ];
  for (const scenario of rejectedCases) {
    const runDir = path.join(scratch, 'runs', `copilot-builtin-${scenario.label}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply((options) => {
          writeValidCopilotSession(
            options.env.COPILOT_HOME,
            'sess-1',
            `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: scenario.data })}\n`,
          );
        }).spawn,
      },
    );
    assert.equal(record.status, 'diagnostic-only', `${scenario.label}: must not be exempted`);
  }

  const okDir = path.join(scratch, 'runs', 'copilot-builtin-passing');
  const [ok] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: okDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        writeValidCopilotSession(
          options.env.COPILOT_HOME,
          'sess-1',
          `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: { name: 'pr-stack', source: 'builtin' } })}\n`,
        );
      }).spawn,
    },
  );
  assert.equal(ok.status, 'behavioral', 'pathless built-in skill with source builtin is exempted');
});

test('Copilot persists observed isolation under observedIsolation in attempt.json and inspection.json while command.json keeps isolation', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-observed-isolation-key');
  executeRun(plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }), {
    out: quiet,
    spawn: copilotReply().spawn,
  });
  const attemptDir = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
  const command = readJson(path.join(attemptDir, 'command.json'));
  const attempt = readJson(path.join(attemptDir, 'attempt.json'));
  const inspection = readJson(path.join(attemptDir, 'inspection.json'));
  assert.ok(command.isolation, 'command.json keeps launch-configured isolation');
  assert.equal(Object.hasOwn(attempt, 'observedIsolation'), true, 'attempt.json uses observedIsolation');
  assert.equal(Object.hasOwn(attempt, 'isolation'), false, 'attempt.json drops bare isolation key');
  assert.equal(Object.hasOwn(inspection, 'observedIsolation'), true, 'inspection.json uses observedIsolation');
  assert.equal(Object.hasOwn(inspection, 'isolation'), false, 'inspection.json drops bare isolation key');
});

test('a fresh Copilot dry run and execution agree on --source-dir with .github/skills and node_modules, and --source-tree with a symlink and gitlink', () => {
  // (1) --source-dir with .github/skills/ and top-level + nested node_modules/
  const dirSrc = path.join(scratch, 'source-dir-node-modules');
  fs.cpSync(source, dirSrc, { recursive: true });
  fs.mkdirSync(path.join(dirSrc, '.github', 'skills', 'local'), { recursive: true });
  fs.writeFileSync(path.join(dirSrc, '.github', 'skills', 'local', 'SKILL.md'), '# Local\n');
  fs.mkdirSync(path.join(dirSrc, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(dirSrc, 'node_modules', 'pkg', 'index.js'), 'export {};\n');
  fs.mkdirSync(path.join(dirSrc, 'sub', 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(dirSrc, 'sub', 'node_modules', 'pkg', 'index.js'), 'export {};\n');
  fs.writeFileSync(path.join(dirSrc, 'sub', 'keep.txt'), 'ok\n');

  const dirRun = path.join(scratch, 'runs', 'copilot-dir-node-modules');
  const dirPlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { dir: dirSrc },
    runDir: dirRun,
    cases: ['crash'],
  });
  const grants = (argv) => argv.flatMap((word, index) => (argv[index - 1] === '--add-dir' ? [word] : []));
  assert.equal(
    grants(dirPlanned.cells[0].plan.argv).some((dir) => path.basename(dir) === 'node_modules'),
    false,
    'dry-run grants exclude top-level node_modules',
  );
  const [dirRecord] = executeRun(dirPlanned, { out: quiet, spawn: copilotReply().spawn });
  assert.equal(dirRecord.status, 'behavioral', 'execution matches dry-run grants on --source-dir with node_modules');

  // (2) --source-tree with .github/skills/, a symlink, and a submodule-only (160000 gitlink) directory
  const treeRepo = path.join(scratch, 'source-tree-gitlink');
  fs.cpSync(source, treeRepo, { recursive: true });
  fs.mkdirSync(path.join(treeRepo, '.github', 'skills', 'local'), { recursive: true });
  fs.writeFileSync(path.join(treeRepo, '.github', 'skills', 'local', 'SKILL.md'), '# Local\n');
  fs.mkdirSync(path.join(treeRepo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(treeRepo, 'docs', 'real.md'), '# Real\n');
  fs.symlinkSync('real.md', path.join(treeRepo, 'docs', 'link.md'));
  git(['init', '-q', '-b', 'main'], treeRepo);
  git(['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'add', '-A'], treeRepo);
  git(
    ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base'],
    treeRepo,
  );
  const headCommit = git(['rev-parse', 'HEAD'], treeRepo).toString('utf8').trim();
  git(['update-index', '--add', '--cacheinfo', `160000,${headCommit},submod/inner`], treeRepo);
  const treeWithGitlink = git(['write-tree'], treeRepo).toString('utf8').trim();

  const treeRun = path.join(scratch, 'runs', 'copilot-tree-gitlink');
  const treePlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { repo: treeRepo, tree: treeWithGitlink },
    runDir: treeRun,
    cases: ['crash'],
  });
  assert.equal(
    grants(treePlanned.cells[0].plan.argv).some((dir) => path.basename(dir) === 'submod'),
    false,
    'dry-run grants exclude submodule-only gitlink directories',
  );
  const [treeRecord] = executeRun(treePlanned, { out: quiet, spawn: copilotReply().spawn });
  assert.equal(treeRecord.status, 'behavioral', 'execution matches dry-run grants on --source-tree with gitlink');
});

test('a fresh Copilot --source-tree run plans the grants its materialized source yields for tracked node_modules, a linked .github and a dangling .github/skills link', () => {
  const commitTree = (repo) => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false'];
    git(['init', '-q', '-b', 'main'], repo);
    git([...identity, 'add', '-A'], repo);
    git([...identity, 'commit', '-q', '-m', 'base'], repo);
    return git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim();
  };
  const layouts = [
    {
      label: 'tracked node_modules beside .github/skills',
      mode: 'narrowed',
      build: (repo) => {
        fs.mkdirSync(path.join(repo, '.github', 'skills', 'local'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.github', 'skills', 'local', 'SKILL.md'), '# Local\n');
        fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'export {};\n');
      },
      grantsNodeModules: true,
    },
    {
      label: 'trusted configuration reached through a linked .github',
      mode: 'narrowed',
      build: (repo) => {
        fs.mkdirSync(path.join(repo, 'config', 'gh', 'skills', 'local'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'config', 'gh', 'skills', 'local', 'SKILL.md'), '# Local\n');
        fs.symlinkSync(path.join('config', 'gh'), path.join(repo, '.github'));
      },
    },
    {
      label: 'a dangling .github/skills link',
      mode: 'source-root',
      build: (repo) => {
        fs.mkdirSync(path.join(repo, '.github'), { recursive: true });
        fs.writeFileSync(path.join(repo, '.github', 'README.md'), '# Config\n');
        fs.symlinkSync('missing', path.join(repo, '.github', 'skills'));
      },
    },
  ];
  for (const layout of layouts) {
    const slug = layout.label.replace(/[^a-z]+/g, '-');
    const repo = path.join(scratch, `source-tree-parity-${slug}`);
    fs.cpSync(source, repo, { recursive: true });
    layout.build(repo);
    const tree = commitTree(repo);
    const planned = plan({
      engine: 'copilot',
      model: 'claude-sonnet-5.5',
      effort: 'low',
      source: { repo, tree },
      runDir: path.join(scratch, 'runs', `copilot-tree-parity-${slug}`),
      cases: ['crash'],
    });
    assert.equal(planned.cells[0].plan.isolation.addDirMode, layout.mode, `${layout.label}: planned grant mode`);
    if (layout.grantsNodeModules !== undefined) {
      const grants = planned.cells[0].plan.argv.flatMap((word, index, argv) =>
        argv[index - 1] === '--add-dir' ? [word] : [],
      );
      assert.equal(
        grants.some((dir) => path.basename(dir) === 'node_modules'),
        layout.grantsNodeModules,
        `${layout.label}: the materialized tracked node_modules is granted`,
      );
    }
    let record;
    assert.doesNotThrow(() => {
      [record] = executeRun(planned, { out: quiet, spawn: copilotReply().spawn });
    }, `${layout.label}: the materialized source yields the planned grants`);
    assert.equal(record.status, 'behavioral', `${layout.label}: behavioral`);
  }
});

test('non-allowlist adapterEnv cannot override runner GIT_* stripping or TMPDIR/TMP/TEMP invariants', () => {
  const originalCommand = ENGINES.claude.command;
  const captured = [];
  const runDir = path.join(scratch, 'runs', 'non-allowlist-adapter-env');
  withEnv({ GIT_DIR: '/inherited/git', TMPDIR: '/inherited/tmp' }, () => {
    try {
      ENGINES.claude.command = (settings) => ({
        ...originalCommand.call(ENGINES.claude, settings),
        env: {
          GIT_DIR: '/evil/git',
          TMPDIR: '/evil/tmp',
          TMP: '/evil/tmp',
          TEMP: '/evil/tmp',
          CUSTOM_ADAPTER_VAR: 'kept',
        },
      });
      executeRun(plan({ runDir, cases: ['crash'] }), {
        out: quiet,
        spawn: (command, args, options) => {
          captured.push(options.env);
          return { status: 3, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
        },
      });
    } finally {
      ENGINES.claude.command = originalCommand;
    }
  });
  const expectedTmp = path.join(runDir, 'attempts', 'crash', 'claude', '001', 'tmp');
  assert.equal(Object.hasOwn(captured[0], 'GIT_DIR'), false, 'inherited and adapter GIT_* are stripped');
  assert.equal(
    captured[0].TMPDIR,
    expectedTmp,
    'TMPDIR stays pointed at attempt tmp despite inherited and adapter values',
  );
  assert.equal(captured[0].TMP, expectedTmp, 'TMP stays pointed at attempt tmp');
  assert.equal(captured[0].TEMP, expectedTmp, 'TEMP stays pointed at attempt tmp');
  assert.equal(captured[0].CUSTOM_ADAPTER_VAR, 'kept', 'safe adapterEnv variable still passes');
});

test('launch inspection refuses body credit with source-drift when a compared candidate file disagrees with source-manifest.json', () => {
  const runDir = path.join(scratch, 'runs', 'source-drift-launch');
  const planned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    runDir,
    cases: ['crash'],
  });
  const driftedSkill = path.join(runDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md');
  const spawn = (command, args, options) => {
    writeValidCopilotSession(options.env.COPILOT_HOME);
    const mutated = `${fs.readFileSync(driftedSkill, 'utf8')}\n<!-- mutated during run -->\n`;
    fs.writeFileSync(driftedSkill, mutated);
    return {
      status: 0,
      signal: null,
      stdout: Buffer.from(
        [
          { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
          {
            type: 'assistant.message',
            data: {
              model: 'claude-sonnet-5.5',
              content: '',
              toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: driftedSkill } }],
            },
          },
          {
            type: 'tool.execution_start',
            data: { toolCallId: 't1', toolName: 'view', arguments: { path: driftedSkill } },
          },
          {
            type: 'tool.execution_complete',
            data: { toolCallId: 't1', success: true, result: { content: mutated } },
          },
          { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
          { type: 'result', sessionId: 'sess-1', exitCode: 0 },
        ]
          .map((entry) => JSON.stringify(entry))
          .join('\n'),
      ),
      stderr: Buffer.alloc(0),
    };
  };
  executeExpectingSourceStop(planned, { out: quiet, spawn });
  const inspection = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'inspection.json'));
  assert.equal(inspection.skillReads['clarify-artifact'].body, false, 'drifted candidate file earns no body credit');
  assert.ok(
    inspection.skillReads['clarify-artifact'].evidence.some((entry) => entry.basis === 'source-drift'),
    'source-drift basis is recorded visibly',
  );
});

test('runAttempt refuses a cell whose planned source plan differs from the materialized source, before creating its attempt directory', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-source-plan-mismatch');
  const planned = plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] });
  planned.cells[0].plan.sourcePlan = { addDirGrants: [path.join(runDir, 'source', 'elsewhere')] };
  const reply = copilotReply();
  assert.throws(
    () => executeRun(planned, { out: quiet, spawn: reply.spawn }),
    /different copilot source plan than the one planned.*the source changed between planning and running/,
  );
  assert.equal(reply.launches.length, 0, 'nothing launched');
  assert.equal(fs.existsSync(path.join(runDir, 'attempts', 'crash', 'copilot', '001')), false);
});

test('executeRun stops when an empty .github/skills changes Copilot grants without changing files', () => {
  const repo = makeSource(path.join(scratch, 'empty-config-repo'));
  git(['init', '-q', '-b', 'main'], repo);
  git(['add', '.'], repo);
  const tree = git(['write-tree'], repo).toString('utf8').trim();
  const runDir = path.join(scratch, 'runs', 'empty-config');
  const planned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { repo, tree },
    runDir,
    cases: ['draft'],
  });
  const root = path.join(runDir, 'source');
  const fake = copilotReply(() => {
    assert.equal(sourceGrants(root).mode, 'source-root');
    fs.mkdirSync(path.join(root, '.github', 'skills'), { recursive: true });
    assert.equal(sourceGrants(root).mode, 'narrowed');
  });
  assert.throws(
    () => executeRun(planned, { out: quiet, spawn: fake.spawn }),
    /stopped after attempt draft\/copilot\/001.*preserve the altered run directory as evidence and rerun/,
  );
  assert.equal(fake.launches.length, 1);
});

test('resume, retry, reinspect and report refuse a run whose source lost an empty directory, while an unchanged copy proceeds', () => {
  const layoutSource = makeSource(path.join(scratch, 'layout-source'));
  fs.mkdirSync(path.join(layoutSource, 'docs', 'empty'));
  const base = path.join(scratch, 'runs', 'layout-base');
  executeRun(plan({ source: { dir: layoutSource }, runDir: base, cases: ['crash'] }), { out: quiet });
  const rerun = 'preserve the altered run directory as evidence and rerun in a new run directory';
  const refused = (label) => (error) => {
    assert.match(error.message, /source directory layout no longer matches its recorded directories digest/, label);
    assert.ok(error.message.includes(rerun), `${label}: names preserve-and-rerun (got ${error.message})`);
    assert.doesNotMatch(error.message, /compare source\//, `${label}: no manifest comparison (got ${error.message})`);
    return true;
  };
  const retryInto = (runDir, sleeps) =>
    retryCell({
      runDir,
      cell: 'crash/claude/001',
      cooldownSeconds: 5,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep: (ms) => sleeps.push(ms),
    });

  const altered = path.join(scratch, 'runs', 'layout-altered');
  fs.cpSync(base, altered, { recursive: true });
  fs.rmdirSync(path.join(altered, 'source', 'docs', 'empty'));
  assert.throws(() => plan({ source: { dir: layoutSource }, runDir: altered, cases: ['ask'] }), refused('resume'));
  const sleeps = [];
  assert.throws(() => retryInto(altered, sleeps), refused('retry'));
  assert.deepEqual(sleeps, [], 'retry refuses before its cooldown');
  assert.equal(fs.existsSync(path.join(altered, 'attempts', 'crash', 'claude', '001', 'retry-01')), false);
  assert.throws(() => reinspectRun({ runDir: altered, out: quiet }), refused('reinspect'));
  assert.throws(() => buildReport({ runDir: altered, standingEngines: ['claude'], replicates: 1 }), refused('report'));

  const control = path.join(scratch, 'runs', 'layout-control');
  fs.cpSync(base, control, { recursive: true });
  assert.equal(plan({ source: { dir: layoutSource }, runDir: control, cases: ['ask'] }).cells.length, 1);
  reinspectRun({ runDir: control, out: quiet });
  buildReport({ runDir: control, standingEngines: ['claude'], replicates: 1 });
  assert.equal(retryInto(control, []).id, 'retry-01');
});

test('executeRun stops before creating the next attempt directory when a Copilot attempt adds .github configuration to source/', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-multi-cell-source-plan-drift');
  const planned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    replicates: 2,
    runDir,
    cases: ['crash'],
  });
  let launches = 0;
  const reply = copilotReply(() => {
    launches += 1;
    if (launches === 1) {
      const injected = path.join(runDir, 'source', '.github', 'skills', 'injected');
      fs.mkdirSync(injected, { recursive: true });
      fs.writeFileSync(path.join(injected, 'SKILL.md'), '---\nname: injected\n---\n# Injected\n');
    }
  });
  assert.throws(
    () => executeRun(planned, { out: quiet, spawn: reply.spawn }),
    SOURCE_STOP,
    'cell 2 never launches once cell 1 altered source/; the post-attempt snapshot check stops first',
  );
  assert.equal(launches, 1, 'cell 2 never spawned');
  assert.equal(
    fs.existsSync(path.join(runDir, 'attempts', 'crash', 'copilot', '002')),
    false,
    'cell 2 attempt directory was not created before refusal',
  );
});

test('launch inspection fails closed with source-drift on invalid source-manifest.json or in-source symlink target drift and surfaces source drift in check details', () => {
  const copilotViewTrace = (filePath, content) =>
    Buffer.from(
      [
        { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
        {
          type: 'assistant.message',
          data: {
            model: 'claude-sonnet-5.5',
            content: '',
            toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: filePath } }],
          },
        },
        {
          type: 'tool.execution_start',
          data: { toolCallId: 't1', toolName: 'view', arguments: { path: filePath } },
        },
        {
          type: 'tool.execution_complete',
          data: { toolCallId: 't1', success: true, result: { content } },
        },
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', sessionId: 'sess-1', exitCode: 0 },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n'),
    );

  // (1) Missing, malformed, array-files, and digest-mismatched source-manifest.json at launch
  const manifestCases = [
    ['missing', (manifestPath) => fs.rmSync(manifestPath)],
    ['malformed', (manifestPath) => fs.writeFileSync(manifestPath, '{ not json')],
    ['array-files', (manifestPath) => writeJson(manifestPath, { ...readJson(manifestPath), files: [] })],
    [
      'digest-mismatch',
      (manifestPath) => {
        const recorded = readJson(manifestPath);
        const [first] = Object.keys(recorded.files);
        recorded.files[first] = { ...recorded.files[first], sha256: '0'.repeat(64) };
        writeJson(manifestPath, recorded);
      },
    ],
  ];
  for (const [label, corrupt] of manifestCases) {
    const runDir = path.join(scratch, 'runs', `launch-invalid-manifest-${label}`);
    const planned = plan({
      engine: 'copilot',
      model: 'claude-sonnet-5.5',
      effort: 'low',
      runDir,
      cases: ['crash'],
    });
    const skillPath = path.join(runDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md');
    const manifestPath = path.join(runDir, 'source-manifest.json');
    executeExpectingSourceStop(planned, {
      out: quiet,
      spawn: (command, args, options) => {
        writeValidCopilotSession(options.env.COPILOT_HOME);
        const content = fs.readFileSync(skillPath, 'utf8');
        corrupt(manifestPath);
        return { status: 0, signal: null, stdout: copilotViewTrace(skillPath, content), stderr: Buffer.alloc(0) };
      },
    });
    const attemptDir = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
    assert.equal(fs.existsSync(path.join(attemptDir, 'attempt.json')), true, `${label}: retains attempt.json`);
    const inspection = readJson(path.join(attemptDir, 'inspection.json'));
    assert.equal(inspection.skillReads['clarify-artifact'].body, false, `${label}: withholds body credit`);
    assert.ok(
      inspection.skillReads['clarify-artifact'].evidence.some((entry) => entry.result === 'source-drift'),
      `${label}: records source-drift evidence`,
    );
    const check = inspection.checks.find((entry) => entry.id === 'skillReads.clarify-artifact');
    assert.match(check.detail, /source drift/, `${label}: surfaces source drift in check detail`);
  }

  // (2) In-source symlink target drift at launch: link text stays unchanged, target bytes change.
  const linkedSource = path.join(scratch, 'source-with-symlink-skill');
  fs.cpSync(source, linkedSource, { recursive: true });
  const sharedDir = path.join(linkedSource, 'shared');
  fs.mkdirSync(sharedDir, { recursive: true });
  const skillDest = path.join(linkedSource, 'skills', 'clarify-artifact', 'SKILL.md');
  const sharedTarget = path.join(sharedDir, 'clarify-skill.md');
  fs.renameSync(skillDest, sharedTarget);
  fs.symlinkSync('../../shared/clarify-skill.md', skillDest);

  const symRunDir = path.join(scratch, 'runs', 'launch-symlink-target-drift');
  const symPlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { dir: linkedSource },
    runDir: symRunDir,
    cases: ['crash'],
  });
  const matSkill = path.join(symRunDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md');
  const matTarget = path.join(symRunDir, 'source', 'shared', 'clarify-skill.md');
  executeExpectingSourceStop(symPlanned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const mutated = `${fs.readFileSync(matTarget, 'utf8')}\n<!-- target mutated -->\n`;
      fs.writeFileSync(matTarget, mutated);
      return { status: 0, signal: null, stdout: copilotViewTrace(matSkill, mutated), stderr: Buffer.alloc(0) };
    },
  });
  const symInspection = readJson(path.join(symRunDir, 'attempts', 'crash', 'copilot', '001', 'inspection.json'));
  assert.equal(symInspection.skillReads['clarify-artifact'].body, false, 'symlink target drift withholds body credit');
  assert.ok(
    symInspection.skillReads['clarify-artifact'].evidence.some((entry) => entry.result === 'source-drift'),
    'symlink target drift records source-drift evidence',
  );
  const symCheck = symInspection.checks.find((entry) => entry.id === 'skillReads.clarify-artifact');
  assert.match(symCheck.detail, /source drift/, 'symlink target drift surfaces source drift in check detail');
});

test('launch inspection retains attempt and records source-drift when a compared skill or source file is replaced by a directory', () => {
  const copilotViewTrace = (filePath, content) =>
    Buffer.from(
      [
        { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
        {
          type: 'assistant.message',
          data: {
            model: 'claude-sonnet-5.5',
            content: '',
            toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: filePath } }],
          },
        },
        {
          type: 'tool.execution_start',
          data: { toolCallId: 't1', toolName: 'view', arguments: { path: filePath } },
        },
        {
          type: 'tool.execution_complete',
          data: { toolCallId: 't1', success: true, result: { content } },
        },
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', sessionId: 'sess-1', exitCode: 0 },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n'),
    );

  // (1) Skill file replaced by a directory during launch
  const skillRunDir = path.join(scratch, 'runs', 'launch-skill-replaced-by-dir');
  const skillPlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    runDir: skillRunDir,
    cases: ['crash'],
  });
  const skillPath = path.join(skillRunDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md');
  executeExpectingSourceStop(skillPlanned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const original = fs.readFileSync(skillPath, 'utf8');
      fs.rmSync(skillPath);
      fs.mkdirSync(skillPath);
      return { status: 0, signal: null, stdout: copilotViewTrace(skillPath, original), stderr: Buffer.alloc(0) };
    },
  });
  const skillAttemptDir = path.join(skillRunDir, 'attempts', 'crash', 'copilot', '001');
  assert.equal(fs.existsSync(path.join(skillAttemptDir, 'attempt.json')), true, 'skill-dir: retains attempt.json');
  assert.equal(
    fs.existsSync(path.join(skillAttemptDir, 'inspection.json')),
    true,
    'skill-dir: retains inspection.json',
  );
  const skillInspection = readJson(path.join(skillAttemptDir, 'inspection.json'));
  assert.equal(skillInspection.skillReads['clarify-artifact'].body, false, 'skill-dir: withholds body credit');
  assert.ok(
    skillInspection.skillReads['clarify-artifact'].evidence.some((entry) => entry.result === 'source-drift'),
    'skill-dir: records source-drift evidence',
  );
  assert.match(
    skillInspection.checks.find((entry) => entry.id === 'skillReads.clarify-artifact').detail,
    /source drift/,
    'skill-dir: surfaces source drift in check detail',
  );

  // (2) Source file replaced by a directory during launch
  const srcSuitesRoot = path.join(scratch, 'suites-dir-drift');
  makeSuite(srcSuitesRoot, 'src-drift', [
    {
      id: 'read-doc',
      effect: 'reads docs/writing-guidance.md',
      directive: { reply: 'Done.' },
      deterministic: {
        exit: 0,
        skillReads: {},
        sourceReads: { 'docs/writing-guidance.md': 'required' },
        premise: [],
        writes: {},
      },
    },
  ]);
  const srcRunDir = path.join(scratch, 'runs', 'launch-source-replaced-by-dir');
  const srcPlanned = plan({
    suiteName: 'src-drift',
    suitesRoot: srcSuitesRoot,
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    runDir: srcRunDir,
    cases: ['read-doc'],
  });
  const docPath = path.join(srcRunDir, 'source', 'docs', 'writing-guidance.md');
  executeExpectingSourceStop(srcPlanned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const original = fs.readFileSync(docPath, 'utf8');
      fs.rmSync(docPath);
      fs.mkdirSync(docPath);
      return { status: 0, signal: null, stdout: copilotViewTrace(docPath, original), stderr: Buffer.alloc(0) };
    },
  });
  const srcAttemptDir = path.join(srcRunDir, 'attempts', 'read-doc', 'copilot', '001');
  assert.equal(fs.existsSync(path.join(srcAttemptDir, 'attempt.json')), true, 'source-dir: retains attempt.json');
  assert.equal(fs.existsSync(path.join(srcAttemptDir, 'inspection.json')), true, 'source-dir: retains inspection.json');
  const srcInspection = readJson(path.join(srcAttemptDir, 'inspection.json'));
  assert.equal(srcInspection.sourceReads['docs/writing-guidance.md'].body, false, 'source-dir: withholds body credit');
  assert.ok(
    srcInspection.sourceReads['docs/writing-guidance.md'].evidence.some((entry) => entry.result === 'source-drift'),
    'source-dir: records source-drift evidence',
  );
  assert.match(
    srcInspection.checks.find((entry) => entry.id === 'sourceReads.docs/writing-guidance.md').detail,
    /source drift/,
    'source-dir: surfaces source drift in check detail',
  );
});

test('Copilot observed isolation requires the traced session log: a surviving sibling never stands in for a missing, mismatched or unsafe sessionId', () => {
  const attemptOf = (runDir) => path.join(runDir, 'attempts', 'crash', 'copilot', '001');
  // A fake Copilot launch whose trace names `initId` and `resultId` (undefined omits the field) and whose
  // session-state holds the sessions `write` creates.
  const tracedLaunch = (opts = {}) => {
    const initId = Object.hasOwn(opts, 'initId') ? opts.initId : 'sess-1';
    const resultId = Object.hasOwn(opts, 'resultId') ? opts.resultId : 'sess-1';
    const write = opts.write ?? ['sess-1'];
    return {
      out: quiet,
      spawn: (command, args, options) => {
        for (const id of write) writeValidCopilotSession(options.env.COPILOT_HOME, id);
        return {
          status: 0,
          signal: null,
          stdout: Buffer.from(
            [
              {
                type: 'session.start',
                data: { ...(initId === undefined ? {} : { sessionId: initId }), selectedModel: 'claude-sonnet-5.5' },
              },
              { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
              { type: 'result', ...(resultId === undefined ? {} : { sessionId: resultId }), exitCode: 0 },
            ]
              .map((line) => JSON.stringify(line))
              .join('\n'),
          ),
          stderr: Buffer.alloc(0),
        };
      },
    };
  };
  const launch = (label, options) => {
    const runDir = path.join(scratch, 'runs', `copilot-traced-session-${label}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      tracedLaunch(options),
    );
    return { runDir, record };
  };
  const failsClosed = (record, label, pattern) => {
    assert.equal(record.status, 'diagnostic-only', `${label}: diagnostic-only`);
    const obs = record.observedIsolation;
    assert.equal(obs.certificationEligible, false, `${label}: certificationEligible false`);
    assert.ok(
      obs.ineligibleReasons.some((reason) => pattern.test(reason)),
      `${label}: a reason names the traced session (${obs.ineligibleReasons.join(' | ')})`,
    );
  };

  // The control: the traced session and a sibling both carry valid logs.
  const control = launch('control', { write: ['sess-1', 'sess-2'] });
  assert.equal(control.record.status, 'behavioral', 'the traced session log and a valid sibling stay behavioral');

  failsClosed(launch('sibling-only', { write: ['sess-2'] }).record, 'only a sibling log survives', /sess-1/);
  failsClosed(
    launch('mismatched', { resultId: 'sess-2', write: ['sess-1', 'sess-2'] }).record,
    'init and result name different sessions',
    /sessionId/,
  );
  failsClosed(launch('result-missing', { resultId: undefined }).record, 'result carries no sessionId', /sessionId/);
  failsClosed(launch('init-missing', { initId: undefined }).record, 'session.start carries no sessionId', /sessionId/);
  failsClosed(
    launch('unsafe', { initId: '../sess-1', resultId: '../sess-1', write: ['sess-1'] }).record,
    'a traversing sessionId',
    /sessionId/,
  );

  // Deleting the traced session's directory after the run fails closed on reinspection even though the sibling survives.
  fs.rmSync(path.join(attemptOf(control.runDir), 'copilot-home', 'session-state', 'sess-1'), {
    recursive: true,
    force: true,
  });
  reinspectRun({ runDir: control.runDir, out: quiet });
  const reinspected = readJson(path.join(attemptOf(control.runDir), 'attempt.json'));
  failsClosed(reinspected, 'traced session deleted before reinspection', /sess-1/);
});

test('Copilot observeIsolation anchors copilot-home inside attemptDir and settings.json inside copilot-home', () => {
  const attemptOf = (runDir) => path.join(runDir, 'attempts', 'crash', 'copilot', '001');

  // (1) Symlinked copilot-home escaping attemptDir fails closed (sessionStateConfined: false, refuses settings & session-state).
  const extHome = path.join(scratch, 'external-copilot-home');
  fs.mkdirSync(extHome, { recursive: true });
  fs.writeFileSync(path.join(extHome, 'settings.json'), '{"disableAllHooks":true}\n');
  writeValidCopilotSession(extHome, 'sess-1');
  const homeRunDir = path.join(scratch, 'runs', 'copilot-escaping-home');
  const [homeRecord] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: homeRunDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply(
        (options) => {
          fs.rmSync(options.env.COPILOT_HOME, { recursive: true, force: true });
          fs.symlinkSync(extHome, options.env.COPILOT_HOME);
        },
        { writeSessionState: false },
      ).spawn,
    },
  );
  assert.equal(homeRecord.status, 'diagnostic-only', 'escaping copilot-home symlink is diagnostic-only');
  assert.equal(homeRecord.observedIsolation.certificationEligible, false, 'escaping copilot-home is ineligible');
  assert.equal(
    homeRecord.observedIsolation.sessionStateConfined,
    false,
    'escaping copilot-home sets sessionStateConfined false',
  );
  assert.equal(
    homeRecord.observedIsolation.sessionEventsObserved,
    false,
    'escaping copilot-home refuses session-state',
  );
  assert.equal(
    homeRecord.observedIsolation.hooksDisabledObserved,
    false,
    'escaping copilot-home refuses settings.json',
  );

  // (2) Symlinked settings.json escaping copilot-home fails closed.
  const extSettings = path.join(scratch, 'external-settings.json');
  fs.writeFileSync(extSettings, '{"disableAllHooks":true}\n');
  const settingsRunDir = path.join(scratch, 'runs', 'copilot-escaping-settings');
  const [settingsRecord] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: settingsRunDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const settingsPath = path.join(options.env.COPILOT_HOME, 'settings.json');
        fs.rmSync(settingsPath);
        fs.symlinkSync(extSettings, settingsPath);
      }).spawn,
    },
  );
  assert.equal(settingsRecord.status, 'diagnostic-only', 'escaping settings.json symlink is diagnostic-only');
  assert.equal(settingsRecord.observedIsolation.certificationEligible, false, 'escaping settings.json is ineligible');
  assert.equal(
    settingsRecord.observedIsolation.hooksDisabledObserved,
    false,
    'escaping settings.json refuses hooks observation',
  );

  // (3) command.isolation.copilotHome pointing externally is ignored in favor of copilotHomeFor(attemptDir).
  const extCommandDir = path.join(scratch, 'runs', 'copilot-external-command-home');
  executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: extCommandDir, cases: ['crash'] }),
    { out: quiet, spawn: copilotReply().spawn },
  );
  const cmdAttemptDir = attemptOf(extCommandDir);
  const commandFile = path.join(cmdAttemptDir, 'command.json');
  const cmd = readJson(commandFile);
  cmd.isolation.copilotHome = extHome;
  writeJson(commandFile, cmd);
  fs.rmSync(path.join(cmdAttemptDir, 'copilot-home'), { recursive: true, force: true });
  reinspectRun({ runDir: extCommandDir, out: quiet });
  const reinspected = readJson(path.join(cmdAttemptDir, 'attempt.json'));
  assert.equal(
    reinspected.status,
    'diagnostic-only',
    'external command.isolation.copilotHome cannot stand in for attempt copilot-home',
  );
  assert.equal(
    reinspected.observedIsolation.sessionStateConfined,
    false,
    'missing attempt copilot-home sets sessionStateConfined false',
  );

  // (4) In-attempt decoy command.isolation.copilotHome with real copilot-home missing fails closed.
  const decoyMissingDir = path.join(scratch, 'runs', 'copilot-decoy-home-missing');
  executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: decoyMissingDir, cases: ['crash'] }),
    { out: quiet, spawn: copilotReply().spawn },
  );
  const decoyMissingAttempt = attemptOf(decoyMissingDir);
  const decoyHome = path.join(decoyMissingAttempt, 'decoy-copilot-home');
  fs.mkdirSync(decoyHome, { recursive: true });
  fs.writeFileSync(path.join(decoyHome, 'settings.json'), '{"disableAllHooks":true}\n');
  writeValidCopilotSession(decoyHome, 'sess-1');
  const decoyMissingCmdFile = path.join(decoyMissingAttempt, 'command.json');
  const decoyMissingCmd = readJson(decoyMissingCmdFile);
  decoyMissingCmd.isolation.copilotHome = decoyHome;
  writeJson(decoyMissingCmdFile, decoyMissingCmd);
  fs.rmSync(path.join(decoyMissingAttempt, 'copilot-home'), { recursive: true, force: true });
  reinspectRun({ runDir: decoyMissingDir, out: quiet });
  const decoyMissingAfter = readJson(path.join(decoyMissingAttempt, 'attempt.json'));
  assert.equal(
    decoyMissingAfter.status,
    'diagnostic-only',
    'in-attempt decoy copilotHome cannot stand in for missing real copilot-home',
  );
  assert.equal(decoyMissingAfter.observedIsolation.certificationEligible, false);

  // (5) In-attempt decoy command.isolation.copilotHome with real copilot-home misconfigured fails closed.
  const decoyBadDir = path.join(scratch, 'runs', 'copilot-decoy-home-misconfigured');
  executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: decoyBadDir, cases: ['crash'] }),
    { out: quiet, spawn: copilotReply().spawn },
  );
  const decoyBadAttempt = attemptOf(decoyBadDir);
  const decoyBadHome = path.join(decoyBadAttempt, 'decoy-copilot-home');
  fs.mkdirSync(decoyBadHome, { recursive: true });
  fs.writeFileSync(path.join(decoyBadHome, 'settings.json'), '{"disableAllHooks":true}\n');
  writeValidCopilotSession(decoyBadHome, 'sess-1');
  const decoyBadCmdFile = path.join(decoyBadAttempt, 'command.json');
  const decoyBadCmd = readJson(decoyBadCmdFile);
  decoyBadCmd.isolation.copilotHome = decoyBadHome;
  writeJson(decoyBadCmdFile, decoyBadCmd);
  fs.writeFileSync(path.join(decoyBadAttempt, 'copilot-home', 'settings.json'), '{"disableAllHooks":false}\n');
  reinspectRun({ runDir: decoyBadDir, out: quiet });
  const decoyBadAfter = readJson(path.join(decoyBadAttempt, 'attempt.json'));
  assert.equal(
    decoyBadAfter.status,
    'diagnostic-only',
    'in-attempt decoy copilotHome cannot mask a misconfigured real copilot-home',
  );
  assert.equal(decoyBadAfter.observedIsolation.hooksDisabledObserved, false);
});

test('a --source-dir dry run never follows a symlink into node_modules or .git or a relative symlink out of the source, and launches with the grants it previewed', () => {
  const linkedSource = (label, makeLink) => {
    const dir = path.join(scratch, `source-dir-link-${label}`);
    fs.cpSync(source, dir, { recursive: true });
    makeLink(dir);
    return dir;
  };
  const withSkills = (dir) => {
    fs.mkdirSync(path.join(dir, 'skills', 'local'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'local', 'SKILL.md'), '# Local\n');
  };
  const preview = (dir) => createSourceLister({ kind: 'directory', dir, preview: true });

  // .github -> node_modules/copilot-config: excluded from the materialized source, so the preview must not see it.
  const intoNodeModules = linkedSource('node-modules', (dir) => {
    withSkills(path.join(dir, 'node_modules', 'copilot-config'));
    fs.symlinkSync('node_modules/copilot-config', path.join(dir, '.github'));
  });
  assert.equal(preview(intoNodeModules).exists('.github/skills'), false, 'preview: link into node_modules');
  assert.deepEqual(preview(intoNodeModules).listDirs('.github'), [], 'preview listing: link into node_modules');
  assert.equal(
    createSourceLister({ kind: 'directory', dir: intoNodeModules, preview: false }).exists('.github/skills'),
    true,
    'materialized observation is unchanged',
  );

  // .github -> .git/copilot-config: excluded the same way.
  const intoGit = linkedSource('git', (dir) => {
    withSkills(path.join(dir, '.git', 'copilot-config'));
    fs.symlinkSync('.git/copilot-config', path.join(dir, '.github'));
  });
  assert.equal(preview(intoGit).exists('.github/skills'), false, 'preview: link into .git');

  // .github -> ../outside-config: a relative link escaping the source counts as configuration present for narrowing,
  // while listDirs still never follows a symbolic link out of the source.
  const escaping = linkedSource('escaping', (dir) => {
    withSkills(path.join(path.dirname(dir), 'outside-config'));
    fs.symlinkSync('../outside-config', path.join(dir, '.github'));
  });
  assert.equal(preview(escaping).exists('.github/skills'), true, 'preview: relative link escaping the source narrows');
  assert.deepEqual(preview(escaping).listDirs('.github'), [], 'preview listing: relative link escaping the source');

  // An in-source relative link still resolves.
  const inSource = linkedSource('in-source', (dir) => {
    withSkills(path.join(dir, 'config'));
    fs.symlinkSync('config', path.join(dir, '.github'));
  });
  assert.equal(preview(inSource).exists('.github/skills'), true, 'preview: in-source relative link');
  assert.deepEqual(preview(inSource).listDirs('.github'), [], 'preview listing: a linked directory is never listed');

  // The dry run and the launch agree for the node_modules link: the run launches instead of refusing a changed source.
  const runDir = path.join(scratch, 'runs', 'copilot-dir-github-into-node-modules');
  const planned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { dir: intoNodeModules },
    runDir,
    cases: ['crash'],
  });
  const [record] = executeRun(planned, { out: quiet, spawn: copilotReply().spawn });
  assert.equal(record.status, 'behavioral', 'launch matches the previewed grants');
});

test('launch inspection fails closed with source-drift on digest-preserving malformed source-manifest.json entries', () => {
  const runDir = path.join(scratch, 'runs', 'launch-malformed-manifest-entry-shape');
  const planned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    runDir,
    cases: ['crash'],
  });
  const skillPath = path.join(runDir, 'source', 'skills', 'clarify-artifact', 'SKILL.md');
  const manifestPath = path.join(runDir, 'source-manifest.json');
  executeExpectingSourceStop(planned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const content = fs.readFileSync(skillPath, 'utf8');
      const recorded = readJson(manifestPath);
      const key = 'skills/clarify-artifact/SKILL.md';
      recorded.files[key] = { sha256: recorded.files[key].sha256, bytes: String(recorded.files[key].bytes) };
      writeJson(manifestPath, recorded);
      return {
        status: 0,
        signal: null,
        stdout: Buffer.from(
          [
            { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
            {
              type: 'assistant.message',
              data: {
                model: 'claude-sonnet-5.5',
                content: '',
                toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: skillPath } }],
              },
            },
            {
              type: 'tool.execution_start',
              data: { toolCallId: 't1', toolName: 'view', arguments: { path: skillPath } },
            },
            { type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content } } },
            { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
            { type: 'result', sessionId: 'sess-1', exitCode: 0 },
          ]
            .map((entry) => JSON.stringify(entry))
            .join('\n'),
        ),
        stderr: Buffer.alloc(0),
      };
    },
  });
  const inspection = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'inspection.json'));
  assert.equal(
    inspection.skillReads['clarify-artifact'].body,
    false,
    'digest-preserving string bytes withholds body credit',
  );
  assert.ok(
    inspection.skillReads['clarify-artifact'].evidence.some((entry) => entry.result === 'source-drift'),
    'digest-preserving string bytes records source-drift evidence',
  );
  assert.match(
    inspection.checks.find((entry) => entry.id === 'skillReads.clarify-artifact').detail,
    /source drift/,
    'digest-preserving string bytes surfaces source drift in check detail',
  );
});

test('Copilot observeIsolation excludes a confined real .session-operation-locks directory on launch and reinspection while rejecting linked, escaping, or events-bearing locks', () => {
  // Valid traced session beside a real, confined .session-operation-locks/<id>.lock directory.
  const okRunDir = path.join(scratch, 'runs', 'copilot-session-locks-ok');
  const [okRecord] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: okRunDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const locksDir = path.join(options.env.COPILOT_HOME, 'session-state', '.session-operation-locks');
        fs.mkdirSync(locksDir, { recursive: true });
        fs.writeFileSync(path.join(locksDir, 'sess-1.lock'), '');
      }).spawn,
    },
  );
  assert.equal(okRecord.status, 'behavioral', 'real confined .session-operation-locks stays behavioral on launch');
  assert.equal(okRecord.observedIsolation.certificationEligible, true);
  assert.deepEqual(okRecord.observedIsolation.ineligibleReasons, []);
  assert.equal(okRecord.observedIsolation.sessionEventsObserved, true);

  reinspectRun({ runDir: okRunDir, out: quiet });
  const reinspected = readJson(path.join(okRunDir, 'attempts', 'crash', 'copilot', '001', 'attempt.json'));
  assert.equal(
    reinspected.status,
    'behavioral',
    'real confined .session-operation-locks stays behavioral on reinspection',
  );
  assert.equal(reinspected.observedIsolation.certificationEligible, true);
  assert.deepEqual(reinspected.observedIsolation.ineligibleReasons, []);

  // Escaping symlink for .session-operation-locks must fail closed.
  const outsideLocks = path.join(scratch, 'outside-locks-dir');
  fs.mkdirSync(outsideLocks, { recursive: true });
  fs.writeFileSync(path.join(outsideLocks, 'sess-1.lock'), '');
  const escapingDir = path.join(scratch, 'runs', 'copilot-session-locks-escaping');
  const [escaping] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: escapingDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        fs.symlinkSync(
          outsideLocks,
          path.join(options.env.COPILOT_HOME, 'session-state', '.session-operation-locks'),
          'dir',
        );
      }).spawn,
    },
  );
  assert.equal(escaping.status, 'diagnostic-only', 'escaping .session-operation-locks symlink fails closed');
  assert.equal(escaping.observedIsolation.sessionStateConfined, false);

  // In-boundary symlink for .session-operation-locks must also fail closed (must be unlinked).
  const linkedDir = path.join(scratch, 'runs', 'copilot-session-locks-linked');
  const [linked] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: linkedDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        // The target sits inside the traced session, so only the link guard can fail this attempt.
        const realTarget = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1', 'locks-target');
        fs.mkdirSync(realTarget, { recursive: true });
        fs.writeFileSync(path.join(realTarget, 'sess-1.lock'), '');
        fs.symlinkSync(
          realTarget,
          path.join(options.env.COPILOT_HOME, 'session-state', '.session-operation-locks'),
          'dir',
        );
      }).spawn,
    },
  );
  assert.equal(linked.status, 'diagnostic-only', 'linked .session-operation-locks fails closed');
  assert.equal(
    linked.observedIsolation.sessionStateConfined,
    false,
    'a linked .session-operation-locks is not confined',
  );
  assert.ok(
    linked.observedIsolation.ineligibleReasons.some((reason) =>
      reason.includes('.session-operation-locks is a symbolic link'),
    ),
    'a linked .session-operation-locks is rejected as a symbolic link',
  );

  // A traced session that is itself named .session-operation-locks is never skipped as the lock directory.
  const tracedLocksDir = path.join(scratch, 'runs', 'copilot-session-locks-traced');
  const lockTrace = [
    { type: 'session.start', data: { sessionId: '.session-operation-locks', selectedModel: 'claude-sonnet-5.5' } },
    { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
    { type: 'result', sessionId: '.session-operation-locks', exitCode: 0 },
  ];
  const [tracedLocks] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: tracedLocksDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: (command, args, options) => {
        const locksDir = path.join(options.env.COPILOT_HOME, 'session-state', '.session-operation-locks');
        fs.mkdirSync(locksDir, { recursive: true });
        fs.writeFileSync(path.join(locksDir, 'sess-1.lock'), '');
        return {
          status: 0,
          signal: null,
          stdout: Buffer.from(lockTrace.map((line) => JSON.stringify(line)).join('\n')),
          stderr: Buffer.alloc(0),
        };
      },
    },
  );
  assert.equal(tracedLocks.status, 'diagnostic-only', 'a traced session named .session-operation-locks is checked');
  assert.ok(
    tracedLocks.observedIsolation.ineligibleReasons.some((reason) =>
      reason.includes('.session-operation-locks/events.jsonl is missing'),
    ),
    'the traced session named .session-operation-locks reports its missing log',
  );

  // A .session-operation-locks directory carrying an events.jsonl (or dangling events.jsonl link) is not skipped.
  const withEventsDir = path.join(scratch, 'runs', 'copilot-session-locks-with-events');
  const [withEvents] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: withEventsDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const locksDir = path.join(options.env.COPILOT_HOME, 'session-state', '.session-operation-locks');
        fs.mkdirSync(locksDir, { recursive: true });
        fs.writeFileSync(path.join(locksDir, 'events.jsonl'), 'not valid json\n');
      }).spawn,
    },
  );
  assert.equal(
    withEvents.status,
    'diagnostic-only',
    '.session-operation-locks with events.jsonl is inspected and fails closed',
  );

  const danglingEventsDir = path.join(scratch, 'runs', 'copilot-session-locks-dangling-events');
  const [danglingEvents] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: danglingEventsDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const locksDir = path.join(options.env.COPILOT_HOME, 'session-state', '.session-operation-locks');
        fs.mkdirSync(locksDir, { recursive: true });
        fs.symlinkSync(path.join(locksDir, 'missing.jsonl'), path.join(locksDir, 'events.jsonl'));
      }).spawn,
    },
  );
  assert.equal(
    danglingEvents.status,
    'diagnostic-only',
    '.session-operation-locks with dangling events.jsonl link is not skipped',
  );
});

test("Copilot observed isolation requires the traced session's own log: linked, copied, missing-start and mismatched logs are diagnostic-only", () => {
  const start = (sessionId) => JSON.stringify({ type: 'session.start', data: { sessionId } });
  const writeLog = (home, dir, text) => {
    const sessionDir = path.join(home, 'session-state', dir);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), text);
    return sessionDir;
  };
  const scenarios = [
    {
      label: 'linked traced session directory',
      confined: false,
      after: (home) => {
        writeLog(home, 'sibling', `${start('sibling')}\n`);
        fs.symlinkSync(path.join(home, 'session-state', 'sibling'), path.join(home, 'session-state', 'sess-1'), 'dir');
      },
    },
    {
      label: 'linked traced events.jsonl',
      confined: false,
      after: (home) => {
        // The link stays inside the traced session and its target names the traced session,
        // so only the rule against linked logs can fail this scenario.
        const sessionDir = path.join(home, 'session-state', 'sess-1');
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(path.join(sessionDir, 'real-events.jsonl'), `${start('sess-1')}\n`);
        fs.symlinkSync(path.join(sessionDir, 'real-events.jsonl'), path.join(sessionDir, 'events.jsonl'));
      },
    },
    {
      label: 'copied sibling log',
      after: (home) => {
        writeLog(home, 'sibling', `${start('sibling')}\n`);
        writeLog(home, 'sess-1', `${start('sibling')}\n`);
      },
    },
    {
      label: 'traced log without session.start',
      after: (home) => writeLog(home, 'sess-1', `${JSON.stringify({ type: 'session.info', data: {} })}\n`),
    },
    {
      label: 'traced log with a conflicting second session.start',
      after: (home) => writeLog(home, 'sess-1', `${start('sess-1')}\n${start('sess-9')}\n`),
    },
    {
      label: 'sibling log claiming the traced session',
      after: (home) => {
        writeLog(home, 'sess-1', `${start('sess-1')}\n`);
        writeLog(home, 'sess-2', `${start('sess-1')}\n`);
      },
    },
    {
      label: 'sibling log naming another session',
      after: (home) => {
        writeLog(home, 'sess-1', `${start('sess-1')}\n`);
        writeLog(home, 'sess-2', `${start('sess-3')}\n`);
      },
    },
  ];
  for (const scenario of scenarios) {
    const runDir = path.join(scratch, 'runs', `copilot-session-owner-${scenario.label.replace(/\s+/g, '-')}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply((options) => scenario.after(options.env.COPILOT_HOME), { writeSessionState: false }).spawn,
      },
    );
    assert.equal(record.status, 'diagnostic-only', `${scenario.label}: must fail closed as diagnostic-only`);
    assert.equal(record.observedIsolation.certificationEligible, false, `${scenario.label}: never eligible`);
    assert.ok(record.observedIsolation.ineligibleReasons.length > 0, `${scenario.label}: explicit reasons`);
    if (scenario.confined === false)
      assert.equal(record.observedIsolation.sessionStateConfined, false, `${scenario.label}: a link is not confined`);
  }

  // Control: a traced log and a sibling log that each name their own session stay behavioral.
  const okDir = path.join(scratch, 'runs', 'copilot-session-owner-ok');
  const [ok] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: okDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply(
        (options) => {
          writeLog(options.env.COPILOT_HOME, 'sess-1', `${start('sess-1')}\n`);
          writeLog(options.env.COPILOT_HOME, 'sess-2', `${start('sess-2')}\n`);
        },
        { writeSessionState: false },
      ).spawn,
    },
  );
  assert.equal(ok.status, 'behavioral', 'logs naming their own sessions stay behavioral');
  assert.deepEqual(ok.observedIsolation.ineligibleReasons, []);
});

test('a Copilot trace with mistyped consumed tool arguments or session.error fields is retained as a transport failure rather than aborting the run', () => {
  const hostile = { toString: null };
  const traces = {
    'mistyped bash command': [
      { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
      {
        type: 'assistant.message',
        data: { model: 'claude-sonnet-5.5', content: '', toolRequests: [{ toolCallId: 't1', name: 'bash' }] },
      },
      { type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'bash', arguments: { command: hostile } } },
      { type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'ok' } } },
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
      { type: 'result', sessionId: 'sess-1', exitCode: 0 },
    ],
    'mistyped session.error message': [
      { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
      { type: 'session.error', data: { message: hostile, errorType: hostile } },
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
      { type: 'result', sessionId: 'sess-1', exitCode: 0 },
    ],
  };
  for (const [label, lines] of Object.entries(traces)) {
    const runDir = path.join(scratch, 'runs', `copilot-mistyped-${label.replace(/\s+/g, '-')}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: (command, args, options) => {
          writeValidCopilotSession(options.env.COPILOT_HOME);
          return {
            status: 0,
            signal: null,
            stdout: Buffer.from(lines.map((line) => JSON.stringify(line)).join('\n')),
            stderr: Buffer.alloc(0),
          };
        },
      },
    );
    const attemptDir = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
    assert.equal(record.status, 'transport-failure', `${label}: retained as a transport failure`);
    assert.equal(readJson(path.join(attemptDir, 'attempt.json')).status, 'transport-failure', `${label}: attempt.json`);
    assert.ok(fs.existsSync(path.join(attemptDir, 'inspection.json')), `${label}: inspection.json is written`);
    assert.ok(
      readJson(path.join(attemptDir, 'inspection.json')).engineErrors.some((error) =>
        /wrong type|is not a string/.test(error),
      ),
      `${label}: the integrity error is recorded`,
    );
  }
});

test('launch inspection fails closed with source-drift when two manifest entries are folded into one NUL-bearing key with the same digest', () => {
  const runDir = path.join(scratch, 'runs', 'launch-manifest-nul-key');
  const planned = plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] });
  const skillKey = 'skills/clarify-artifact/SKILL.md';
  const skillPath = path.join(runDir, 'source', ...skillKey.split('/'));
  const manifestPath = path.join(runDir, 'source-manifest.json');
  let folded = null;
  executeExpectingSourceStop(planned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const content = fs.readFileSync(skillPath, 'utf8');
      const recorded = readJson(manifestPath);
      // Fold two adjacent file entries other than the read skill into one key carrying NUL; the
      // digest framing makes the folded map hash exactly like the recorded one.
      const keys = Object.keys(recorded.files).sort();
      const index = keys.findIndex(
        (key, i) =>
          i + 1 < keys.length &&
          ![key, keys[i + 1]].includes(skillKey) &&
          recorded.files[key].sha256 !== undefined &&
          recorded.files[keys[i + 1]].sha256 !== undefined,
      );
      const [first, second] = [keys[index], keys[index + 1]];
      const files = { ...recorded.files };
      const { sha256, bytes } = files[first];
      delete files[first];
      files[`${first}\0${sha256}\0${bytes}\n${second}`] = files[second];
      delete files[second];
      folded = digestOfManifest(files) === digestOfManifest(recorded.files);
      writeJson(manifestPath, { ...recorded, files });
      const lines = [
        { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
        {
          type: 'assistant.message',
          data: { model: 'claude-sonnet-5.5', content: '', toolRequests: [{ toolCallId: 't1', name: 'view' }] },
        },
        { type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'view', arguments: { path: skillPath } } },
        { type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content } } },
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', sessionId: 'sess-1', exitCode: 0 },
      ];
      return {
        status: 0,
        signal: null,
        stdout: Buffer.from(lines.map((entry) => JSON.stringify(entry)).join('\n')),
        stderr: Buffer.alloc(0),
      };
    },
  });
  assert.equal(folded, true, 'the folded manifest keeps the recorded digest');
  const inspection = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'inspection.json'));
  assert.equal(inspection.skillReads['clarify-artifact'].body, false, 'a folded manifest withholds body credit');
  assert.ok(
    inspection.skillReads['clarify-artifact'].evidence.some((entry) => entry.result === 'source-drift'),
    'a folded manifest records source-drift evidence',
  );
});

test('directory preview and pinned Git-tree preview agree with launch on absolute symlinks and parent segments through directory links', () => {
  const commitTree = (repo) => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false'];
    git(['init', '-q', '-b', 'main'], repo);
    git([...identity, 'add', '-A'], repo);
    git([...identity, 'commit', '-q', '-m', 'base'], repo);
    return git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim();
  };

  // (1) Directory preview: .github/skills -> bridge/../real-skills where bridge -> <ext>/jump -> deep/sub.
  // <ext>/real-skills exists (lexical decoy), but <ext>/deep/real-skills does not.
  const extJump = path.join(scratch, 'ext-jump-preview');
  fs.mkdirSync(path.join(extJump, 'deep', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(extJump, 'real-skills'), { recursive: true });
  fs.symlinkSync('deep/sub', path.join(extJump, 'jump'));

  const dirSrc = path.join(scratch, 'source-dir-abs-jump-dotdot');
  fs.cpSync(source, dirSrc, { recursive: true });
  fs.mkdirSync(path.join(dirSrc, '.github'), { recursive: true });
  fs.symlinkSync(path.join(extJump, 'jump'), path.join(dirSrc, '.github', 'bridge'));
  fs.symlinkSync('bridge/../real-skills', path.join(dirSrc, '.github', 'skills'));

  // Windows resolves parent segments lexically before traversing a directory link.
  const throughJump = fs.existsSync(path.join(extJump, 'jump') + '/../real-skills');
  const dirPreview = createSourceLister({ kind: 'directory', dir: dirSrc, preview: true });
  assert.equal(
    dirPreview.exists('.github/skills'),
    throughJump,
    'directory preview does not simplify .. before resolving an absolute directory link',
  );
  const dirRun = path.join(scratch, 'runs', 'copilot-dir-abs-jump-dotdot');
  const dirPlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { dir: dirSrc },
    runDir: dirRun,
    cases: ['crash'],
  });
  const [dirRecord] = executeRun(dirPlanned, { out: quiet, spawn: copilotReply().spawn });
  assert.equal(dirRecord.status, 'behavioral', 'directory launch matches preview across absolute link + ..');

  // (2) Pinned Git-tree preview: .github -> <absolute host dir carrying skills/> must narrow just like launch.
  const extTrusted = path.join(scratch, 'ext-tree-abs-trusted');
  fs.mkdirSync(path.join(extTrusted, 'skills', 'local'), { recursive: true });
  fs.writeFileSync(path.join(extTrusted, 'skills', 'local', 'SKILL.md'), '# Local\n');

  const treeRepo = path.join(scratch, 'source-tree-abs-link');
  fs.cpSync(source, treeRepo, { recursive: true });
  fs.symlinkSync(extTrusted, path.join(treeRepo, '.github'));
  const treeId = commitTree(treeRepo);

  const treePreview = createSourceLister({ kind: 'tree', repo: treeRepo, tree: treeId });
  assert.equal(
    treePreview.exists('.github/skills'),
    true,
    'Git-tree preview checks absolute symlink targets on the host filesystem',
  );
  const treeRun = path.join(scratch, 'runs', 'copilot-tree-abs-link');
  const treePlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    source: { repo: treeRepo, tree: treeId },
    runDir: treeRun,
    cases: ['crash'],
  });
  const [treeRecord] = executeRun(treePlanned, { out: quiet, spawn: copilotReply().spawn });
  assert.equal(treeRecord.status, 'behavioral', 'pinned Git-tree launch matches preview for absolute symlink');

  // (3) Pinned Git-tree preview also preserves .. after an absolute directory link.
  const treeJumpRepo = path.join(scratch, 'source-tree-abs-jump-dotdot');
  fs.cpSync(source, treeJumpRepo, { recursive: true });
  fs.mkdirSync(path.join(treeJumpRepo, '.github'), { recursive: true });
  fs.symlinkSync(path.join(extJump, 'jump'), path.join(treeJumpRepo, '.github', 'bridge'));
  fs.symlinkSync('bridge/../real-skills', path.join(treeJumpRepo, '.github', 'skills'));
  const treeJumpId = commitTree(treeJumpRepo);
  assert.equal(
    createSourceLister({ kind: 'tree', repo: treeJumpRepo, tree: treeJumpId }).exists('.github/skills'),
    throughJump,
    'Git-tree preview preserves .. after an absolute directory link',
  );
});

test('a Copilot trace with a non-coercible or inherited toolName is retained without aborting the run', () => {
  const malformedDir = path.join(scratch, 'runs', 'copilot-malformed-toolname-object');
  const malformedPlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    runDir: malformedDir,
    cases: ['crash'],
  });
  const [malformedRecord] = executeRun(malformedPlanned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const lines = [
        { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
        {
          type: 'tool.execution_start',
          data: { toolCallId: 't1', toolName: { toString: null }, arguments: { path: '/w/a.md' } },
        },
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', sessionId: 'sess-1', exitCode: 0 },
      ];
      return {
        status: 0,
        signal: null,
        stdout: Buffer.from(lines.map((entry) => JSON.stringify(entry)).join('\n')),
        stderr: Buffer.alloc(0),
      };
    },
  });
  assert.equal(malformedRecord.status, 'transport-failure', 'non-coercible toolName is a transport-failure');
  assert.ok(
    fs.existsSync(path.join(malformedDir, 'attempts', 'crash', 'copilot', '001', 'trace.jsonl')),
    'trace.jsonl is retained for malformed toolName',
  );

  const inheritedDir = path.join(scratch, 'runs', 'copilot-inherited-toolname');
  const inheritedPlanned = plan({
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'low',
    runDir: inheritedDir,
    cases: ['crash'],
  });
  const [inheritedRecord] = executeRun(inheritedPlanned, {
    out: quiet,
    spawn: (command, args, options) => {
      writeValidCopilotSession(options.env.COPILOT_HOME);
      const lines = [
        { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
        {
          type: 'assistant.message',
          data: { model: 'claude-sonnet-5.5', content: '', toolRequests: [{ toolCallId: 't1', name: 'toString' }] },
        },
        { type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'toString', arguments: { x: 1 } } },
        { type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'ok' } } },
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', sessionId: 'sess-1', exitCode: 0 },
      ];
      return {
        status: 0,
        signal: null,
        stdout: Buffer.from(lines.map((entry) => JSON.stringify(entry)).join('\n')),
        stderr: Buffer.alloc(0),
      };
    },
  });
  assert.equal(inheritedRecord.status, 'behavioral', 'inherited toolName toString completes cleanly without throwing');
  assert.ok(
    fs.existsSync(path.join(inheritedDir, 'attempts', 'crash', 'copilot', '001', 'trace.jsonl')),
    'trace.jsonl is retained for inherited toolName',
  );
});

test('Copilot observeIsolation rejects malformed skill.invoked fields without built-in exemption while keeping absent and null path controls valid', () => {
  const rejected = [
    { label: 'object-path', data: { name: 'pr-stack', source: 'builtin', path: {} }, field: /path/ },
    { label: 'empty-path', data: { name: 'pr-stack', source: 'builtin', path: '' }, field: /path/ },
    { label: 'non-string-name', data: { name: 123, source: 'builtin' }, field: /name/ },
    { label: 'empty-name', data: { name: '', source: 'builtin' }, field: /name/ },
    { label: 'non-string-source', data: { name: 'pr-stack', source: ['builtin'] }, field: /source/ },
  ];
  for (const scenario of rejected) {
    const runDir = path.join(scratch, 'runs', `copilot-skill-malformed-${scenario.label}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply((options) => {
          writeValidCopilotSession(
            options.env.COPILOT_HOME,
            'sess-1',
            `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data: scenario.data })}\n`,
          );
        }).spawn,
      },
    );
    assert.equal(record.status, 'diagnostic-only', `${scenario.label}: must be diagnostic-only`);
    assert.equal(
      record.observedIsolation.loadedSkills[0]?.builtinExempt,
      false,
      `${scenario.label}: must not receive built-in exemption`,
    );
    assert.ok(
      record.observedIsolation.ineligibleReasons.some((reason) => scenario.field.test(reason)),
      `${scenario.label}: must name the malformed field in ineligibleReasons`,
    );
  }

  for (const [label, data] of [
    ['absent-path', { name: 'pr-stack', source: 'builtin' }],
    ['null-path', { name: 'pr-stack', source: 'builtin', path: null }],
  ]) {
    const runDir = path.join(scratch, 'runs', `copilot-skill-valid-${label}`);
    const [ok] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply((options) => {
          writeValidCopilotSession(
            options.env.COPILOT_HOME,
            'sess-1',
            `${JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } })}\n${JSON.stringify({ type: 'skill.invoked', data })}\n`,
          );
        }).spawn,
      },
    );
    assert.equal(ok.status, 'behavioral', `${label}: valid built-in control remains behavioral`);
    assert.equal(ok.observedIsolation.loadedSkills[0]?.builtinExempt, true, `${label}: valid built-in is exempted`);
  }
});

test('directory preview, Git-tree preview, and launch agree on fixed ASCII case variants for trusted configuration, link targets, and .GitHub exclusion', () => {
  const commitTree = (repo) => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false'];
    git(['init', '-q', '-b', 'main'], repo);
    git([...identity, 'add', '-A'], repo);
    git([...identity, 'commit', '-q', '-m', 'base'], repo);
    return git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim();
  };

  const cases = [
    {
      label: 'github-Skills',
      setup: (dir) => {
        fs.mkdirSync(path.join(dir, '.github', 'Skills', 'local'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.github', 'Skills', 'local', 'SKILL.md'), '# Local\n');
      },
    },
    {
      label: 'GitHub-skills',
      setup: (dir) => {
        fs.mkdirSync(path.join(dir, '.GitHub', 'skills', 'local'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.GitHub', 'skills', 'local', 'SKILL.md'), '# Local\n');
      },
    },
    {
      label: 'case-variant-link-target',
      setup: (dir) => {
        fs.mkdirSync(path.join(dir, 'Config', 'Skills', 'local'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'Config', 'Skills', 'local', 'SKILL.md'), '# Local\n');
        fs.mkdirSync(path.join(dir, '.GitHub'), { recursive: true });
        fs.symlinkSync('../config/skills', path.join(dir, '.GitHub', 'Skills'));
      },
    },
  ];

  // Labels differ only in case, so each scenario's directories also carry its index to stay distinct on
  // case-insensitive hosts.
  for (const [index, scenario] of cases.entries()) {
    const src = path.join(scratch, `case-variant-${index}-${scenario.label}`);
    fs.cpSync(source, src, { recursive: true });
    scenario.setup(src);
    const treeId = commitTree(src);

    const dirLister = createSourceLister({ kind: 'directory', dir: src, preview: true });
    const treeLister = createSourceLister({ kind: 'tree', repo: src, tree: treeId });
    assert.equal(dirLister.exists('.github/skills'), true, `${scenario.label}: directory preview sees trusted config`);
    assert.equal(treeLister.exists('.github/skills'), true, `${scenario.label}: Git-tree preview sees trusted config`);

    for (const [mode, sourceSpec] of [
      ['dir', { dir: src }],
      ['tree', { repo: src, tree: treeId }],
    ]) {
      const runDir = path.join(scratch, 'runs', `case-${index}-${scenario.label}-${mode}`);
      const planned = plan({
        engine: 'copilot',
        model: 'claude-sonnet-5.5',
        effort: 'low',
        source: sourceSpec,
        runDir,
        cases: ['crash'],
      });
      const [record] = executeRun(planned, { out: quiet, spawn: copilotReply().spawn });
      assert.equal(record.status, 'behavioral', `${scenario.label} (${mode}): preview and launch agree`);
      const command = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'command.json'));
      assert.equal(command.isolation.addDirMode, 'narrowed', `${scenario.label} (${mode}): grants are narrowed`);
      assert.equal(
        command.isolation.addDirGrants.some((granted) => path.basename(granted).toLowerCase() === '.github'),
        false,
        `${scenario.label} (${mode}): .github case variants are excluded from narrowed grants`,
      );
    }
  }
});

test('Copilot observeIsolation checks a real confined dot-named session-state sibling other than the lock directory as a session, so a missing log is diagnostic-only', () => {
  const runDir = path.join(scratch, 'runs', 'copilot-session-other-sibling');
  const [record] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const other = path.join(options.env.COPILOT_HOME, 'session-state', '.session-other');
        fs.mkdirSync(other, { recursive: true });
        fs.writeFileSync(path.join(other, 'sess-1.lock'), '');
      }).spawn,
    },
  );
  assert.equal(record.status, 'diagnostic-only', '.session-other without events.jsonl is diagnostic-only');
  assert.equal(record.observedIsolation.certificationEligible, false);
  assert.ok(
    record.observedIsolation.ineligibleReasons.some(
      (reason) => /\.session-other/.test(reason) && /events\.jsonl/.test(reason),
    ),
    'the missing log of .session-other is named',
  );
});

test('directory preview, Git-tree preview, and launch treat a relative trusted-configuration link escaping the source as present and narrow alike, while a dangling in-source link stays absent', () => {
  const commitTree = (repo) => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false'];
    git(['init', '-q', '-b', 'main'], repo);
    git([...identity, 'add', '-A'], repo);
    git([...identity, 'commit', '-q', '-m', 'base'], repo);
    return git(['rev-parse', 'HEAD^{tree}'], repo).toString('utf8').trim();
  };
  // After materialization `.github/skills` -> `../../suites` reaches the run's suites and `../..` the run directory;
  // in the preview the same text points above the source, whether or not anything is there.
  for (const [label, target, present] of [
    ['escape-suites', '../../suites', true],
    ['escape-run-dir', '../..', true],
    ['dangling-in-source', '../missing-config', false],
  ]) {
    const src = path.join(scratch, `relative-escape-${label}`);
    fs.cpSync(source, src, { recursive: true });
    fs.mkdirSync(path.join(src, '.github'), { recursive: true });
    fs.symlinkSync(target, path.join(src, '.github', 'skills'));
    const treeId = commitTree(src);

    const dirPreview = createSourceLister({ kind: 'directory', dir: src, preview: true });
    const treePreview = createSourceLister({ kind: 'tree', repo: src, tree: treeId });
    assert.equal(dirPreview.exists('.github/skills'), present, `${label}: directory preview`);
    assert.equal(treePreview.exists('.github/skills'), present, `${label}: Git-tree preview`);

    for (const [mode, sourceSpec] of [
      ['dir', { dir: src }],
      ['tree', { repo: src, tree: treeId }],
    ]) {
      const runDir = path.join(scratch, 'runs', `relative-escape-${label}-${mode}`);
      const planned = plan({
        engine: 'copilot',
        model: 'claude-sonnet-5.5',
        effort: 'low',
        source: sourceSpec,
        runDir,
        cases: ['crash'],
      });
      const [record] = executeRun(planned, { out: quiet, spawn: copilotReply().spawn });
      assert.equal(record.status, 'behavioral', `${label} (${mode}): preview and launch agree`);
      const command = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'command.json'));
      assert.equal(
        command.isolation.addDirMode,
        present ? 'narrowed' : 'source-root',
        `${label} (${mode}): grant mode`,
      );
    }
  }
});

test('Copilot observeIsolation accepts valid session log events carrying a top-level "unparsed" field while rejecting malformed and non-object lines', () => {
  const validRunDir = path.join(scratch, 'runs', 'copilot-session-unparsed-valid');
  const [validRecord] = executeRun(
    plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: validRunDir, cases: ['crash'] }),
    {
      out: quiet,
      spawn: copilotReply((options) => {
        const eventsFile = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1', 'events.jsonl');
        fs.appendFileSync(
          eventsFile,
          `${JSON.stringify({ type: 'custom.note', unparsed: 'valid-additive-field', data: {} })}\n`,
        );
      }).spawn,
    },
  );
  assert.equal(validRecord.status, 'behavioral', 'valid top-level "unparsed" field in session log stays behavioral');
  assert.equal(validRecord.observedIsolation.certificationEligible, true);
  assert.deepEqual(validRecord.observedIsolation.ineligibleReasons, []);

  for (const [label, badLine] of [
    ['malformed', '{bad'],
    ['non-object', '42'],
  ]) {
    const badRunDir = path.join(scratch, 'runs', `copilot-session-unparsed-${label}`);
    const [badRecord] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir: badRunDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply((options) => {
          const eventsFile = path.join(options.env.COPILOT_HOME, 'session-state', 'sess-1', 'events.jsonl');
          fs.appendFileSync(eventsFile, `${badLine}\n`);
        }).spawn,
      },
    );
    assert.equal(badRecord.status, 'diagnostic-only', `${label} session log line is diagnostic-only`);
    assert.equal(badRecord.observedIsolation.certificationEligible, false);
    assert.ok(
      badRecord.observedIsolation.ineligibleReasons.some((reason) => /is not a JSON object/.test(reason)),
      `${label} session log line reports non-object/unparsable record`,
    );
  }
});

test('listDirs lists only real child directories of an exact real directory, never through a link, alike in directory preview, materialized directory and Git-tree modes', () => {
  const src = path.join(scratch, 'list-dirs-parity');
  fs.mkdirSync(path.join(src, 'real', 'sub', 'deeper'), { recursive: true });
  fs.writeFileSync(path.join(src, 'real', 'sub', 'deeper', 'keep.txt'), 'keep\n');
  fs.writeFileSync(path.join(src, 'real', 'file.txt'), 'file\n');
  fs.symlinkSync('real', path.join(src, 'alias'));
  fs.symlinkSync(path.join(src, 'real'), path.join(src, 'alias-absolute'));
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false'];
  git(['init', '-q', '-b', 'main'], src);
  git([...identity, 'add', '-A'], src);
  git([...identity, 'commit', '-q', '-m', 'base'], src);
  const treeId = git(['rev-parse', 'HEAD^{tree}'], src).toString('utf8').trim();

  const listers = {
    'directory preview': createSourceLister({ kind: 'directory', dir: src, preview: true }),
    'materialized directory': createSourceLister({ kind: 'directory', dir: src, preview: false }),
    'Git tree': createSourceLister({ kind: 'tree', repo: src, tree: treeId }),
  };
  const list = (lister, relative) => {
    try {
      return lister.listDirs(relative);
    } catch (error) {
      return `threw ${error.code ?? error.message}`;
    }
  };
  for (const [mode, lister] of Object.entries(listers)) {
    assert.deepEqual(list(lister, 'real'), ['sub'], `${mode}: a real directory lists its real children`);
    assert.deepEqual(list(lister, 'real/sub'), ['deeper'], `${mode}: a nested real directory`);
    assert.ok(!list(lister, '').includes('alias'), `${mode}: the root never lists a link`);
    for (const relative of [
      'alias',
      'alias-absolute',
      'alias/sub',
      'missing',
      'real/file.txt',
      'real/..',
      '../real',
      'Real',
      'REAL',
      'real/Sub',
      'Real/sub',
    ]) {
      assert.deepEqual(list(lister, relative), [], `${mode}: listDirs(${JSON.stringify(relative)}) is empty`);
    }
  }
});

test('narrowed sourceGrants reads each visited directory once per lister instance on a wide source while fresh listers observe later changes', () => {
  const wide = path.join(scratch, 'wide-source-grants');
  fs.mkdirSync(path.join(wide, '.github', 'skills', 'local'), { recursive: true });
  const expectedNames = [];
  for (let i = 0; i < 50; i += 1) {
    const name = `dir-${String(i).padStart(2, '0')}`;
    expectedNames.push(name);
    fs.mkdirSync(path.join(wide, name), { recursive: true });
  }
  const spy = mock.method(fs, 'readdirSync');
  try {
    const grants = sourceGrants(wide);
    const rootReads = spy.mock.calls.filter((call) => call.arguments[0] === wide).length;
    assert.equal(grants.mode, 'narrowed');
    assert.equal(grants.trustedConfigPresent, true);
    assert.deepEqual(
      grants.dirs,
      expectedNames.map((name) => path.join(wide, name)),
    );
    assert.ok(rootReads <= 2, `expected bounded root readdirSync calls (<= 2), got ${rootReads}`);
  } finally {
    spy.mock.restore();
  }

  // Nested narrowing: every child and grandchild carries trusted configuration,
  // so each is visited and listed. One lister reads each directory a bounded
  // number of times (its case-folded index, its listing and its exact names),
  // however many descendants resolve through it.
  const nested = path.join(scratch, 'wide-source-nested-grants');
  fs.mkdirSync(path.join(nested, '.github', 'skills', 'local'), { recursive: true });
  const childNames = [];
  const expectedLeaves = [];
  for (let i = 0; i < 20; i += 1) {
    const child = `dir-${String(i).padStart(2, '0')}`;
    childNames.push(child);
    fs.mkdirSync(path.join(nested, child, '.github', 'skills', 'local'), { recursive: true });
    for (let j = 0; j < 5; j += 1) {
      const grandchild = `sub-${j}`;
      fs.mkdirSync(path.join(nested, child, grandchild, '.github', 'skills', 'local'), { recursive: true });
      fs.mkdirSync(path.join(nested, child, grandchild, 'work'), { recursive: true });
      expectedLeaves.push(path.join(nested, child, grandchild, 'work'));
    }
  }
  // A link to a child is listed by its parent's names but is never a real directory.
  fs.symlinkSync(path.join(nested, 'dir-00'), path.join(nested, 'link-00'));
  const nestedLister = createSourceLister({ kind: 'directory', dir: nested });
  const nestedSpy = mock.method(fs, 'readdirSync');
  try {
    const grants = sourceGrants(nested, nestedLister);
    const reads = (dir) => nestedSpy.mock.calls.filter((call) => call.arguments[0] === dir).length;
    assert.equal(grants.mode, 'narrowed');
    assert.deepEqual(grants.dirs, expectedLeaves.sort());
    const rootReads = reads(nested);
    assert.ok(
      rootReads <= 3,
      `expected bounded root readdirSync calls during nested narrowing (<= 3), got ${rootReads}`,
    );
    for (const child of childNames) {
      const childReads = reads(path.join(nested, child));
      assert.ok(childReads <= 3, `expected bounded readdirSync calls for ${child} (<= 3), got ${childReads}`);
    }
  } finally {
    nestedSpy.mock.restore();
  }
  // The same lister, after caching parent names, still matches exact case and refuses links.
  assert.deepEqual(nestedLister.listDirs('dir-00'), ['.github', 'sub-0', 'sub-1', 'sub-2', 'sub-3', 'sub-4']);
  assert.deepEqual(nestedLister.listDirs('DIR-00'), [], 'a case variant of a cached name is not an exact entry');
  assert.deepEqual(
    nestedLister.listDirs('dir-00/SUB-0'),
    [],
    'a case variant below a cached parent is not an exact entry',
  );
  assert.deepEqual(nestedLister.listDirs('link-00'), [], 'a cached link name is never listed as a directory');

  // Fresh lister instances stay independent so later changes are observed without stale caching.
  const freshDir = path.join(scratch, 'wide-source-freshness');
  fs.mkdirSync(path.join(freshDir, 'alpha'), { recursive: true });
  const before = createSourceLister({ kind: 'directory', dir: freshDir });
  assert.equal(before.exists('.github/skills'), false);
  fs.mkdirSync(path.join(freshDir, '.github', 'skills'), { recursive: true });
  assert.equal(
    createSourceLister({ kind: 'directory', dir: freshDir }).exists('.github/skills'),
    true,
    'a new lister instance observes changes made after an earlier lister',
  );
});

test('case-folded trusted-configuration lookup in a Git tree finishes promptly on link cycles and growing paths, narrowing when its overall work limit leaves paths unchecked, while real and multi-hop variants resolve', () => {
  const materializeModule = new URL('../lib/materialize.mjs', import.meta.url).href;
  // Builds a tree from blobs and links in the index alone, so `.github` and `.GitHub` coexist on any host.
  const treeOf = (label, entries) => {
    const repo = path.join(scratch, `folded-lookup-${label}`);
    fs.mkdirSync(repo, { recursive: true });
    git(['init', '-q', '-b', 'main'], repo);
    for (const [entryPath, { link, file }] of Object.entries(entries)) {
      const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: link ?? file })
        .stdout.toString('utf8')
        .trim();
      git(
        ['update-index', '--add', '--cacheinfo', `${link === undefined ? '100644' : '120000'},${blob},${entryPath}`],
        repo,
      );
    }
    return { repo, tree: git(['write-tree'], repo).toString('utf8').trim() };
  };
  // Runs one lookup in a child process with a deadline, so a stalled lookup fails instead of hanging the suite.
  const lookup = ({ repo, tree }) => {
    const script = `
      import { createSourceLister } from ${JSON.stringify(materializeModule)};
      const lister = createSourceLister({ kind: 'tree', repo: ${JSON.stringify(repo)}, tree: ${JSON.stringify(tree)} });
      process.stdout.write(JSON.stringify(lister.exists('.github/skills')));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      timeout: 10_000,
      killSignal: 'SIGKILL',
    });
    if (child.error || child.status !== 0)
      return `did not finish (${child.error?.code ?? child.signal ?? child.status})`;
    return JSON.parse(child.stdout.toString('utf8'));
  };

  assert.equal(
    lookup(treeOf('cycle', { '.github': { link: '.GitHub' }, '.GitHub': { link: '.github' } })),
    false,
    'a case-variant link cycle finishes with configuration absent',
  );
  assert.equal(
    lookup(
      treeOf('real-sibling', {
        '.GitHub': { link: '.github' },
        '.github': { link: 'real-cfg' },
        'real-cfg/skills/local/SKILL.md': { file: '# Local\n' },
      }),
    ),
    true,
    'a real configuration directory behind a sibling case-variant link is found',
  );
  assert.equal(
    lookup(treeOf('growing', { '.github': { link: '.github/a' }, '.GitHub': { link: '.github/b' } })),
    true,
    'links whose paths keep growing stop at the overall work limit and narrow',
  );
  assert.equal(
    lookup(
      treeOf('multi-hop', {
        '.github': { link: 'Hop1' },
        hop1: { link: 'HOP2' },
        hop2: { link: 'Real' },
        'real/skills/local/SKILL.md': { file: '# Local\n' },
      }),
    ),
    true,
    'a valid multi-hop chain of case-variant links resolves',
  );
});

test('case-folded lookup in a Git tree reads every link target in one batched Git call and charges each examined matching entry against its overall work limit', () => {
  const materializeModule = new URL('../lib/materialize.mjs', import.meta.url).href;
  const repo = path.join(scratch, 'folded-budget');
  fs.mkdirSync(repo, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  const add = (entryPath, content, mode) => {
    const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: content })
      .stdout.toString('utf8')
      .trim();
    git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${entryPath}`], repo);
  };
  // All 64 ASCII case variants of `.github`, each a link: even ones grow the
  // path inside the tree, odd ones point at a distinct absent host path, so
  // every examined match is either a further lookup or one host check.
  const variants = [];
  for (let bits = 0; bits < 64; bits += 1)
    variants.push(`.${[...'github'].map((char, index) => (bits & (1 << index) ? char.toUpperCase() : char)).join('')}`);
  const absent = path.join(scratch, 'folded-budget-absent');
  variants.forEach((name, index) =>
    add(name, index % 2 === 0 ? `.github/g${index}` : path.join(absent, `t${index}`), '120000'),
  );
  // A target carrying a newline and multibyte UTF-8 must come back byte-exact.
  add('odd', 'é\nlink', '120000');
  add('plain/file.txt', 'x\n', '100644');
  const tree = git(['write-tree'], repo).toString('utf8').trim();
  const plainRepo = path.join(scratch, 'folded-budget-plain');
  fs.mkdirSync(plainRepo, { recursive: true });
  git(['init', '-q', '-b', 'main'], plainRepo);
  const plainBlob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: plainRepo, input: 'x\n' })
    .stdout.toString('utf8')
    .trim();
  git(['update-index', '--add', '--cacheinfo', `100644,${plainBlob},.github/skills/local/SKILL.md`], plainRepo);
  const plainTree = git(['write-tree'], plainRepo).toString('utf8').trim();

  // Counts Git processes and host existence checks inside a child process with a deadline.
  const measure = (lookupRepo, lookupTree, relative) => {
    const script = `
      import childProcess from 'node:child_process';
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const gitCalls = [];
      const spawnSync = childProcess.spawnSync;
      childProcess.spawnSync = (command, args, options) => {
        if (command === 'git') gitCalls.push(args.filter((arg) => !arg.includes('=') && arg !== '-c')[0]);
        return spawnSync(command, args, options);
      };
      let hostChecks = 0;
      const existsSync = fs.existsSync;
      fs.existsSync = (target) => {
        hostChecks += 1;
        return existsSync(target);
      };
      syncBuiltinESMExports();
      const { createSourceLister } = await import(${JSON.stringify(materializeModule)});
      const lister = createSourceLister({ kind: 'tree', repo: ${JSON.stringify(lookupRepo)}, tree: ${JSON.stringify(lookupTree)} });
      const found = lister.exists(${JSON.stringify(relative)});
      process.stdout.write(JSON.stringify({ found, gitCalls, hostChecks }));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      timeout: 20_000,
      killSignal: 'SIGKILL',
    });
    assert.ok(
      !child.error && child.status === 0,
      `lookup did not finish (${child.error?.code ?? child.signal ?? child.status}): ${child.stderr}`,
    );
    return JSON.parse(child.stdout.toString('utf8'));
  };

  const wide = measure(repo, tree, '.github/skills');
  assert.equal(wide.found, true, 'a lookup stopped by the work limit narrows conservatively');
  assert.ok(
    wide.hostChecks <= 4096,
    `each examined matching entry is charged, so host checks stay within the 4,096-step limit (saw ${wide.hostChecks})`,
  );
  assert.deepEqual(
    wide.gitCalls,
    ['ls-tree', 'cat-file'],
    'one listing and one batched read of every link target, never one process per link',
  );

  const odd = measure(repo, tree, 'odd');
  assert.equal(odd.found, false, 'a link whose byte-exact target is absent from the tree is absent');

  const plain = measure(plainRepo, plainTree, '.github/skills');
  assert.equal(plain.found, true, 'a real directory is found');
  assert.deepEqual(plain.gitCalls, ['ls-tree'], 'a tree without links needs no read of link targets');
});

test('Copilot reinspection is diagnostic-only when a granted directory carries trusted .github configuration, literally, as an ASCII case variant or through an escaping relative link with a missing target', () => {
  const attemptOf = (runDir) => path.join(runDir, 'attempts', 'crash', 'copilot', '001');
  const reason =
    'granted directory carries or may carry trusted .github configuration (ASCII case-insensitive presence, escaping relative link, or lookup limit)';
  for (const [label, prepare, expected] of [
    ['clean', () => {}, 'behavioral'],
    [
      'literal',
      (granted) => fs.mkdirSync(path.join(granted, '.github', 'skills', 'local'), { recursive: true }),
      'diagnostic-only',
    ],
    [
      'case-variant',
      (granted) => fs.mkdirSync(path.join(granted, '.GitHub', 'Skills', 'local'), { recursive: true }),
      'diagnostic-only',
    ],
    [
      'escaping-link',
      (granted) => {
        fs.mkdirSync(path.join(granted, '.github'), { recursive: true });
        fs.symlinkSync('../../missing-config', path.join(granted, '.github', 'skills'));
      },
      'diagnostic-only',
    ],
  ]) {
    const runDir = path.join(scratch, 'runs', `copilot-granted-config-${label}`);
    const [record] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      { out: quiet, spawn: copilotReply().spawn },
    );
    assert.equal(record.status, 'behavioral', `${label}: the run itself is behavioral`);

    const granted = path.join(scratch, `granted-config-${label}`, 'granted');
    fs.mkdirSync(granted, { recursive: true });
    prepare(granted);
    const commandFile = path.join(attemptOf(runDir), 'command.json');
    const command = readJson(commandFile);
    command.isolation.addDirGrants = [...command.isolation.addDirGrants, granted];
    command.argv = [...command.argv, '--add-dir', granted];
    writeJson(commandFile, command);

    reinspectRun({ runDir, out: quiet });
    const after = readJson(path.join(attemptOf(runDir), 'attempt.json'));
    assert.equal(after.status, expected, `${label}: reinspected status`);
    const named = after.observedIsolation.ineligibleReasons.filter((entry) => entry.includes(reason));
    if (expected === 'behavioral') {
      assert.equal(after.observedIsolation.certificationEligible, true, `${label}: stays certification-eligible`);
      assert.deepEqual(named, [], `${label}: no trusted-configuration reason`);
    } else {
      assert.equal(after.observedIsolation.certificationEligible, false, `${label}: not certification-eligible`);
      assert.deepEqual(named, [`${reason}: ${granted}`], `${label}: names the granted directory`);
    }
  }
});

test('Copilot executeRun is diagnostic-only when trusted .github configuration appears inside a real granted source directory (unnarrowed or narrowed child), literally, as an ASCII case variant or through an escaping relative link with a missing target', () => {
  const reason =
    'granted directory carries or may carry trusted .github configuration (ASCII case-insensitive presence, escaping relative link, or lookup limit)';
  const narrowedSrc = path.join(scratch, 'source-narrowed-exec');
  fs.cpSync(source, narrowedSrc, { recursive: true });
  fs.mkdirSync(path.join(narrowedSrc, '.github', 'skills', 'root-only'), { recursive: true });
  fs.mkdirSync(path.join(narrowedSrc, 'child'), { recursive: true });
  fs.writeFileSync(path.join(narrowedSrc, 'child', 'note.txt'), 'clean child\n');

  for (const [label, srcDir, grantSubpath, plant, expected] of [
    ['unnarrowed-clean', source, '', () => {}, 'behavioral'],
    [
      'unnarrowed-literal',
      source,
      '',
      (dir) => fs.mkdirSync(path.join(dir, '.github', 'skills', 'local'), { recursive: true }),
      'diagnostic-only',
    ],
    [
      'unnarrowed-case-variant',
      source,
      '',
      (dir) => fs.mkdirSync(path.join(dir, '.GitHub', 'Skills', 'local'), { recursive: true }),
      'diagnostic-only',
    ],
    [
      'unnarrowed-escaping-link',
      source,
      '',
      (dir) => {
        fs.mkdirSync(path.join(dir, '.github'), { recursive: true });
        fs.symlinkSync('../../missing-config', path.join(dir, '.github', 'skills'));
      },
      'diagnostic-only',
    ],
    ['narrowed-child-clean', narrowedSrc, 'child', () => {}, 'behavioral'],
    [
      'narrowed-child-case-variant',
      narrowedSrc,
      'child',
      (dir) => fs.mkdirSync(path.join(dir, '.GitHub', 'Skills', 'local'), { recursive: true }),
      'diagnostic-only',
    ],
    [
      'narrowed-child-literal',
      narrowedSrc,
      'child',
      (dir) => fs.mkdirSync(path.join(dir, '.github', 'skills', 'local'), { recursive: true }),
      'diagnostic-only',
    ],
    [
      'narrowed-child-escaping-link',
      narrowedSrc,
      'child',
      (dir) => {
        fs.mkdirSync(path.join(dir, '.github'), { recursive: true });
        fs.symlinkSync('../../../missing-config', path.join(dir, '.github', 'skills'));
      },
      'diagnostic-only',
    ],
  ]) {
    const runDir = path.join(scratch, 'runs', `copilot-undersource-exec-${label}`);
    const grantedDir = grantSubpath ? path.join(runDir, 'source', grantSubpath) : path.join(runDir, 'source');
    const [record] = executeAllowingSourceStop(
      plan({
        engine: 'copilot',
        model: 'claude-sonnet-5.5',
        effort: 'low',
        runDir,
        source: { kind: 'directory', dir: srcDir },
        cases: ['crash'],
      }),
      {
        out: quiet,
        spawn: copilotReply(() => plant(grantedDir)).spawn,
      },
    );
    assert.equal(record.status, expected, `${label}: attempt status`);
    const named = record.observedIsolation.ineligibleReasons.filter((entry) => entry.includes(reason));
    if (expected === 'behavioral') {
      assert.equal(record.observedIsolation.certificationEligible, true, `${label}: certification-eligible`);
      assert.deepEqual(named, [], `${label}: no trusted-configuration reason`);
    } else {
      assert.equal(record.observedIsolation.certificationEligible, false, `${label}: not certification-eligible`);
      assert.deepEqual(named, [`${reason}: ${grantedDir}`], `${label}: names the granted source directory`);
    }
  }
});

test('run records stay at format version 1: an earlier v1 run still plans, reports, reinspects and retries, while an unknown format, another version or an unknown attempt status is refused', () => {
  const runDir = path.join(scratch, 'runs', 'format-v1');
  const [crashed] = executeRun(plan({ runDir, cases: ['crash'] }), { out: quiet });
  assert.equal(crashed.status, 'transport-failure');
  const runFile = path.join(runDir, 'run.json');
  const variant = (label, mutate) => {
    const dir = path.join(scratch, 'runs', `format-v1-${label}`);
    fs.cpSync(runDir, dir, { recursive: true });
    mutate(dir);
    return dir;
  };
  const editJson = (file, edit) => writeJson(file, edit(readJson(file)));
  const operations = (dir) => [
    ['plan', () => plan({ runDir: dir, cases: ['ask'] })],
    ['report', () => buildReport({ runDir: dir, standingEngines: ['claude'], replicates: 1 })],
    ['reinspect', () => reinspectRun({ runDir: dir, out: quiet })],
    [
      'retry',
      () =>
        retryCell({
          runDir: dir,
          cell: 'crash/claude/001',
          cooldownSeconds: 0,
          maxPerCell: 2,
          executables: fakeExecutables,
          out: quiet,
          sleep() {},
        }),
    ],
  ];

  const unknownFormat = variant('unknown-format', (dir) =>
    editJson(path.join(dir, 'run.json'), (record) => ({ ...record, format: 'someone-else/run' })),
  );
  const nextVersion = variant('version-2', (dir) =>
    editJson(path.join(dir, 'run.json'), (record) => ({ ...record, version: 2 })),
  );
  const unknownStatus = variant('unknown-status', (dir) =>
    editJson(path.join(dir, 'attempts', 'crash', 'claude', '001', 'attempt.json'), (record) => ({
      ...record,
      status: 'mystery',
    })),
  );

  // Only absence of the directory digest selects the earlier file-only checks.
  const malformed = variant('invalid-layout', (dir) =>
    editJson(path.join(dir, 'run.json'), (record) => {
      record.source.directoriesDigest = null;
      return record;
    }),
  );
  for (const [label, operation] of operations(malformed))
    assert.throws(operation, /directory layout.*preserve the altered run directory/, label);

  // A run recorded before verbosity and directory tracking keeps working.
  editJson(runFile, (record) => {
    delete record.verbosity;
    delete record.source.directoriesDigest;
    return record;
  });
  fs.mkdirSync(path.join(runDir, 'source', 'untracked-empty'));
  assert.equal(readJson(runFile).version, 1);
  for (const [label, operation] of operations(runDir)) assert.doesNotThrow(operation, `legacy v1 run: ${label}`);

  for (const [label, operation] of operations(unknownFormat))
    assert.throws(operation, /unsupported run format 'someone-else\/run'/, `unknown format: ${label} refuses`);
  for (const [label, operation] of operations(nextVersion))
    assert.throws(operation, /unsupported run format version 2/, `version 2: ${label} refuses`);
  assert.throws(
    () => buildReport({ runDir: unknownStatus, standingEngines: ['claude'], replicates: 1 }),
    /unsupported attempt status 'mystery'/,
    'report refuses an unknown attempt status',
  );
  assert.throws(
    () => retryEligibility(path.join(unknownStatus, 'attempts', 'crash', 'claude', '001'), 2),
    /unsupported attempt status 'mystery'/,
    'retry eligibility refuses an unknown attempt status',
  );
});

test('an unknown status on a retained retry is refused with its attempt.json path and the recovery at plan, report, reinspect and retry, before anything is written, while valid siblings still reinspect', async () => {
  const recovery =
    'read the run with the harness version that wrote it, or preserve the run directory as evidence and rerun in a new run directory';
  // The closed status set lives beside the record writer and stays exported from run.mjs.
  const attemptModule = await import('../lib/attempt.mjs');
  const runModule = await import('../lib/run.mjs');
  assert.equal(typeof attemptModule.assertAttemptStatus, 'function', 'attempt.mjs exports assertAttemptStatus');
  assert.ok(attemptModule.ATTEMPT_STATUSES instanceof Set, 'attempt.mjs exports ATTEMPT_STATUSES');
  assert.equal(
    runModule.assertAttemptStatus,
    attemptModule.assertAttemptStatus,
    'run.mjs re-exports assertAttemptStatus',
  );
  assert.equal(runModule.ATTEMPT_STATUSES, attemptModule.ATTEMPT_STATUSES, 'run.mjs re-exports ATTEMPT_STATUSES');

  const baseRun = path.join(scratch, 'runs', 'bad-retry-status-base');
  executeRun(plan({ runDir: baseRun, cases: ['crash'] }), { out: quiet });
  retryCell({
    runDir: baseRun,
    cell: 'crash/claude/001',
    cooldownSeconds: 0,
    maxPerCell: 2,
    executables: fakeExecutables,
    out: quiet,
    sleep() {},
  });
  const cellRel = path.join('attempts', 'crash', 'claude', '001');
  const retryRel = path.join(cellRel, 'retry-01');
  assert.ok(fs.existsSync(path.join(baseRun, retryRel, 'attempt.json')), 'the base run retains a retry');
  const retryFile = path.join(baseRun, retryRel, 'attempt.json');
  writeJson(retryFile, { ...readJson(retryFile), status: 'mystery' });

  const snapshot = (dir) => {
    const files = {};
    for (const rel of fs.readdirSync(dir, { recursive: true }).sort()) {
      const file = path.join(dir, rel);
      if (fs.lstatSync(file).isFile()) files[rel] = sha256(fs.readFileSync(file));
    }
    return files;
  };
  const refusal = (dir) => {
    const named = path.join(dir, retryRel, 'attempt.json');
    return (message) =>
      message.includes(named) && /unsupported attempt status 'mystery'/.test(message) && message.includes(recovery);
  };
  const copy = (label) => {
    const dir = path.join(scratch, 'runs', `bad-retry-status-${label}`);
    fs.cpSync(baseRun, dir, { recursive: true });
    return dir;
  };

  for (const [label, operation] of [
    ['plan', (dir) => plan({ runDir: dir, cases: ['crash'] })],
    ['report', (dir) => buildReport({ runDir: dir, standingEngines: ['claude'], replicates: 1 })],
    [
      'retry',
      (dir) =>
        retryCell({
          runDir: dir,
          cell: 'crash/claude/001',
          cooldownSeconds: 0,
          maxPerCell: 3,
          executables: fakeExecutables,
          out: quiet,
          sleep() {},
        }),
    ],
  ]) {
    const dir = copy(label);
    const before = snapshot(dir);
    assert.throws(
      () => operation(dir),
      (error) =>
        refusal(dir)(error.message) ||
        assert.fail(`${label}: refusal names the path, status and recovery (got ${error.message})`),
      `${label}: refused`,
    );
    assert.deepEqual(snapshot(dir), before, `${label}: no file is written`);
  }

  // Reinspection refuses the bad retry before archiving or writing it, and still reinspects its valid original.
  const dir = copy('reinspect');
  const retryBefore = snapshot(path.join(dir, retryRel));
  const result = reinspectRun({ runDir: dir, out: quiet });
  const byAttempt = Object.fromEntries(result.outcomes.map((outcome) => [outcome.attempt, outcome]));
  const retryOutcome = byAttempt['crash/claude/001/retry-01'];
  assert.equal(retryOutcome?.ok, false, 'reinspect: the bad retry is refused');
  assert.ok(
    refusal(dir)(retryOutcome.error),
    `reinspect: refusal names the path, status and recovery (got ${retryOutcome.error})`,
  );
  assert.deepEqual(
    snapshot(path.join(dir, retryRel)),
    retryBefore,
    'reinspect: the bad retry is unchanged and unarchived',
  );
  assert.equal(byAttempt['crash/claude/001']?.ok, true, 'reinspect: the valid original still reinspects');
  assert.ok(fs.existsSync(path.join(dir, cellRel, 'attempt.001.json')), 'reinspect: the valid original is archived');

  // Format and version refusals name the same recovery.
  const editRun = (label, edit) => {
    const runDir = copy(label);
    const runFile = path.join(runDir, 'run.json');
    writeJson(runFile, edit(readJson(runFile)));
    return runDir;
  };
  const otherFormat = editRun('format', (record) => ({ ...record, format: 'someone-else/run' }));
  const otherVersion = editRun('version', (record) => ({ ...record, version: 2 }));
  for (const [label, runDir, pattern] of [
    ['format', otherFormat, /unsupported run format 'someone-else\/run'/],
    ['version', otherVersion, /unsupported run format version 2/],
  ]) {
    assert.throws(
      () => buildReport({ runDir, standingEngines: ['claude'], replicates: 1 }),
      (error) =>
        (pattern.test(error.message) && error.message.includes(recovery)) ||
        assert.fail(`${label}: refusal names the recovery (got ${error.message})`),
      `${label}: refused`,
    );
  }
});

test('resolveRunDir refuses literal and escape-equivalent repeated format and version members in run.json across plan, report, reinspect and retry', () => {
  const baseRun = path.join(scratch, 'runs', 'dup-run-json-base');
  executeRun(plan({ runDir: baseRun, cases: ['crash'] }), { out: quiet });
  const rawBase = fs.readFileSync(path.join(baseRun, 'run.json'), 'utf8');
  const operations = (dir) => [
    ['plan', () => plan({ runDir: dir, cases: ['ask'] })],
    ['report', () => buildReport({ runDir: dir, standingEngines: ['claude'], replicates: 1 })],
    ['reinspect', () => reinspectRun({ runDir: dir, out: quiet })],
    [
      'retry',
      () =>
        retryCell({
          runDir: dir,
          cell: 'crash/claude/001',
          cooldownSeconds: 0,
          maxPerCell: 2,
          executables: fakeExecutables,
          out: quiet,
          sleep() {},
        }),
    ],
  ];

  // Control: unique members still succeed at every entry point.
  const controlDir = path.join(scratch, 'runs', 'dup-run-json-control');
  fs.cpSync(baseRun, controlDir, { recursive: true });
  for (const [label, operation] of operations(controlDir)) assert.doesNotThrow(operation, `control: ${label}`);

  const withPrefix = (prefix) => rawBase.replace(/^\{/, `{${prefix},`);
  const cases = [
    ['literal repeated version', 'version', withPrefix('"version": 2')],
    ['escaped repeated version', 'version', withPrefix('"\\u0076ersion": 2')],
    ['literal repeated format', 'format', withPrefix('"format": "someone-else/run"')],
    ['escaped repeated format', 'format', withPrefix('"\\u0066ormat": "someone-else/run"')],
  ];
  const recovery =
    /read the run with the harness version that wrote it, or preserve the run directory as evidence and rerun in a new run directory/i;

  for (const [label, member, text] of cases) {
    const dir = path.join(scratch, 'runs', `dup-run-json-${label.replaceAll(' ', '-')}`);
    fs.cpSync(baseRun, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run.json'), text);
    for (const [opLabel, operation] of operations(dir)) {
      assert.throws(
        operation,
        (error) => {
          assert.match(error.message, /run\.json/, `${label} (${opLabel}): names run.json`);
          assert.match(error.message, new RegExp(`\\b${member}\\b`), `${label} (${opLabel}): names repeated member`);
          assert.match(error.message, /repeated|duplicate/i, `${label} (${opLabel}): states repeated member`);
          assert.match(error.message, recovery, `${label} (${opLabel}): includes recovery`);
          return true;
        },
        `${label} (${opLabel}): refused`,
      );
    }
  }
});

test('run-format.mjs owns run format policy, common.mjs omits RUN_RECOVERY, and run.mjs and attempt.mjs preserve exports', async () => {
  const common = await import('../lib/common.mjs');
  const attemptMod = await import('../lib/attempt.mjs');
  const runMod = await import('../lib/run.mjs');
  const runFormat = await import('../lib/run-format.mjs');

  assert.equal(Object.hasOwn(common, 'RUN_RECOVERY'), false, 'common.mjs must not export RUN_RECOVERY');
  assert.equal(runFormat.RUN_FORMAT, 'agent-workflow/skill-suite-run');
  assert.equal(runFormat.RUN_FORMAT_VERSION, 1);
  assert.equal(
    runFormat.RUN_RECOVERY,
    'read the run with the harness version that wrote it, or preserve the run directory as evidence and rerun in a new run directory',
  );
  assert.equal(typeof runFormat.validateRunRecord, 'function');

  assert.equal(runMod.RUN_FORMAT, runFormat.RUN_FORMAT);
  assert.equal(runMod.RUN_FORMAT_VERSION, runFormat.RUN_FORMAT_VERSION);
  assert.equal(runMod.RUN_RECOVERY, runFormat.RUN_RECOVERY);
  assert.equal(runMod.validateRunRecord, runFormat.validateRunRecord);
  assert.equal(runMod.ATTEMPT_STATUSES, attemptMod.ATTEMPT_STATUSES);
  assert.equal(runMod.assertAttemptStatus, attemptMod.assertAttemptStatus);
});

test('resolveRunDir and readAttempt report located JSON parse errors with cause and preserve-and-rerun recovery', async () => {
  const { readAttempt } = await import('../lib/attempt.mjs');
  const baseRun = path.join(scratch, 'runs', 'broken-json-base');
  executeRun(plan({ runDir: baseRun, cases: ['draft'] }), { out: quiet });

  const brokenRunDir = path.join(scratch, 'runs', 'broken-run-json');
  fs.cpSync(baseRun, brokenRunDir, { recursive: true });
  const runFile = path.join(brokenRunDir, 'run.json');
  fs.writeFileSync(runFile, '{"format": "agent-workflow/skill-suite-run",');
  assert.throws(
    () => resolveRunDir(brokenRunDir),
    (error) => {
      assert.ok(error.message.includes(runFile), `error names run.json path (got ${error.message})`);
      assert.ok(error.cause instanceof SyntaxError, 'error preserves SyntaxError cause');
      assert.ok(error.message.includes(error.cause.message), 'error retains parser message');
      assert.match(error.message, /preserve the run directory as evidence and rerun in a new run directory/);
      assert.doesNotMatch(error.message, /read the run with the harness version that wrote it/);
      return true;
    },
  );

  const brokenAttemptRunDir = path.join(scratch, 'runs', 'broken-attempt-json');
  fs.cpSync(baseRun, brokenAttemptRunDir, { recursive: true });
  const attemptDir = path.join(brokenAttemptRunDir, 'attempts', 'draft', 'claude', '001');
  const attemptFile = path.join(attemptDir, 'attempt.json');
  fs.writeFileSync(attemptFile, '{"id": "001", "status":');
  assert.throws(
    () => readAttempt(attemptDir),
    (error) => {
      assert.ok(error.message.includes(attemptFile), `error names attempt.json path (got ${error.message})`);
      assert.ok(error.cause instanceof SyntaxError, 'error preserves SyntaxError cause');
      assert.ok(error.message.includes(error.cause.message), 'error retains parser message');
      assert.match(error.message, /preserve the run directory as evidence and rerun in a new run directory/);
      assert.doesNotMatch(error.message, /read the run with the harness version that wrote it/);
      return true;
    },
  );
});

test('resume, dry run and retry refuse a changed, missing or unmanifested source snapshot before any wait or directory creation', () => {
  const base = path.join(scratch, 'runs', 'entry-snapshot-base');
  executeRun(plan({ runDir: base, cases: ['crash'] }), { out: quiet });
  const rerun = 'preserve the altered run directory as evidence and rerun in a new run directory';
  const compare = `compare source/ with source-manifest.json; ${rerun}`;
  const damages = [
    {
      name: 'changed-unread',
      damage: (dir) => fs.appendFileSync(path.join(dir, 'source', 'docs', 'writing-guidance.md'), 'changed\n'),
      expected: () => [/the run's source snapshot no longer matches its recorded digest/, compare],
    },
    {
      name: 'added-file',
      damage: (dir) => fs.writeFileSync(path.join(dir, 'source', 'docs', 'extra.md'), 'extra\n'),
      expected: () => [/the run's source snapshot no longer matches its recorded digest/, compare],
    },
    {
      name: 'missing-source',
      damage: (dir) => fs.rmSync(path.join(dir, 'source'), { recursive: true }),
      expected: (dir) => [`the run's source/ directory is missing at ${path.join(dir, 'source')}`, rerun],
    },
    {
      name: 'absent-manifest',
      damage: (dir) => fs.rmSync(path.join(dir, 'source-manifest.json')),
      expected: (dir) => [
        `the run's source-manifest.json is missing at ${path.join(dir, 'source-manifest.json')}`,
        rerun,
      ],
    },
    {
      name: 'invalid-manifest',
      damage: (dir) => fs.writeFileSync(path.join(dir, 'source-manifest.json'), '{"files": []}\n'),
      expected: () => [/the run's source-manifest\.json is invalid \(/, compare],
    },
  ];
  const retryInto = (runDir, sleeps) =>
    retryCell({
      runDir,
      cell: 'crash/claude/001',
      cooldownSeconds: 5,
      maxPerCell: 2,
      executables: fakeExecutables,
      out: quiet,
      sleep: (ms) => sleeps.push(ms),
    });
  const refusedWith = (expected) => (error) => {
    for (const part of expected)
      if (typeof part === 'string') assert.ok(error.message.includes(part), `${error.message} names ${part}`);
      else assert.match(error.message, part);
    return true;
  };
  for (const { name, damage, expected } of damages) {
    const runDir = path.join(scratch, 'runs', `entry-snapshot-${name}`);
    fs.cpSync(base, runDir, { recursive: true });
    damage(runDir);
    const location = resolveRunDir(runDir).location;
    // Resume planning, which a dry run is, refuses before planning any cell.
    assert.throws(() => plan({ runDir, cases: ['ask'] }), refusedWith(expected(location)), `${name}: resume plan`);
    const dry = spawnSync(
      process.execPath,
      [
        runner,
        'run',
        '--suite',
        'fake',
        '--suites-root',
        suitesRoot,
        '--engine',
        'claude',
        '--model',
        'claude-opus-5-5',
        '--effort',
        'high',
        '--source-dir',
        source,
        '--run-dir',
        runDir,
        '--case',
        'ask',
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );
    assert.notEqual(dry.status, 0, `${name}: dry run refuses`);
    refusedWith(expected(location))({ message: dry.stderr });
    // A retry refuses before its cooldown and before creating retry-01/.
    const sleeps = [];
    assert.throws(() => retryInto(runDir, sleeps), refusedWith(expected(location)), `${name}: retry`);
    assert.deepEqual(sleeps, [], `${name}: no cooldown waited`);
    assert.equal(
      fs.existsSync(path.join(runDir, 'attempts', 'crash', 'claude', '001', 'retry-01')),
      false,
      `${name}: no retry directory created`,
    );
    assert.equal(fs.existsSync(path.join(runDir, 'attempts', 'ask')), false, `${name}: no cell directory created`);
  }

  // The unchanged control plans, dry-runs and retries as before.
  const control = path.join(scratch, 'runs', 'entry-snapshot-control');
  fs.cpSync(base, control, { recursive: true });
  assert.equal(plan({ runDir: control, cases: ['ask'] }).cells.length, 1);
  const sleeps = [];
  assert.equal(retryInto(control, sleeps).id, 'retry-01');
  assert.deepEqual(sleeps, [5000]);
});

test('executeRun and retryCell stop with preserve-and-rerun only when an attempt alters source/, and buildReport refuses altered or missing source snapshots', () => {
  const rerun = 'preserve the altered run directory as evidence and rerun in a new run directory';
  const compare = `compare source/ with source-manifest.json; ${rerun}`;
  const assertStopOnly = (error, attemptName, label) => {
    assert.ok(error.message.includes(attemptName), `${label}: stop names ${attemptName} (got ${error.message})`);
    assert.ok(error.message.includes(rerun), `${label}: stop includes preserve-and-rerun (got ${error.message})`);
    assert.doesNotMatch(
      error.message,
      /compare source\/|restore/i,
      `${label}: stop omits compare/restore guidance (got ${error.message})`,
    );
    return true;
  };
  const claudeOkSpawn = (onRun = () => {}) => {
    let count = 0;
    const spawn = (_command, _args, options) => {
      count += 1;
      onRun(options, count);
      return {
        status: 0,
        signal: null,
        stdout: Buffer.from(
          [
            { type: 'system', subtype: 'init', model: 'claude-opus-5-5', effort: 'high' },
            { type: 'result', subtype: 'success', is_error: false, result: 'Done.' },
          ]
            .map((line) => JSON.stringify(line))
            .join('\n'),
        ),
        stderr: Buffer.alloc(0),
      };
    };
    return { spawn, count: () => count };
  };

  // (a) Two-cell executeRun where cell 1 writes through its workspace skill link.
  const linkRun = path.join(scratch, 'runs', 'post-attempt-link-write');
  const linkFake = claudeOkSpawn((options) => {
    fs.appendFileSync(path.join(options.cwd, '.claude', 'skills', 'write-for-humans', 'SKILL.md'), '\n# mutated\n');
  });
  assert.throws(
    () => executeRun(plan({ runDir: linkRun, cases: ['draft', 'ask'] }), { out: quiet, spawn: linkFake.spawn }),
    (error) => assertStopOnly(error, 'draft/claude/001', '(a) link write'),
  );
  assert.equal(linkFake.count(), 1, '(a): cell 2 never launched');
  assert.equal(fs.existsSync(path.join(linkRun, 'attempts', 'ask')), false, '(a): cell 2 directory never created');
  assert.equal(
    readJson(path.join(linkRun, 'attempts', 'draft', 'claude', '001', 'attempt.json')).status,
    'behavioral',
    '(a): cell 1 raw records preserved',
  );
  assert.ok(fs.existsSync(path.join(linkRun, 'attempts', 'draft', 'claude', '001', 'inspection.json')));
  assert.throws(
    () => buildReport({ runDir: linkRun, standingEngines: ['claude'], replicates: 1 }),
    (error) => error.message.includes(compare),
    '(a): buildReport refuses altered snapshot',
  );

  // (b) Two-cell Copilot executeRun where cell 1 writes directly under granted source/.
  const copilotRun = path.join(scratch, 'runs', 'post-attempt-copilot-write');
  const copilotFake = copilotReply(() => {
    fs.appendFileSync(path.join(copilotRun, 'source', 'docs', 'writing-guidance.md'), '\n# direct write\n');
  });
  assert.throws(
    () =>
      executeRun(
        plan({
          engine: 'copilot',
          model: 'claude-sonnet-5.5',
          effort: 'low',
          runDir: copilotRun,
          cases: ['draft', 'ask'],
        }),
        { out: quiet, spawn: copilotFake.spawn },
      ),
    (error) => assertStopOnly(error, 'draft/copilot/001', '(b) copilot direct write'),
  );
  assert.equal(copilotFake.launches.length, 1, '(b): cell 2 never launched');
  assert.equal(fs.existsSync(path.join(copilotRun, 'attempts', 'ask')), false, '(b): cell 2 directory never created');
  assert.equal(
    readJson(path.join(copilotRun, 'attempts', 'draft', 'copilot', '001', 'attempt.json')).status,
    'behavioral',
    '(b): cell 1 raw records preserved',
  );
  assert.throws(
    () => buildReport({ runDir: copilotRun, standingEngines: ['copilot'], replicates: 1 }),
    (error) => error.message.includes(compare),
    '(b): buildReport refuses altered snapshot',
  );

  // (c) retryCell whose retry alters source/ stops naming the retry and buildReport refuses.
  const retryRun = path.join(scratch, 'runs', 'post-attempt-retry-write');
  executeRun(plan({ runDir: retryRun, cases: ['crash'] }), { out: quiet });
  const retryFake = claudeOkSpawn((options) => {
    fs.appendFileSync(path.join(options.cwd, '.claude', 'skills', 'write-for-humans', 'SKILL.md'), '\n# retry write\n');
  });
  assert.throws(
    () =>
      retryCell({
        runDir: retryRun,
        cell: 'crash/claude/001',
        cooldownSeconds: 0,
        maxPerCell: 2,
        executables: fakeExecutables,
        out: quiet,
        spawn: retryFake.spawn,
        sleep() {},
      }),
    (error) => assertStopOnly(error, 'crash/claude/001/retry-01', '(c) retry write'),
  );
  assert.equal(
    readJson(path.join(retryRun, 'attempts', 'crash', 'claude', '001', 'retry-01', 'attempt.json')).status,
    'behavioral',
    '(c): retry raw records preserved',
  );
  assert.throws(
    () => buildReport({ runDir: retryRun, standingEngines: ['claude'], replicates: 1 }),
    (error) => error.message.includes(compare),
    '(c): buildReport refuses altered snapshot',
  );

  // (d) Source altered or missing at reporting time (post-run edit or crash) is refused while raw records remain readable.
  const reportBase = path.join(scratch, 'runs', 'report-snapshot-base');
  executeRun(plan({ runDir: reportBase, cases: ['draft', 'ask'] }), { out: quiet, spawn: claudeOkSpawn().spawn });

  const alteredReport = path.join(scratch, 'runs', 'report-snapshot-altered');
  fs.cpSync(reportBase, alteredReport, { recursive: true });
  fs.appendFileSync(path.join(alteredReport, 'source', 'docs', 'writing-guidance.md'), '\n# post-run edit\n');
  assert.throws(
    () => buildReport({ runDir: alteredReport, standingEngines: ['claude'], replicates: 1 }),
    (error) =>
      /the run's source snapshot no longer matches its recorded digest/.test(error.message) &&
      error.message.includes(compare),
    '(d): buildReport refuses altered source with compare-or-preserve',
  );
  assert.equal(
    readJson(path.join(alteredReport, 'attempts', 'draft', 'claude', '001', 'attempt.json')).status,
    'behavioral',
  );

  const missingReport = path.join(scratch, 'runs', 'report-snapshot-missing');
  fs.cpSync(reportBase, missingReport, { recursive: true });
  fs.rmSync(path.join(missingReport, 'source'), { recursive: true });
  assert.throws(
    () => buildReport({ runDir: missingReport, standingEngines: ['claude'], replicates: 1 }),
    (error) => /source\/ directory is missing/.test(error.message) && error.message.includes(rerun),
    '(d): buildReport refuses missing source with preserve-and-rerun',
  );
  assert.equal(
    readJson(path.join(missingReport, 'attempts', 'draft', 'claude', '001', 'attempt.json')).status,
    'behavioral',
  );

  // (e) Unaltered multi-cell control launches all cells and reports cleanly.
  const controlReport = buildReport({ runDir: reportBase, standingEngines: ['claude'], replicates: 1 });
  assert.equal(controlReport.cases.length, CASES.length, '(e): every suite case is reported');
  assert.equal(controlReport.cases.find((entry) => entry.id === 'draft').engines.claude.cells.length, 1);
  assert.equal(controlReport.cases.find((entry) => entry.id === 'ask').engines.claude.cells.length, 1);
  for (const id of ['draft', 'ask'])
    assert.notEqual(
      controlReport.cases.find((entry) => entry.id === id).engines.claude.cells[0].status,
      'missing',
      `(e): ${id} launched and is reported`,
    );
});

test('a Copilot session log record whose type is missing, null, empty or not a string makes the attempt diagnostic-only at launch and reinspection, while an unknown non-empty type stays eligible', () => {
  const outside = path.join(scratch, 'personal-home', '.agents', 'skills', 'personal', 'SKILL.md');
  const outsideData = { name: 'personal', path: outside, source: 'personal' };
  const start = JSON.stringify({ type: 'session.start', data: { sessionId: 'sess-1' } });
  const cases = [
    ['missing', { data: outsideData }],
    ['null', { type: null, data: outsideData }],
    ['empty', { type: '', data: outsideData }],
    ['non-string', { type: 7, data: outsideData }],
  ];
  const where = /copilot-home\/session-state\/sess-1\/events\.jsonl record 2 .*type/;
  const launch = (label, record) => {
    const runDir = path.join(scratch, 'runs', `copilot-session-type-${label}`);
    const [launched] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: copilotReply(
          (options) =>
            writeValidCopilotSession(options.env.COPILOT_HOME, 'sess-1', `${start}\n${JSON.stringify(record)}\n`),
          { writeSessionState: false },
        ).spawn,
      },
    );
    reinspectRun({ runDir, out: quiet });
    const reinspected = readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'attempt.json'));
    return { launched, reinspected };
  };
  for (const [label, record] of cases) {
    const { launched, reinspected } = launch(label, record);
    for (const [phase, result] of [
      ['launch', launched],
      ['reinspection', reinspected],
    ]) {
      assert.equal(result.status, 'diagnostic-only', `${label} type at ${phase}: diagnostic-only`);
      assert.equal(result.observedIsolation.certificationEligible, false, `${label} type at ${phase}: ineligible`);
      assert.ok(
        result.observedIsolation.ineligibleReasons.some((reason) => where.test(reason)),
        `${label} type at ${phase}: names the log and one-based record (got ${result.observedIsolation.ineligibleReasons.join(' | ')})`,
      );
    }
  }
  // An unknown non-empty string type is a compatible new event, ignored like before.
  const { launched, reinspected } = launch('unknown-new', { type: 'session.future_event', data: outsideData });
  for (const [phase, result] of [
    ['launch', launched],
    ['reinspection', reinspected],
  ]) {
    assert.equal(result.status, 'behavioral', `unknown new type at ${phase}: behavioral`);
    assert.equal(result.observedIsolation.certificationEligible, true, `unknown new type at ${phase}: eligible`);
    assert.deepEqual(result.observedIsolation.ineligibleReasons, []);
  }
});

test('Copilot traces are decoded strictly from raw bytes at launch and reinspection: invalid UTF-8 is a transport failure with no final reply, while a literal U+FFFD stays a reply', () => {
  const lines = (content) =>
    [
      { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content, toolRequests: [] } },
      { type: 'result', sessionId: 'sess-1', exitCode: 0 },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n');
  const [head, tail] = lines('Done@@.').split('@@');
  const invalid = Buffer.concat([Buffer.from(head, 'utf8'), Buffer.from([0xff, 0xfe]), Buffer.from(tail, 'utf8')]);
  const literal = Buffer.from(lines('Done \uFFFD.'), 'utf8');
  const launchWith = (label, stdout) => {
    const runDir = path.join(scratch, 'runs', `copilot-trace-bytes-${label}`);
    const [launched] = executeRun(
      plan({ engine: 'copilot', model: 'claude-sonnet-5.5', effort: 'low', runDir, cases: ['crash'] }),
      {
        out: quiet,
        spawn: (command, args, options) => {
          writeValidCopilotSession(options.env.COPILOT_HOME);
          return { status: 0, signal: null, stdout, stderr: Buffer.alloc(0) };
        },
      },
    );
    const attemptDir = path.join(runDir, 'attempts', 'crash', 'copilot', '001');
    return { runDir, attemptDir, launched };
  };

  // Invalid bytes: one integrity error, no partial parse, no final.txt, trace kept byte for byte.
  const bad = launchWith('invalid', invalid);
  assert.equal(bad.launched.status, 'transport-failure');
  assert.match(bad.launched.reason, /not valid UTF-8/);
  assert.equal(fs.existsSync(path.join(bad.attemptDir, 'final.txt')), false, 'no final.txt');
  assert.ok(
    fs.readFileSync(path.join(bad.attemptDir, 'trace.jsonl')).equals(invalid),
    'trace.jsonl keeps the raw bytes',
  );
  reinspectRun({ runDir: bad.runDir, out: quiet });
  const badAgain = readJson(path.join(bad.attemptDir, 'attempt.json'));
  assert.equal(badAgain.status, 'transport-failure', 'reinspection decodes the retained bytes strictly too');
  assert.match(badAgain.reason, /not valid UTF-8/);
  assert.equal(fs.existsSync(path.join(bad.attemptDir, 'final.txt')), false);

  // A genuine U+FFFD encoded as valid UTF-8 is ordinary reply text.
  const good = launchWith('literal-replacement', literal);
  assert.equal(good.launched.status, 'behavioral');
  assert.equal(fs.readFileSync(path.join(good.attemptDir, 'final.txt'), 'utf8'), 'Done \uFFFD.');
  reinspectRun({ runDir: good.runDir, out: quiet });
  assert.equal(readJson(path.join(good.attemptDir, 'attempt.json')).status, 'behavioral');

  // The capability is opt-in: Copilot declares it, the other adapters keep string traces, and
  // Copilot still accepts a string from direct callers.
  assert.equal(ENGINES.copilot.acceptsTraceBytes, true);
  for (const name of Object.keys(ENGINES).filter((engine) => engine !== 'copilot'))
    assert.notEqual(ENGINES[name].acceptsTraceBytes, true, `${name} keeps string traces`);
  const fromBytes = ENGINES.copilot.events(invalid);
  assert.deepEqual(
    fromBytes.map((event) => [event.kind, event.integrity === true]),
    [['error', true]],
    'invalid bytes yield exactly one integrity error and nothing parsed',
  );
  const fromString = ENGINES.copilot.events(lines('Done.'));
  assert.equal(fromString.filter((event) => event.integrity).length, 0, 'a string trace still parses');
  assert.equal(ENGINES.copilot.finalReply(null, fromString), 'Done.');
});

test(
  'the CLI counts a diagnostic-only launch apart from behavioral results, without a retry hint or failure exit',
  { skip: process.platform === 'win32' && 'POSIX wrapper script' },
  () => {
    // A Copilot stand-in that replies but writes no session state, so observed isolation fails.
    const script = path.join(scratch, 'fake-copilot-no-session.mjs');
    const trace = [
      { type: 'session.start', data: { sessionId: 'sess-1', selectedModel: 'claude-sonnet-5.5' } },
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
      { type: 'result', sessionId: 'sess-1', exitCode: 0 },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n');
    fs.writeFileSync(script, `process.stdout.write(${JSON.stringify(`${trace}\n`)});\n`);
    const wrapper = path.join(scratch, 'fake-copilot-no-session');
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`, { mode: 0o755 });
    const runDir = path.join(scratch, 'runs', 'cli-diagnostic-only');
    const result = cli([
      'run',
      '--suite',
      'fake',
      '--suites-root',
      suitesRoot,
      '--engine',
      'copilot',
      '--model',
      'claude-sonnet-5.5',
      '--effort',
      'low',
      '--case',
      'crash',
      '--source-dir',
      source,
      '--run-dir',
      runDir,
      '--replicates',
      '1',
      '--executable',
      `copilot=${wrapper}`,
    ]);
    assert.equal(
      readJson(path.join(runDir, 'attempts', 'crash', 'copilot', '001', 'attempt.json')).status,
      'diagnostic-only',
      result.stderr,
    );
    assert.match(result.stdout, /1 attempts; 0 behavioral, 1 diagnostic-only, 0 transport failures/);
    assert.doesNotMatch(result.stdout, /retry a transport failure/);
    assert.equal(result.status, 0, result.stderr);
  },
);

test('the CLI inspect summary counts a refused attempt as not reinspected rather than reinspected', () => {
  const runDir = path.join(scratch, 'runs', 'cli-inspect-refusal');
  executeRun(plan({ runDir, cases: ['ask'] }), { out: quiet });
  fs.rmSync(path.join(runDir, 'attempts', 'ask', 'claude', '001', 'exit.json'));
  const result = cli(['inspect', '--run-dir', runDir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ask\/claude\/001: not reinspected: .*lacks exit\.json/);
  assert.match(result.stdout, /0 attempts reinspected, 0 verdicts changed, 1 not reinspected/);
});
