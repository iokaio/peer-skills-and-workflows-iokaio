import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cloneOrigin, runIoka } from '../ioka.mjs';
import { runInstall } from '../install.mjs';
import { sourceRoot } from '../lib/cli.mjs';
import { PACKAGE_SKILLS } from '../lib/install.mjs';
import { HOOK_RECEIPT_NAME } from '../lib/install-engines.mjs';

function write(file, text = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixture(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ioka test ')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const host = { home, platform: process.platform, env: { ORCA_CLI_COMMAND: process.execPath } };
  const log = [];
  const out = { info: (line) => log.push(line), error: (line) => log.push(line) };
  const old = path.join(home, 'old');
  const shared = path.join(home, '.agents', 'skills');
  const claude = path.join(home, '.claude', 'skills');
  const receipt = path.join(home, '.codex', HOOK_RECEIPT_NAME);
  const settings = path.join(home, '.claude', 'settings.json');
  const hooks = path.join(home, '.codex', 'hooks.json');
  write(settings, JSON.stringify({ keep: true }));
  fs.mkdirSync(path.dirname(hooks));
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  write(
    path.join(old, '.git', 'config'),
    '[remote "origin"]\nurl = git@github.com:corrabora/peer-skills-and-workflows.git\n',
  );
  for (const skill of PACKAGE_SKILLS) write(path.join(old, 'skills', skill, 'SKILL.md'), 'original');
  write(path.join(old, 'docs', 'guidance', 'codex-session-instructions.txt'), 'old sample');
  const readOrigin = (root) =>
    root === sourceRoot ? 'https://github.com/iokaio/peer-skills-and-workflows-private.git' : cloneOrigin(root);
  const run = (...args) => runIoka(args, { host, out, readOrigin });
  const installOld = () => assert.equal(runInstall(['link'], { host, out, sourceRoot: old }), 0, log.join('\n'));
  const setup = (call, ...args) => runIoka(['setup-orca', ...args], { host, out, readOrigin, call });
  return { home, old, shared, claude, settings, receipt, hooks, run, log, installOld, setup };
}

test('Orca setup fails closed, previews, backs up the previous installation and migrates', (t) => {
  const { old, shared, claude, settings, home, setup, installOld } = fixture(t);
  installOld();
  const agents = ['codex', 'claude', 'antigravity', 'copilot', 'grok'].map((id) => ({ id }));
  const ids = [
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'claude-fable-5-2',
    'gemini-4-neon',
    'grok-4.7',
    'claude-sonnet-5.5',
    'claude-opus-5-5',
  ];
  const models = ids.map((id) => ({ id, efforts: ['high', 'medium', 'max'].map((value) => ({ value })) }));
  let writes = 0;
  const call = (...args) => {
    if (args[1] === 'installed') return { agents };
    if (args[1] === 'models') return { models };
    if (args.includes('--dry-run'))
      return { plan: { skills: [{ name: 'orchestration', ops: [{ kind: 'write', path: shared }] }] } };
    writes++;
    for (const dir of [shared, claude]) write(path.join(dir, 'orchestration', 'SKILL.md'), 'installed');
    return { executed: true };
  };
  const first = models.shift();
  assert.throws(() => setup(call), /unavailable model/);
  models.push(first);
  const max = first.efforts.pop();
  assert.throws(() => setup(call), /unsupported effort/);
  first.efforts.push(max);
  assert.equal(setup(call, '--preview'), 0);
  assert.equal(writes, 0);
  const base = path.join(home, '.agents', '.iokaio-backups');
  assert.equal(fs.existsSync(base), false);
  const before = fs.readFileSync(settings, 'utf8');
  assert.equal(setup(call), 0);
  assert.equal(writes, 1);
  const backup = path.join(base, fs.readdirSync(base)[0]);
  const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'manifest.json')));
  assert.equal(fs.readFileSync(path.join(backup, manifest.files[settings]), 'utf8'), before);
  assert.equal(manifest.links[path.join(shared, 'peer-plan')], path.join(old, 'skills', 'peer-plan'));
  assert.equal(fs.realpathSync.native(path.join(shared, 'peer-plan')), path.join(sourceRoot, 'skills', 'peer-plan'));
});

test('Orca host migration switches both skill directories and three hook scopes while preserving settings', (t) => {
  const { old, shared, claude, settings, receipt, hooks, run, log, installOld } = fixture(t);
  installOld();
  assert.throws(() => run('install'), /conflicting entry/);
  assert.equal(run('migrate', '--from', old, '--preview'), 0, log.join('\n'));
  assert.equal(JSON.parse(fs.readFileSync(receipt)).sourceRoot, old);
  assert.equal(fs.realpathSync.native(path.join(shared, 'successor')), path.join(old, 'skills', 'successor'));
  assert.equal(run('migrate', '--from', old), 0, log.join('\n'));
  for (const dir of [shared, claude]) {
    for (const skill of PACKAGE_SKILLS)
      assert.equal(fs.realpathSync.native(path.join(dir, skill)), path.join(sourceRoot, 'skills', skill));
  }
  assert.equal(JSON.parse(fs.readFileSync(settings)).keep, true);
  assert.equal(JSON.parse(fs.readFileSync(receipt)).sourceRoot, sourceRoot);
  const after = fs.readFileSync(hooks, 'utf8');
  assert.ok(!after.includes(JSON.stringify(old).slice(1, -1)));
  assert.equal(run('update'), 0, log.join('\n'));
  assert.equal(fs.readFileSync(hooks, 'utf8'), after);
  assert.equal(run('doctor'), 1);
  assert.ok(log.some((l) => l.includes('Orchestration missing')));
  for (const dir of [shared, claude]) write(path.join(dir, 'orchestration', 'SKILL.md'), 'installed');
  assert.equal(run('doctor', '--repo', sourceRoot), 0, log.join('\n'));
  assert.ok(log.some((l) => l.startsWith('responsible-party ')));
});

test('doctor is read-only and packaged plugin overlap blocks fresh installation', (t) => {
  const { home, shared, settings, run, log } = fixture(t);
  assert.equal(run('doctor'), 1);
  assert.equal(fs.existsSync(shared), false);
  write(path.join(home, '.gemini', 'config', 'plugins', 'peer', 'hooks.json'), '{}');
  assert.equal(run('install'), 1);
  assert.ok(log.some((l) => l.includes('duplicate antigravity')));
  assert.equal(fs.existsSync(shared), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)), { keep: true });
});

test('a foreign clone or changed receipt blocks migration before modifying links', (t) => {
  const { old, shared, receipt, hooks, run, installOld } = fixture(t);
  installOld();
  const before = fs.readFileSync(hooks, 'utf8');
  const other = path.join(old, 'other');
  write(
    path.join(other, '.git', 'config'),
    '[remote "origin"]\nurl = https://example.com/corrabora/peer-skills-and-workflows.git\n',
  );
  assert.throws(() => run('migrate', '--from', other), /expected a persistent clone/);
  write(receipt, '{}');
  assert.equal(run('migrate', '--from', old), 1);
  assert.equal(fs.readFileSync(hooks, 'utf8'), before);
  assert.equal(fs.realpathSync.native(path.join(shared, 'successor')), path.join(old, 'skills', 'successor'));
});

test('fresh install preserves unrelated occupants and can be repeated after resolving a conflict', (t) => {
  const { shared, claude, run, log } = fixture(t);
  const conflict = path.join(claude, 'write-pr');
  write(conflict, 'keep');
  assert.throws(() => run('install'), /conflicting entry/);
  assert.equal(fs.readFileSync(conflict, 'utf8'), 'keep');
  assert.equal(fs.existsSync(shared), false);
  fs.unlinkSync(conflict);
  assert.equal(run('install'), 0, log.join('\n'));
  assert.equal(run('install'), 0, log.join('\n'));
});
