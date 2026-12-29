import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cloneOrigin, runSetup } from '../setup.mjs';
import { runInstall } from '../install.mjs';
import { sourceRoot } from '../lib/cli.mjs';
import { PACKAGE_SKILLS } from '../lib/install.mjs';
import { HOOK_RECEIPT_NAME } from '../lib/install-engines.mjs';
import { prerequisite } from '../lib/setup-orca.mjs';
import { packagePlan } from '../lib/setup-profiles.mjs';

function write(file, text = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixture(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'setup test ')));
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
    root === sourceRoot ? 'https://github.com/iokaio/peer-skills-and-workflows-iokaio.git' : cloneOrigin(root);
  const run = (...args) => runSetup([...args, '--antigravity', 'linked'], { host, out, readOrigin });
  const mixed = (plugin, ...args) =>
    runSetup([...args, '--antigravity', 'packaged'], { host, out, readOrigin, plugin });
  const installOld = () => assert.equal(runInstall(['link'], { host, out, sourceRoot: old }), 0, log.join('\n'));
  const setup = (call, ...args) =>
    runSetup(['setup-orca', '--antigravity', 'linked', ...args], { host, out, readOrigin, call });
  return { home, host, out, old, shared, claude, settings, receipt, hooks, run, log, installOld, setup, mixed };
}

test('Orca setup fails closed, previews, backs up the previous installation and migrates', (t) => {
  const { old, shared, claude, settings, home, setup, installOld, log } = fixture(t);
  installOld();
  const copilotHooks = path.join(home, '.copilot', 'hooks');
  const orcaHook = path.join(copilotHooks, 'orca.json');
  write(orcaHook, '{}');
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
      return { plan: { skills: [{ name: 'orchestration', ops: [{ kind: writes ? 'keep' : 'link', path: shared }] }] } };
    writes++;
    for (const dir of [shared, claude]) write(path.join(dir, 'orchestration', 'SKILL.md'), 'installed');
    return { scope: 'global', skills: [] };
  };
  const first = models.shift();
  assert.equal(setup(call, '--preview', '--check-hooks'), 0, log.join('\n'));
  assert.ok(log.some((line) => line.includes('synthetic hooks passed')));
  assert.ok(log.some((line) => line.includes('Recommendation unavailable: planner')));
  assert.throws(() => setup(call, '--assign', 'planner=astra-high'), /unavailable model/);
  assert.equal(setup(call, '--preview', '--profile', 'new=codex,gpt-6.2-sol,high', '--assign', 'planning-peer=new'), 0);
  assert.ok(log.some((line) => line.startsWith('planning-peer codex gpt-6.2-sol high (assignment operator')));
  models.push(first);
  const max = first.efforts.pop();
  assert.throws(() => setup(call, '--assign', 'adjudicator-1=astra-max'), /unsupported effort/);
  first.efforts.push(max);
  assert.equal(setup(call, '--preview'), 0);
  assert.equal(writes, 0);
  const base = path.join(home, '.agents', '.iokaio-backups');
  assert.equal(fs.existsSync(base), false);
  const before = fs.readFileSync(settings, 'utf8');
  assert.equal(setup(call), 0);
  assert.equal(writes, 1);
  assert.equal(fs.readFileSync(orcaHook, 'utf8'), '{}');
  assert.ok(fs.existsSync(path.join(copilotHooks, 'peer-successor.json')));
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

test('doctor checks registered Codex hooks only on request and keeps installed settings intact', (t) => {
  const { run, log, shared, claude, hooks, receipt } = fixture(t);
  assert.throws(() => run('install', '--check-hooks'), /Usage/);
  assert.equal(run('install'), 0, log.join('\n'));
  for (const dir of [shared, claude]) write(path.join(dir, 'orchestration', 'SKILL.md'), 'installed');
  const before = [hooks, receipt].map((file) => fs.readFileSync(file, 'utf8'));
  assert.equal(run('doctor'), 0, log.join('\n'));
  assert.ok(!log.some((line) => line.includes('synthetic hooks')));
  assert.equal(run('doctor', '--check-hooks'), 0, log.join('\n'));
  assert.ok(log.some((line) => line.includes('synthetic hooks passed') && line.includes('trust unverified')));
  assert.deepEqual(
    [hooks, receipt].map((file) => fs.readFileSync(file, 'utf8')),
    before,
  );
});

test('the installer rejects the former standalone origin and its backup', (t) => {
  const { host, out } = fixture(t);
  for (const suffix of ['private', 'iokaio-backup']) {
    const readOrigin = () => 'https://github.com/iokaio/peer-skills-and-workflows-' + suffix + '.git';
    assert.throws(
      () => runSetup(['doctor'], { host, out, readOrigin }),
      /expected a persistent clone of iokaio\/peer-skills-and-workflows-iokaio$/,
    );
  }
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

test('Orca setup checks all planned paths after a reported success', () => {
  const call = (...args) =>
    args.includes('--dry-run')
      ? { plan: { skills: [{ name: 'orchestration', ops: [{ kind: 'write', path: 'unresolved' }] }] } }
      : { executed: true };
  assert.throws(prerequisite(call, ['codex'], { info: () => {} }), /did not complete/);
  assert.throws(() => prerequisite(call, ['codex'], { info: () => {} }, { checkOnly: true }), /Missing orchestration/);
});

test('a verified manual Antigravity package can be adopted, refreshed and checked again', (t) => {
  const { home } = fixture(t);
  const source = path.join(home, 'plugins', 'peer', 'version');
  const dest = path.join(home, '.gemini', 'config', 'plugins', 'peer');
  const file = path.join(dest, 'version');
  write(source, 'one');
  write(file, 'one');
  const plugin = (cmd, root) => {
    if (cmd === 'list')
      return JSON.stringify([
        { name: 'peer', enabled: true, path: dest, hooks: ['peer-successor'], skills: PACKAGE_SKILLS },
      ]);
    assert.equal(cmd, 'install');
    fs.copyFileSync(path.join(root, 'version'), file);
  };
  const plan = () => packagePlan({ host: { home }, sourceRoot: home, out: { info: () => {} }, plugin });
  assert.equal(plan().ready, true);
  plan().apply();
  write(source, 'two');
  assert.equal(plan().ready, false);
  assert.equal(fs.readFileSync(file, 'utf8'), 'one');
  plan().apply();
  assert.equal(plan().ready, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
});

test('a managed Antigravity package refreshes when the checkout adds a skill', (t) => {
  const { home } = fixture(t);
  const source = path.join(home, 'plugins', 'peer', 'version');
  const dest = path.join(home, '.gemini', 'config', 'plugins', 'peer');
  const file = path.join(dest, 'version');
  write(source, 'one');
  write(file, 'one');
  let skills = PACKAGE_SKILLS;
  const plugin = (cmd, root) => {
    if (cmd === 'list')
      return JSON.stringify([{ name: 'peer', enabled: true, path: dest, hooks: ['peer-successor'], skills }]);
    assert.equal(cmd, 'install');
    fs.copyFileSync(path.join(root, 'version'), file);
    skills = PACKAGE_SKILLS;
  };
  const plan = () => packagePlan({ host: { home }, sourceRoot: home, out: { info: () => {} }, plugin });
  plan().apply();
  // The installed copy predates the newest skill, so it cannot list it yet.
  write(source, 'two');
  skills = PACKAGE_SKILLS.slice(0, -1);
  const refresh = plan();
  assert.equal(refresh.ready, false);
  refresh.apply();
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.equal(plan().ready, true);
  // A package that matches the checkout must still list every skill.
  skills = PACKAGE_SKILLS.slice(0, -1);
  assert.throws(plan, /Expected the enabled local peer package/);
  // A refresh never replaces a disabled or relocated registration.
  write(source, 'three');
  for (const entry of [{ enabled: false }, { path: path.join(home, 'elsewhere') }]) {
    const list = () =>
      JSON.stringify([{ name: 'peer', enabled: true, path: dest, hooks: ['peer-successor'], skills, ...entry }]);
    assert.throws(
      () => packagePlan({ host: { home }, sourceRoot: home, out: { info: () => {} }, plugin: list }),
      /Expected/,
    );
  }
});

test('mixed mode removes only linked Antigravity hooks and verifies package identity before refresh', (t) => {
  const { run, mixed, shared, claude, home, hooks, log } = fixture(t);
  const config = path.join(home, '.gemini', 'config');
  const settings = path.join(config, 'hooks.json');
  const dest = path.join(config, 'plugins', 'peer');
  write(settings, JSON.stringify({ personal: {} }));
  for (const dir of [shared, claude]) write(path.join(dir, 'orchestration', 'SKILL.md'));
  assert.equal(run('install'), 0);
  const codex = fs.readFileSync(hooks, 'utf8');
  const original = fs.readFileSync(settings, 'utf8');
  let installs = 0;
  const plugin = (cmd, source) => {
    if (cmd === 'list')
      return JSON.stringify(
        installs
          ? [{ name: 'peer', enabled: true, path: dest, hooks: ['peer-successor'], skills: PACKAGE_SKILLS }]
          : [],
      );
    assert.equal(cmd, 'install');
    installs++;
    fs.cpSync(source, dest, { recursive: true });
  };
  assert.equal(mixed(plugin, 'install', '--preview'), 0);
  assert.equal(fs.readFileSync(settings, 'utf8'), original);
  assert.equal(installs, 0);
  assert.equal(mixed(plugin, 'doctor'), 1);
  assert.ok(log.some((line) => line.includes('needs updating')));
  assert.equal(mixed(plugin, 'install'), 0, log.join('\n'));
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)), { personal: {} });
  assert.equal(mixed(plugin, 'doctor'), 0, log.join('\n'));
  assert.equal(mixed(plugin, 'update'), 0);
  assert.equal(installs, 1);
  assert.equal(fs.readFileSync(hooks, 'utf8'), codex);
  assert.ok(log.some((line) => line.includes('antigravity: skill loading not verified')));
  const file = path.join(dest, 'README.md');
  write(file, 'local edit');
  assert.equal(mixed(plugin, 'update'), 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'local edit');
});

test('hooks-only removal preserves shared links and both reviewer link folders migrate safely', (t) => {
  const { home, shared, old, installOld, run } = fixture(t);
  installOld();
  const names = ['grok', 'copilot'].map((engine) => path.join(home, '.' + engine, 'skills', 'peer-review'));
  for (const dest of names) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(path.join(old, 'skills', 'peer-review'), dest, 'junction');
  }
  assert.equal(run('migrate', '--from', old, '--preview'), 0);
  for (const dest of names) assert.ok(fs.existsSync(dest));
  assert.equal(run('migrate', '--from', old), 0);
  for (const dest of names) assert.equal(fs.existsSync(dest), false);
  assert.equal(run('unlink-hooks', '--engine', 'antigravity'), 0);
  assert.ok(fs.existsSync(path.join(shared, 'peer-review', 'SKILL.md')));
  assert.equal(fs.existsSync(path.join(home, '.gemini', 'config', HOOK_RECEIPT_NAME)), false);
  assert.ok(fs.existsSync(path.join(home, '.codex', HOOK_RECEIPT_NAME)));
});

test('only unregistered Claude caches with orphan markers are advisory', (t) => {
  const { home, run, log } = fixture(t);
  const plugins = path.join(home, '.claude', 'plugins');
  const registry = path.join(plugins, 'installed_plugins.json');
  write(path.join(plugins, 'cache', 'peer', 'peer', '0.2.0', '.orphaned_at'));
  write(registry, JSON.stringify({ plugins: { 'peer@peer': [{}] } }));
  assert.equal(run('install', '--preview'), 1);
  write(registry, JSON.stringify({ plugins: {} }));
  assert.equal(run('install', '--preview'), 0);
  assert.ok(log.some((line) => line.includes('orphaned Claude cache')));
});
