// Engine detection, explicit --engine overrides, shared ~/.agents/skills
// deduplication, hook scoping and zero-engine refusal for tools/install.mjs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { test } from '../test-support/links.mjs';
import { fileURLToPath } from 'node:url';
import {
  commandOnPath,
  deduplicateSkillScopes,
  detectEngines,
  EngineEnvironmentError,
  HOOK_RECEIPT_NAME,
  INSTALL_ENGINES,
  mergeSkillScopes,
  providerWarnings,
  resolveEngines,
  sharedUnlinkConflicts,
  supportHookScopes,
  unsupportedHookNotes,
} from '../lib/install-engines.mjs';
import { runInstall } from '../install.mjs';
import * as pathsModule from '../lib/paths.mjs';
import * as installLib from '../lib/install.mjs';
import { PACKAGE_SKILLS, SKILL_SETS, WORKFLOW_SKILLS, WRITING_SKILLS } from '../lib/install.mjs';

/** Links created by `link workflow`, which also installs its writing dependency. */
const WORKFLOW_INSTALL_SIZE = SKILL_SETS.workflow.skills.length + SKILL_SETS.writing.skills.length;

const root = fs.realpathSync.native(path.resolve(fileURLToPath(new URL('../../', import.meta.url))));
const installer = path.join(root, 'tools', 'install.mjs');
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw engines é-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function runCli(home, args, envOverrides = {}, { cwd } = {}) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PATH: '',
    Path: '',
    CODEX_HOME: '',
    CLAUDE_CONFIG_DIR: '',
    ...envOverrides,
  };
  if (!Object.hasOwn(envOverrides, 'COPILOT_HOME')) delete env.COPILOT_HOME;
  return spawnSync(process.execPath, [installer, ...args], { cwd, env, encoding: 'utf8' });
}

test('detectEngines recognizes CLI on PATH, config directories, ownership receipts and existing links', () => {
  const home = path.join(scratch, 'detect-signals');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', HOOK_RECEIPT_NAME), '{}');
  const host = { platform: process.platform, env: {}, home };

  const detected = detectEngines({
    host,
    sourceRoot: root,
    hasCommand: (cmd) => cmd === 'claude',
  });

  assert.deepEqual(
    detected.engines.map((entry) => [entry.id, entry.reasons]),
    [
      ['codex', ['config directory', 'existing ownership receipt']],
      ['claude', ["cli 'claude' on PATH"]],
      ['antigravity', ['config directory']],
    ],
  );
  assert.deepEqual(detected.skipped, [{ id: 'copilot', reason: 'not detected' }]);
  // Codex and Antigravity share ~/.agents/skills and deduplicate to one scope.
  assert.equal(detected.skillScopes.length, 2);
  assert.deepEqual(detected.skillScopes[0].engines, ['codex', 'antigravity']);
  assert.deepEqual(detected.skillScopes[1].engines, ['claude']);
  assert.deepEqual(detected.hookEngines, ['codex', 'claude', 'antigravity']);
});

test('detectEngines simulates Windows Path/PATHEXT lookup and deduplicates shared scopes across platforms', () => {
  const fakeFiles = new Set(['c:\\tools\\agy.cmd', 'c:\\tools\\claude.exe']);
  const fakeFs = {
    statSync(target) {
      if (fakeFiles.has(target.toLowerCase())) return { isFile: () => true, isDirectory: () => false };
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
    accessSync() {},
  };
  const winHost = {
    platform: 'win32',
    env: { Path: 'C:\\Tools', PATHEXT: '.EXE;.CMD' },
    // external-ref: synthetic home path exercising cross-platform Windows path rules
    home: 'C:\\Users\\a',
  };
  assert.equal(commandOnPath('agy', winHost, fakeFs), true);
  assert.equal(commandOnPath('claude', winHost, fakeFs), true);
  assert.equal(commandOnPath('codex', winHost, fakeFs), false);

  const scopes = deduplicateSkillScopes(['codex', 'antigravity', 'claude'], winHost);
  assert.deepEqual(
    scopes.map((s) => [s.dir, s.engines]),
    [
      // external-ref: synthetic home path exercising cross-platform Windows path rules
      ['C:\\Users\\a\\.agents\\skills', ['codex', 'antigravity']],
      // external-ref: synthetic home path exercising cross-platform Windows path rules
      ['C:\\Users\\a\\.claude\\skills', ['claude']],
    ],
  );

  // Descriptor scopes honor an absolute CLAUDE_CONFIG_DIR and paths.mjs no longer exports a duplicate skillScopes helper.
  const customClaudeScopes = deduplicateSkillScopes(['codex', 'claude'], {
    platform: 'linux',
    env: { CLAUDE_CONFIG_DIR: '/cfg/claude' },
    // external-ref: synthetic Linux home path exercising custom CLAUDE_CONFIG_DIR rules
    home: '/home/a',
  });
  assert.deepEqual(
    customClaudeScopes.map((s) => [s.dir, s.engines]),
    [
      // external-ref: synthetic Linux home path exercising custom CLAUDE_CONFIG_DIR rules
      ['/home/a/.agents/skills', ['codex']],
      ['/cfg/claude/skills', ['claude']],
    ],
  );
  assert.equal('skillScopes' in pathsModule, false, 'unused paths.skillScopes helper is removed');
});

test('scope deduplication shares the merge rules: unique engine IDs in canonical order, directories in first-seen order', () => {
  // external-ref: synthetic Linux home path exercising scope merge rules
  const host = { platform: 'linux', env: {}, home: '/home/a' };
  // external-ref: synthetic Linux home path exercising scope merge rules
  const shared = '/home/a/.agents/skills';
  // external-ref: synthetic Linux home path exercising scope merge rules
  const claude = '/home/a/.claude/skills';

  assert.deepEqual(deduplicateSkillScopes(['antigravity', 'claude', 'codex', 'antigravity'], host), [
    { engine: 'codex', engines: ['codex', 'antigravity'], dir: shared },
    { engine: 'claude', engines: ['claude'], dir: claude },
  ]);
  assert.deepEqual(mergeSkillScopes([{ dir: shared, engines: ['copilot', 'codex', 'copilot'] }], host), [
    { dir: shared, engine: 'codex', engines: ['codex', 'copilot'] },
  ]);
});

test('resolveEngines deduplicates explicit --engine names, expands all, and refuses unknown engines', () => {
  // external-ref: synthetic Linux home path for cross-platform engine-resolution test
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  const deduped = resolveEngines({ requested: ['claude', 'claude', 'antigravity'], host });
  assert.deepEqual(
    deduped.engines.map((e) => e.id),
    ['claude', 'antigravity'],
  );
  assert.deepEqual(
    deduped.skipped.map((e) => e.id),
    ['codex', 'copilot'],
  );

  const all = resolveEngines({ requested: ['all', 'codex'], host });
  assert.deepEqual(
    all.engines.map((e) => e.id),
    ['codex', 'claude', 'antigravity', 'copilot'],
  );
  assert.equal(all.skillScopes.length, 2, 'all deduplicates shared ~/.agents/skills');

  assert.throws(() => resolveEngines({ requested: ['gemini'], host }), /unknown engine 'gemini'/);
});

test('built-in engine descriptors are deeply frozen while replacement descriptor lists resolve cleanly', () => {
  assert.equal(Object.isFrozen(INSTALL_ENGINES), true);
  for (const descriptor of INSTALL_ENGINES) {
    assert.equal(Object.isFrozen(descriptor), true, `descriptor '${descriptor.id}' must be frozen`);
  }
  assert.throws(() => {
    INSTALL_ENGINES[0].hasSupportHooks = false;
  }, TypeError);

  // external-ref: synthetic Linux home path for frozen-descriptor immutability check
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  assert.deepEqual(
    supportHookScopes(host).map((scope) => scope.engine),
    ['codex', 'claude', 'antigravity', 'copilot'],
  );

  const customDescriptors = [
    Object.freeze({
      id: 'custom',
      cli: 'custom',
      hasSupportHooks: true,
      sharedSkillScope: false,
      skillDir: ({ home }) => path.posix.join(home, '.custom', 'skills'),
      configDirs: ({ home }) => [path.posix.join(home, '.custom')],
      hookScope: ({ home }) => ({
        engine: 'custom',
        file: path.posix.join(home, '.custom', 'hooks.json'),
        receiptFile: path.posix.join(home, '.custom', 'receipt.json'),
      }),
      unsupportedHookNote: null,
    }),
  ];
  const resolved = resolveEngines({ requested: ['custom'], host, descriptors: customDescriptors });
  assert.deepEqual(
    resolved.engines.map((entry) => entry.id),
    ['custom'],
  );
  assert.deepEqual(supportHookScopes(host, ['custom'], customDescriptors), [
    {
      engine: 'custom',
      // external-ref: synthetic Linux home path for replacement descriptor check
      file: '/home/tester/.custom/hooks.json',
      // external-ref: synthetic Linux home path for replacement descriptor check
      receiptFile: '/home/tester/.custom/receipt.json',
    },
  ]);
});

test('detectEngines requires directories for config paths and regular files for receipts via injected stat', (t) => {
  // external-ref: synthetic Linux home path for cross-platform stat entry-kind test
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  const entries = new Map([
    // Wrong kinds: file where config dir expected, directory where receipt file expected.
    // external-ref: synthetic Linux path for entry-kind detection test
    ['/home/tester/.claude', 'file'],
    // external-ref: synthetic Linux path for entry-kind detection test
    ['/home/tester/.gemini/config', 'file'],
    // external-ref: synthetic Linux path for entry-kind detection test
    ['/home/tester/.codex', 'dir'],
    // external-ref: synthetic Linux path for entry-kind detection test
    [`/home/tester/.codex/${HOOK_RECEIPT_NAME}`, 'dir'],
  ]);
  const fakeFs = {
    statSync(target) {
      const kind = entries.get(target);
      if (!kind) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      }
      return { isDirectory: () => kind === 'dir', isFile: () => kind === 'file' };
    },
  };

  const detected = detectEngines({
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: fakeFs,
    hasOwnedLink: () => false,
  });
  assert.deepEqual(detected.engines, [{ id: 'codex', reasons: ['config directory'] }]);
  assert.deepEqual(
    detected.skipped.map((entry) => entry.id),
    ['claude', 'antigravity', 'copilot'],
  );

  // Real filesystem symlink-to-valid-target semantics stay preserved via statSync.
  const home = path.join(scratch, 'symlink-targets');
  const realCodex = path.join(scratch, 'real-codex-dir');
  const realReceipt = path.join(scratch, 'real-receipt.json');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(realCodex, { recursive: true });
  fs.writeFileSync(realReceipt, '{}');
  let symlinksAllowed = true;
  try {
    fs.symlinkSync(realCodex, path.join(home, '.codex'), 'junction');
    fs.symlinkSync(realReceipt, path.join(realCodex, HOOK_RECEIPT_NAME));
  } catch (error) {
    if (error.code === 'EPERM') {
      symlinksAllowed = false;
      t.diagnostic(`symlinks unavailable: ${error.message}`);
    } else throw error;
  }
  if (symlinksAllowed) {
    const realDetected = detectEngines({
      host: { platform: process.platform, env: {}, home },
      sourceRoot: root,
      hasCommand: () => false,
      hasOwnedLink: () => false,
    });
    assert.deepEqual(realDetected.engines, [
      { id: 'codex', reasons: ['config directory', 'existing ownership receipt'] },
    ]);
  }
});

test('owned-link detection is injectable for Claude and shared-scope positive, foreign and absent branches', () => {
  // external-ref: synthetic Linux home path for owned-link seam test
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  const absentFs = {
    statSync() {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
  };

  // Claude positive ownership.
  const claudeOwned = detectEngines({
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    hasOwnedLink: (linkPath, targetPath) =>
      // external-ref: synthetic Linux path for owned-link seam test
      linkPath === '/home/tester/.claude/skills/peer-review' && targetPath === '/repo/skills/peer-review',
  });
  assert.deepEqual(claudeOwned.engines, [{ id: 'claude', reasons: ['existing skill links'] }]);

  // Claude foreign or absent ownership (predicate returns false).
  const claudeForeign = detectEngines({
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    hasOwnedLink: (linkPath, targetPath) => targetPath.startsWith('/other-checkout/') && linkPath.includes('.claude'),
  });
  assert.deepEqual(claudeForeign.engines, []);

  // Shared-scope positive ownership (when includeOrphanShared is true).
  const sharedOwned = resolveEngines({
    requested: [],
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    includeOrphanShared: true,
    hasOwnedLink: (linkPath, targetPath) =>
      // external-ref: synthetic Linux path for owned-link seam test
      linkPath === '/home/tester/.agents/skills/peer-review' && targetPath === '/repo/skills/peer-review',
  });
  assert.equal(sharedOwned.orphanedSharedLinks, true);
  assert.deepEqual(sharedOwned.engines, []);
  assert.deepEqual(sharedOwned.hookEngines, []);
  assert.equal(sharedOwned.skillScopes.length, 1);
  // external-ref: synthetic Linux path for owned-link seam test
  assert.equal(sharedOwned.skillScopes[0].dir, '/home/tester/.agents/skills');

  // Shared-scope foreign/absent ownership yields no orphan scope.
  const sharedForeign = resolveEngines({
    requested: [],
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    includeOrphanShared: true,
    hasOwnedLink: () => false,
  });
  assert.equal(sharedForeign.orphanedSharedLinks, false);
  assert.deepEqual(sharedForeign.skillScopes, []);

  // sharedUnlinkConflicts owns the read-only conflict decision for single- and mixed-engine selections.
  const sharedDir = '/home/tester/.agents/skills'; // external-ref: synthetic Linux path for conflict decision test
  // external-ref: synthetic Linux path for CLAUDE_CONFIG_DIR shared-conflict test
  const overrideHost = { ...host, env: { CLAUDE_CONFIG_DIR: '/home/tester/.agents' } };

  // With commands, config and receipt signals absent, sharedUnlinkConflicts forwards injected hasOwnedLink
  // to peer detection and identifies Claude from its owned-link signal on the overlapping shared directory.
  let ownedLinkCalls = 0;
  const detectedByOwnedLink = sharedUnlinkConflicts({
    selectedIds: ['antigravity'],
    scopes: deduplicateSkillScopes(['antigravity'], overrideHost),
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    hasOwnedLink: (dest) => {
      ownedLinkCalls += 1;
      return dest === `${sharedDir}/plan-reviewer`;
    },
  });
  assert.deepEqual(detectedByOwnedLink, [{ dir: sharedDir, peerIds: ['claude'] }]);
  assert.ok(ownedLinkCalls > 9, 'sharedUnlinkConflicts forwards injected hasOwnedLink to peer detection');

  const mixedScopes = deduplicateSkillScopes(['codex', 'claude'], host);
  const conflictWithOwned = sharedUnlinkConflicts({
    selectedIds: ['codex', 'claude'],
    scopes: mixedScopes,
    sets: ['writing'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/write-for-humans`,
  });
  assert.deepEqual(conflictWithOwned, [{ dir: sharedDir, peerIds: ['antigravity'] }]);

  const conflictNoOwned = sharedUnlinkConflicts({
    selectedIds: ['codex', 'claude'],
    scopes: mixedScopes,
    sets: ['writing'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: () => false,
  });
  assert.deepEqual(conflictNoOwned, []);

  // Claude redirected via CLAUDE_CONFIG_DIR onto ~/.agents collides with detected sharing peers.
  const overrideScopes = deduplicateSkillScopes(['claude'], overrideHost);
  const overrideConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: overrideScopes,
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/plan-reviewer`,
  });
  assert.deepEqual(overrideConflict, [{ dir: sharedDir, peerIds: ['antigravity'] }]);

  const overrideNoOwned = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: overrideScopes,
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: () => false,
  });
  assert.deepEqual(overrideNoOwned, []);

  // Unequal spellings compare via injected canonicalPath: aliases match, confirmed absence stays distinct,
  // unexpected lookup errors return an indeterminate conflict only when owned removals exist.
  // external-ref: synthetic Linux path for alias identity seam test
  const aliasHost = { ...host, env: { CLAUDE_CONFIG_DIR: '/home/tester/agents-alias' } };
  const aliasScopes = deduplicateSkillScopes(['claude'], aliasHost);
  // external-ref: synthetic Linux path for alias identity seam test
  const aliasDir = '/home/tester/agents-alias/skills';
  const aliasConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: aliasScopes,
    sets: ['workflow'],
    host: aliasHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${aliasDir}/plan-reviewer`,
    canonicalPath: (target) => (target === aliasDir || target === sharedDir ? sharedDir : null),
  });
  assert.deepEqual(aliasConflict, [{ dir: aliasDir, peerIds: ['antigravity'] }]);

  // Confirmed absence (ENOENT -> null or ENOTDIR error) keeps resolved spelling and does not falsely match.
  const absentConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    // external-ref: synthetic Linux path for confirmed-absence seam test
    hasOwnedLink: (dest) => dest === '/home/tester/.claude/skills/plan-reviewer',
    canonicalPath: (target) => {
      if (target === sharedDir) return null;
      return target;
    },
  });
  assert.deepEqual(absentConflict, []);

  const enotdirConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    // external-ref: synthetic Linux path for ENOTDIR confirmed-absence seam test
    hasOwnedLink: (dest) => dest === '/home/tester/.claude/skills/plan-reviewer',
    canonicalPath: (target) => {
      if (target === sharedDir) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
      return target;
    },
  });
  assert.deepEqual(enotdirConflict, []);

  // Unexpected lookup error (EACCES) refuses when owned removals exist, and is never called when none exist.
  let canonicalCalls = 0;
  const eaccesWithOwned = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    // external-ref: synthetic Linux path for lookup-error seam test
    hasOwnedLink: (dest) => dest === '/home/tester/.claude/skills/plan-reviewer',
    canonicalPath: (target) => {
      canonicalCalls += 1;
      if (target === sharedDir) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return target;
    },
  });
  assert.equal(canonicalCalls > 0, true);
  assert.deepEqual(eaccesWithOwned, [
    {
      // external-ref: synthetic Linux path for lookup-error seam test
      dir: '/home/tester/.claude/skills',
      peerIds: ['antigravity'],
      indeterminate: { path: sharedDir, code: 'EACCES' },
    },
  ]);

  let zeroOwnedCanonicalCalls = 0;
  const eaccesNoOwned = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: () => false,
    canonicalPath: () => {
      zeroOwnedCanonicalCalls += 1;
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    },
  });
  assert.deepEqual(eaccesNoOwned, []);
  assert.equal(zeroOwnedCanonicalCalls, 0, 'zero owned removals must skip directory identity lookups');

  // Detected unselected Claude overlapping ~/.agents/skills (exact or alias) is protected on Antigravity/Codex unlinks.
  const reverseAntigravity = sharedUnlinkConflicts({
    selectedIds: ['antigravity'],
    scopes: deduplicateSkillScopes(['antigravity'], aliasHost),
    sets: ['writing'],
    host: aliasHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'claude',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/write-for-humans`,
    canonicalPath: (target) => (target === aliasDir || target === sharedDir ? sharedDir : null),
  });
  assert.deepEqual(reverseAntigravity, [{ dir: sharedDir, peerIds: ['claude'] }]);

  const reverseCodex = sharedUnlinkConflicts({
    selectedIds: ['codex'],
    scopes: deduplicateSkillScopes(['codex'], overrideHost),
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'claude',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/plan-reviewer`,
  });
  assert.deepEqual(reverseCodex, [{ dir: sharedDir, peerIds: ['claude'] }]);
});

test('CLI refuses with exit 1 when zero engines are detected and creates no files', () => {
  const home = path.join(scratch, 'zero-engines');
  fs.mkdirSync(home, { recursive: true });
  const result = runCli(home, ['link']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no supported engines detected/);
  assert.match(result.stderr, /skipped codex: not detected/);
  assert.match(result.stderr, /skipped claude: not detected/);
  assert.match(result.stderr, /skipped antigravity: not detected/);
  assert.match(result.stderr, /--engine/);
  assert.deepEqual(fs.readdirSync(home), [], 'no directories or files created on zero-engine refusal');
});

test('CLI --engine antigravity links ~/.agents/skills without touching Codex/Claude hooks or printing Codex instructions', () => {
  const home = path.join(scratch, 'agy-only');
  fs.mkdirSync(home, { recursive: true });
  // Relative CODEX_HOME must not block an explicit --engine antigravity run.
  const linked = runCli(home, ['link', '--engine', 'antigravity'], { CODEX_HOME: 'relative/codex' });
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /engines selected: antigravity \(explicit --engine\)/);
  assert.match(linked.stdout, /hooks installed .*\.gemini[/\\]config[/\\]hooks\.json/);
  assert.doesNotMatch(linked.stdout, /developer_instructions/);
  assert.equal(fs.existsSync(path.join(home, '.codex')), false, 'Codex dir untouched');
  assert.equal(fs.existsSync(path.join(home, '.claude')), false, 'Claude dir untouched');
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);

  // Supports --engine before <set> as well.
  const checked = runCli(home, ['check', '--engine', 'antigravity', 'workflow'], { CODEX_HOME: 'relative/codex' });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /hooks ok .*\.gemini[/\\]config[/\\]hooks\.json/);

  // Orphaned shared ~/.agents/skills links must NOT supply a scope to `link`:
  // link refuses zero-engine hosts with no writes, while check/unlink retain reach without hooks.
  fs.rmSync(path.join(home, '.gemini'), { recursive: true });
  const orphanLink = runCli(home, ['link']);
  assert.equal(orphanLink.status, 1);
  assert.match(orphanLink.stderr, /no supported engines detected/);
  assert.equal(fs.existsSync(path.join(home, '.codex')), false);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);

  const orphanCheck = runCli(home, ['check']);
  assert.equal(orphanCheck.status, 0, orphanCheck.stderr);
  assert.match(orphanCheck.stdout, /shared ~\/\.agents\/skills \(existing skill links\)/);
  assert.equal(fs.existsSync(path.join(home, '.codex')), false);

  const unlinked = runCli(home, ['unlink']);
  assert.equal(unlinked.status, 0, unlinked.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, '.agents', 'skills')), []);
});

test('Claude-only link preserves Claude scope and ignores orphaned shared ~/.agents/skills links', () => {
  const home = path.join(scratch, 'claude-with-orphan');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const sharedDir = path.join(home, '.agents', 'skills');
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.symlinkSync(
    path.join(root, 'skills', 'write-for-humans'),
    path.join(sharedDir, 'write-for-humans'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  const linked = runCli(home, ['link', 'writing']);
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /engines detected: claude \(config directory\)/);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'skills')).length, 7);
  assert.deepEqual(
    fs.readdirSync(sharedDir),
    ['write-for-humans'],
    'orphaned shared dir untouched by Claude-only link',
  );
  assert.equal(fs.existsSync(path.join(home, '.codex')), false);
});

test('unlink refuses before changing links or hook settings when an unselected detected sharing peer owns shared skills', () => {
  const home = path.join(scratch, 'shared-protect');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });

  // No-op unlink before any owned links exist proceeds without refusal.
  const noopBefore = runCli(home, ['unlink', 'writing', '--engine', 'antigravity']);
  assert.equal(noopBefore.status, 0, noopBefore.stderr);

  // Link all three detected engines (shared ~/.agents/skills + ~/.claude/skills + Codex & Claude hooks).
  const linked = runCli(home, ['link']);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'skills')).length, PACKAGE_SKILLS.length);

  const codexHooksPath = path.join(home, '.codex', 'hooks.json');
  const codexReceiptPath = path.join(home, '.codex', HOOK_RECEIPT_NAME);
  const claudeSettingsPath = path.join(home, '.claude', 'settings.json');
  const claudeReceiptPath = path.join(home, '.claude', HOOK_RECEIPT_NAME);
  const codexHooksBefore = fs.readFileSync(codexHooksPath, 'utf8');
  const codexReceiptBefore = fs.readFileSync(codexReceiptPath, 'utf8');
  const claudeSettingsBefore = fs.readFileSync(claudeSettingsPath, 'utf8');
  const claudeReceiptBefore = fs.readFileSync(claudeReceiptPath, 'utf8');

  // 1. Codex-only unlink with Antigravity detected refuses before changing any links or hooks.
  const codexOnly = runCli(home, ['unlink', '--engine', 'codex']);
  assert.equal(codexOnly.status, 1);
  assert.match(codexOnly.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);

  // 2. Mixed Codex-plus-Claude unlink with Antigravity detected refuses before changing ANY links or hooks.
  const mixed = runCli(home, ['unlink', '--engine', 'codex', '--engine', 'claude']);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 3. Antigravity-only unlink with Codex detected refuses before changing links or hooks.
  const agyOnly = runCli(home, ['unlink', 'writing', '--engine', 'antigravity']);
  assert.equal(agyOnly.status, 1);
  assert.match(agyOnly.stderr, /refusing unlink.*shared with detected engine\(s\) codex/);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);

  // 4. Claude-only unlink (no shared scope) succeeds without affecting ~/.agents/skills or Codex hooks.
  const claudeOnly = runCli(home, ['unlink', '--engine', 'claude']);
  assert.equal(claudeOnly.status, 0, claudeOnly.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude', 'skills')), []);
  assert.equal(fs.existsSync(claudeReceiptPath), false);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);

  // 5. Intentional unlink naming both sharing engines succeeds cleanly, and repeating is a no-op.
  const bothShared = runCli(home, ['unlink', '--engine', 'codex', '--engine', 'antigravity']);
  assert.equal(bothShared.status, 0, bothShared.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, '.agents', 'skills')), []);
  assert.equal(fs.existsSync(codexReceiptPath), false);

  const noopAfter = runCli(home, ['unlink', 'writing', '--engine', 'antigravity']);
  assert.equal(noopAfter.status, 0, noopAfter.stderr);
});

test('unlink refuses Claude-only removal when CLAUDE_CONFIG_DIR targets detected Antigravity shared skills', () => {
  const home = path.join(scratch, 'claude-override-protect');
  const agentsDir = path.join(home, '.agents');
  const sharedSkillsDir = path.join(agentsDir, 'skills');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: agentsDir };

  // No-owned-removal control: before any owned links exist, unlink proceeds without refusal.
  const noopBefore = runCli(home, ['unlink', 'workflow', '--engine', 'claude'], env);
  assert.equal(noopBefore.status, 0, noopBefore.stderr);

  // Install workflow (and its writing dependency) + Claude hooks under the override directory.
  const linked = runCli(home, ['link', 'workflow', '--engine', 'claude'], env);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, WORKFLOW_INSTALL_SIZE);
  assert.equal(fs.lstatSync(path.join(sharedSkillsDir, 'plan-reviewer')).isSymbolicLink(), true);

  const claudeSettingsPath = path.join(agentsDir, 'settings.json');
  const claudeReceiptPath = path.join(agentsDir, HOOK_RECEIPT_NAME);
  const settingsBefore = fs.readFileSync(claudeSettingsPath, 'utf8');
  const receiptBefore = fs.readFileSync(claudeReceiptPath, 'utf8');

  // 1. Set-scoped Claude-only unlink refuses with exit 1 before changing links, settings or receipt.
  const refusedWorkflow = runCli(home, ['unlink', 'workflow', '--engine', 'claude'], env);
  assert.equal(refusedWorkflow.status, 1);
  assert.match(refusedWorkflow.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.match(refusedWorkflow.stderr, /include antigravity with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, WORKFLOW_INSTALL_SIZE);
  assert.equal(fs.lstatSync(path.join(sharedSkillsDir, 'plan-reviewer')).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), receiptBefore);

  // 2. Full-set Claude-only unlink also refuses before changing links, settings or receipt.
  const refusedAll = runCli(home, ['unlink', '--engine', 'claude'], env);
  assert.equal(refusedAll.status, 1);
  assert.match(refusedAll.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, WORKFLOW_INSTALL_SIZE);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), receiptBefore);

  // 3. Intentional shared removal naming both engines succeeds and cleans up workflow links and receipt.
  const intentionalWorkflow = runCli(
    home,
    ['unlink', 'workflow', '--engine', 'claude', '--engine', 'antigravity'],
    env,
  );
  assert.equal(intentionalWorkflow.status, 0, intentionalWorkflow.stderr);
  assert.equal(fs.existsSync(path.join(sharedSkillsDir, 'plan-reviewer')), false);
  assert.equal(fs.existsSync(claudeReceiptPath), false);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, 7, 'writing dependency links remain intact');

  const intentionalRemaining = runCli(home, ['unlink', '--engine', 'claude', '--engine', 'antigravity'], env);
  assert.equal(intentionalRemaining.status, 0, intentionalRemaining.stderr);
  assert.deepEqual(fs.readdirSync(sharedSkillsDir), []);
});

test('unlink detects symlink and case aliases of ~/.agents/skills and preserves confirmed-absence controls', (t) => {
  // 1. Symlink alias: CLAUDE_CONFIG_DIR -> symlink pointing at ~/.agents.
  const symHome = path.join(scratch, 'claude-symlink-alias');
  const symAgents = path.join(symHome, '.agents');
  const symAlias = path.join(symHome, 'agents-alias');
  fs.mkdirSync(path.join(symHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(symAgents, { recursive: true });
  let symlinksAllowed = true;
  try {
    fs.symlinkSync(symAgents, symAlias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM') {
      symlinksAllowed = false;
      t.diagnostic(`directory symlinks unavailable: ${error.message}`);
    } else throw error;
  }
  if (symlinksAllowed) {
    const symEnv = { CLAUDE_CONFIG_DIR: symAlias };
    const linked = runCli(symHome, ['link', 'workflow', '--engine', 'claude'], symEnv);
    assert.equal(linked.status, 0, linked.stderr);
    const sharedSkills = path.join(symAgents, 'skills');
    const settingsPath = path.join(symAgents, 'settings.json');
    const receiptPath = path.join(symAgents, HOOK_RECEIPT_NAME);
    const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
    const receiptBefore = fs.readFileSync(receiptPath, 'utf8');
    assert.equal(fs.readdirSync(sharedSkills).length, WORKFLOW_INSTALL_SIZE);

    const refused = runCli(symHome, ['unlink', 'workflow', '--engine', 'claude'], symEnv);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
    assert.equal(fs.readdirSync(sharedSkills).length, WORKFLOW_INSTALL_SIZE);
    assert.equal(fs.lstatSync(path.join(sharedSkills, 'plan-reviewer')).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);

    const intentional = runCli(
      symHome,
      ['unlink', 'workflow', '--engine', 'claude', '--engine', 'antigravity'],
      symEnv,
    );
    assert.equal(intentional.status, 0, intentional.stderr);
    assert.equal(fs.existsSync(path.join(sharedSkills, 'plan-reviewer')), false);
    assert.equal(fs.existsSync(receiptPath), false);
    assert.equal(fs.readdirSync(sharedSkills).length, 7);
  }

  // 2. Case-insensitive-volume alias: CLAUDE_CONFIG_DIR=$HOME/.AGENTS on macOS/Windows APFS/NTFS.
  const caseHome = path.join(scratch, 'claude-case-alias');
  const lowerAgents = path.join(caseHome, '.agents');
  const upperAgents = path.join(caseHome, '.AGENTS');
  fs.mkdirSync(path.join(caseHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(lowerAgents, { recursive: true });
  if (fs.existsSync(upperAgents)) {
    const caseEnv = { CLAUDE_CONFIG_DIR: upperAgents };
    const linked = runCli(caseHome, ['link', 'workflow', '--engine', 'claude'], caseEnv);
    assert.equal(linked.status, 0, linked.stderr);
    const sharedSkills = path.join(lowerAgents, 'skills');
    const settingsPath = path.join(lowerAgents, 'settings.json');
    const receiptPath = path.join(lowerAgents, HOOK_RECEIPT_NAME);
    const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
    const receiptBefore = fs.readFileSync(receiptPath, 'utf8');
    assert.equal(fs.readdirSync(sharedSkills).length, WORKFLOW_INSTALL_SIZE);

    const refused = runCli(caseHome, ['unlink', 'workflow', '--engine', 'claude'], caseEnv);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
    assert.equal(fs.readdirSync(sharedSkills).length, WORKFLOW_INSTALL_SIZE);
    assert.equal(fs.lstatSync(path.join(sharedSkills, 'plan-reviewer')).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);

    const intentional = runCli(
      caseHome,
      ['unlink', 'workflow', '--engine', 'claude', '--engine', 'antigravity'],
      caseEnv,
    );
    assert.equal(intentional.status, 0, intentional.stderr);
    assert.equal(fs.existsSync(path.join(sharedSkills, 'plan-reviewer')), false);
    assert.equal(fs.existsSync(receiptPath), false);
    assert.equal(fs.readdirSync(sharedSkills).length, 7);
  } else {
    t.diagnostic('volume is case-sensitive; skipping live OS case-alias probe');
  }

  // 3. Confirmed-absence controls (ENOENT and ENOTDIR on detected peer's ~/.agents/skills) still allow isolated Claude unlink.
  const enoentHome = path.join(scratch, 'claude-peer-enoent');
  fs.mkdirSync(path.join(enoentHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(enoentHome, '.claude'), { recursive: true });
  assert.equal(runCli(enoentHome, ['link', 'workflow', '--engine', 'claude']).status, 0);
  const enoentUnlink = runCli(enoentHome, ['unlink', 'workflow', '--engine', 'claude']);
  assert.equal(enoentUnlink.status, 0, enoentUnlink.stderr);
  assert.equal(fs.existsSync(path.join(enoentHome, '.claude', HOOK_RECEIPT_NAME)), false);

  const enotdirHome = path.join(scratch, 'claude-peer-enotdir');
  fs.mkdirSync(path.join(enotdirHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(enotdirHome, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(enotdirHome, '.agents'), 'not-a-directory');
  assert.equal(runCli(enotdirHome, ['link', 'workflow', '--engine', 'claude']).status, 0);
  const enotdirUnlink = runCli(enotdirHome, ['unlink', 'workflow', '--engine', 'claude']);
  assert.equal(enotdirUnlink.status, 0, enotdirUnlink.stderr);
  assert.equal(fs.existsSync(path.join(enotdirHome, '.claude', HOOK_RECEIPT_NAME)), false);
});

test('unlink refuses with diagnostics on unexpected directory-identity lookup errors only when owned links would be removed', () => {
  const home = path.join(scratch, 'lookup-error-control');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const host = { platform: process.platform, env: {}, home };
  const makeOut = () => {
    const stdout = [];
    const stderr = [];
    return {
      stdout,
      stderr,
      info: (line) => stdout.push(line),
      error: (line) => stderr.push(line),
    };
  };

  // Without owned removals, an unexpected lookup error must not block unlink or invoke canonicalPath.
  let preLinkCalls = 0;
  const noOwnedOut = makeOut();
  const noOwnedStatus = runInstall(['unlink', 'workflow', '--engine', 'claude'], {
    host,
    sourceRoot: root,
    out: noOwnedOut,
    hasCommand: () => false,
    canonicalPath: () => {
      preLinkCalls += 1;
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    },
  });
  assert.equal(noOwnedStatus, 0, noOwnedOut.stderr.join('\n'));
  assert.equal(preLinkCalls, 0);

  // Link workflow for Claude, then trigger an unexpected EACCES lookup error on Antigravity's ~/.agents/skills.
  const linkOut = makeOut();
  assert.equal(
    runInstall(['link', 'workflow', '--engine', 'claude'], {
      host,
      sourceRoot: root,
      out: linkOut,
      hasCommand: () => false,
    }),
    0,
    linkOut.stderr.join('\n'),
  );
  const claudeSkillsDir = path.join(home, '.claude', 'skills');
  const agentsSkillsDir = path.join(home, '.agents', 'skills');
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const receiptPath = path.join(home, '.claude', HOOK_RECEIPT_NAME);
  const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
  const receiptBefore = fs.readFileSync(receiptPath, 'utf8');

  const failOut = makeOut();
  const failStatus = runInstall(['unlink', 'workflow', '--engine', 'claude'], {
    host,
    sourceRoot: root,
    out: failOut,
    hasCommand: () => false,
    canonicalPath: (target) => {
      if (target === agentsSkillsDir) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return fs.realpathSync.native(target);
    },
  });
  assert.equal(failStatus, 1);
  const errText = failOut.stderr.join('\n');
  assert.match(errText, /refusing unlink: cannot verify whether/);
  assert.match(errText, /antigravity/);
  assert.equal(errText.includes(claudeSkillsDir), true, 'error names removal directory');
  assert.equal(errText.includes(agentsSkillsDir), true, 'error names failed path');
  assert.match(errText, /EACCES/);
  assert.match(errText, /no skill links or hook settings were changed/);
  assert.equal(fs.readdirSync(claudeSkillsDir).length, WORKFLOW_INSTALL_SIZE);
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);
});

test('unlink protects a detected unselected Claude install overlapping the shared skills directory', () => {
  const home = path.join(scratch, 'claude-peer-protect');
  const agentsDir = path.join(home, '.agents');
  const sharedSkillsDir = path.join(agentsDir, 'skills');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(agentsDir, { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: agentsDir };

  // No-owned-removal controls before linking succeed cleanly.
  assert.equal(runCli(home, ['unlink', 'writing', '--engine', 'antigravity'], env).status, 0);
  assert.equal(runCli(home, ['unlink', 'workflow', '--engine', 'codex'], env).status, 0);

  // Link all three detected engines (Claude shares ~/.agents/skills via CLAUDE_CONFIG_DIR).
  const linked = runCli(home, ['link'], env);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);

  const codexHooksPath = path.join(home, '.codex', 'hooks.json');
  const codexReceiptPath = path.join(home, '.codex', HOOK_RECEIPT_NAME);
  const claudeSettingsPath = path.join(agentsDir, 'settings.json');
  const claudeReceiptPath = path.join(agentsDir, HOOK_RECEIPT_NAME);
  const codexHooksBefore = fs.readFileSync(codexHooksPath, 'utf8');
  const codexReceiptBefore = fs.readFileSync(codexReceiptPath, 'utf8');
  const claudeSettingsBefore = fs.readFileSync(claudeSettingsPath, 'utf8');
  const claudeReceiptBefore = fs.readFileSync(claudeReceiptPath, 'utf8');

  // 1. Antigravity-only unlink refuses naming codex and claude before changing links or hooks.
  const agyOnly = runCli(home, ['unlink', 'writing', '--engine', 'antigravity'], env);
  assert.equal(agyOnly.status, 1);
  assert.match(agyOnly.stderr, /refusing unlink.*shared with detected engine\(s\) codex, claude/);
  assert.match(agyOnly.stderr, /include codex, claude with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 2. Codex-only unlink refuses naming claude and antigravity before changing links or Codex/Claude hooks.
  const codexOnly = runCli(home, ['unlink', 'workflow', '--engine', 'codex'], env);
  assert.equal(codexOnly.status, 1);
  assert.match(codexOnly.stderr, /refusing unlink.*shared with detected engine\(s\) claude, antigravity/);
  assert.match(codexOnly.stderr, /include claude, antigravity with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 3. Mixed Codex + Antigravity unlink still refuses because detected Claude overlaps ~/.agents/skills.
  const mixedNoClaude = runCli(home, ['unlink', '--engine', 'codex', '--engine', 'antigravity'], env);
  assert.equal(mixedNoClaude.status, 1);
  assert.match(mixedNoClaude.stderr, /refusing unlink.*shared with detected engine\(s\) claude/);
  assert.match(mixedNoClaude.stderr, /include claude with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 4. Intentional cleanup including all overlapping engines succeeds cleanly.
  const intentionalAll = runCli(
    home,
    ['unlink', '--engine', 'codex', '--engine', 'claude', '--engine', 'antigravity'],
    env,
  );
  assert.equal(intentionalAll.status, 0, intentionalAll.stderr);
  assert.deepEqual(fs.readdirSync(sharedSkillsDir), []);
  assert.equal(fs.existsSync(codexReceiptPath), false);
  assert.equal(fs.existsSync(claudeReceiptPath), false);

  // 5. Antigravity-only with ONLY Claude overlapping (no Codex present) also refuses naming claude alone,
  //    while an isolated Claude config dir is unaffected.
  const agyClaudeHome = path.join(scratch, 'agy-claude-only');
  const agyAgentsDir = path.join(agyClaudeHome, '.agents');
  fs.mkdirSync(path.join(agyClaudeHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(agyAgentsDir, { recursive: true });
  const agyEnv = { CLAUDE_CONFIG_DIR: agyAgentsDir };
  assert.equal(runCli(agyClaudeHome, ['link', '--engine', 'antigravity', '--engine', 'claude'], agyEnv).status, 0);
  const agyRefused = runCli(agyClaudeHome, ['unlink', 'writing', '--engine', 'antigravity'], agyEnv);
  assert.equal(agyRefused.status, 1);
  assert.match(agyRefused.stderr, /refusing unlink.*shared with detected engine\(s\) claude/);
  assert.equal(fs.readdirSync(path.join(agyAgentsDir, 'skills')).length, PACKAGE_SKILLS.length);

  // Isolated Claude control: separate CLAUDE_CONFIG_DIR does not block Antigravity-only unlink.
  const isolatedHome = path.join(scratch, 'agy-isolated-claude');
  const isolatedClaudeDir = path.join(isolatedHome, 'isolated-claude');
  fs.mkdirSync(path.join(isolatedHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(isolatedClaudeDir, { recursive: true });
  const isoEnv = { CLAUDE_CONFIG_DIR: isolatedClaudeDir };
  assert.equal(runCli(isolatedHome, ['link'], isoEnv).status, 0);
  const agyIsolatedUnlink = runCli(isolatedHome, ['unlink', '--engine', 'antigravity'], isoEnv);
  assert.equal(agyIsolatedUnlink.status, 0, agyIsolatedUnlink.stderr);
  assert.deepEqual(fs.readdirSync(path.join(isolatedHome, '.agents', 'skills')), []);
  assert.equal(fs.readdirSync(path.join(isolatedClaudeDir, 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.existsSync(path.join(isolatedClaudeDir, HOOK_RECEIPT_NAME)), true);
});

test('CLI rejects unknown --engine values and unknown flags with exit 2', () => {
  const home = path.join(scratch, 'bad-flags');
  fs.mkdirSync(home, { recursive: true });
  const badEngine = runCli(home, ['link', '--engine', 'gemini']);
  assert.equal(badEngine.status, 2);
  assert.match(badEngine.stderr, /unknown engine 'gemini'/);

  const badFlag = runCli(home, ['link', '--unknown']);
  assert.equal(badFlag.status, 2);
});

test('copilot links the shared ~/.agents/skills by default, $COPILOT_HOME/skills for an absolute home, and manages its dedicated successor hook file', () => {
  // external-ref: synthetic macOS home and Copilot home paths for descriptor resolution
  const home = '/Users/tester';
  const unset = { platform: 'darwin', env: {}, home };
  const copilot = resolveEngines({ requested: ['copilot'], host: unset });
  assert.deepEqual(copilot.engines, [{ id: 'copilot', reasons: ['explicit --engine'] }]);
  assert.deepEqual(copilot.skillScopes, [
    { engine: 'copilot', engines: ['copilot'], dir: path.posix.join(home, '.agents', 'skills') },
  ]);
  assert.deepEqual(copilot.hookEngines, ['copilot']);
  assert.deepEqual(supportHookScopes(unset, ['copilot']), [
    {
      engine: 'copilot',
      file: path.posix.join(home, '.copilot', 'hooks', 'peer-successor.json'),
      receiptFile: path.posix.join(home, '.copilot', HOOK_RECEIPT_NAME),
    },
  ]);
  assert.deepEqual(
    supportHookScopes({ platform: 'win32', env: {}, home: simulatedWindowsHome }, ['copilot'])[0].file,
    path.win32.join(simulatedWindowsHome, '.copilot', 'hooks', 'peer-successor.json'),
  );

  // One physical shared directory, counted once, whichever engines read it.
  const shared = resolveEngines({ requested: ['copilot', 'codex', 'antigravity'], host: unset });
  assert.deepEqual(
    shared.skillScopes.map((scope) => [scope.dir, scope.engines]),
    [[path.posix.join(home, '.agents', 'skills'), ['codex', 'antigravity', 'copilot']]],
  );
  assert.deepEqual(shared.hookEngines, ['codex', 'antigravity', 'copilot']);

  const customHome = path.posix.join(home, 'dev-copilot');
  const custom = { platform: 'darwin', env: { COPILOT_HOME: customHome }, home };
  assert.deepEqual(
    resolveEngines({ requested: ['copilot'], host: custom }).skillScopes.map((scope) => scope.dir),
    [path.posix.join(customHome, 'skills')],
  );

  const all = resolveEngines({ requested: ['all'], host: unset });
  assert.deepEqual(
    all.engines.map((entry) => entry.id),
    ['codex', 'claude', 'antigravity', 'copilot'],
  );

  assert.deepEqual(unsupportedHookNotes(['copilot']), []);
});

test('COPILOT_HOME rejects empty or relative overrides before mutation, keeps unrelated explicit engines independent, deduplicates aliases, and guards shared unlinks', () => {
  // 1. Empty, whitespace, and relative COPILOT_HOME fail with exit 1 before any mutation when Copilot is resolved.
  for (const [label, badHome] of [
    ['empty', ''],
    ['whitespace', '   '],
    ['relative', 'relative/copilot'],
  ]) {
    const home = path.join(scratch, `bad-copilot-home-${label}`);
    fs.mkdirSync(home, { recursive: true });
    const explicit = runCli(home, ['link', '--engine', 'copilot'], { COPILOT_HOME: badHome });
    assert.equal(explicit.status, 1, `${label}: expected exit 1, got ${explicit.status}\n${explicit.stderr}`);
    assert.match(explicit.stderr, /COPILOT_HOME/);
    assert.equal(fs.existsSync(path.join(home, '.agents')), false, `${label}: must not mutate ~/.agents`);
    assert.equal(fs.existsSync(path.join(home, '.copilot')), false, `${label}: must not mutate ~/.copilot`);

    // Auto-detection also refuses invalid COPILOT_HOME before mutation.
    const auto = runCli(home, ['link'], { COPILOT_HOME: badHome });
    assert.equal(auto.status, 1, `${label} auto: expected exit 1, got ${auto.status}\n${auto.stderr}`);
    assert.match(auto.stderr, /COPILOT_HOME/);
  }

  // 2. Unrelated explicit operation (link --engine claude) stays independent of an invalid COPILOT_HOME.
  const unrelatedHome = path.join(scratch, 'copilot-unrelated-claude');
  fs.mkdirSync(unrelatedHome, { recursive: true });
  const claudeOnly = runCli(unrelatedHome, ['link', 'writing', '--engine', 'claude'], {
    COPILOT_HOME: 'relative/ignored-for-claude',
  });
  assert.equal(claudeOnly.status, 0, claudeOnly.stderr);
  assert.equal(fs.existsSync(path.join(unrelatedHome, '.claude', 'skills', 'write-for-humans')), true);
  assert.equal(fs.existsSync(path.join(unrelatedHome, '.agents')), false);

  // 3. Symlink alias between COPILOT_HOME and ~/.agents deduplicates to one physical skill scope.
  const aliasHome = path.join(scratch, 'copilot-alias-home');
  const agentsDir = path.join(aliasHome, '.agents');
  const copilotAlias = path.join(aliasHome, 'copilot-alias');
  fs.mkdirSync(path.join(agentsDir, 'skills'), { recursive: true });
  fs.symlinkSync(agentsDir, copilotAlias, process.platform === 'win32' ? 'junction' : 'dir');
  const aliasHost = { platform: process.platform, env: { COPILOT_HOME: copilotAlias }, home: aliasHome };
  const aliasResolved = resolveEngines({ requested: ['codex', 'copilot'], host: aliasHost });
  assert.equal(aliasResolved.skillScopes.length, 1, 'physical symlink alias must be counted once');
  assert.deepEqual(aliasResolved.skillScopes[0].engines, ['codex', 'copilot']);

  // 4. Shared-directory unlink guard: Codex-only unlink refuses when Copilot is detected,
  // and refuses fail-closed when COPILOT_HOME is invalid and owned shared links exist.
  const guardHome = path.join(scratch, 'copilot-unlink-guard');
  fs.mkdirSync(path.join(guardHome, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(guardHome, '.copilot'), { recursive: true });
  assert.equal(runCli(guardHome, ['link']).status, 0);

  const codexOnlyUnlink = runCli(guardHome, ['unlink', '--engine', 'codex']);
  assert.equal(codexOnlyUnlink.status, 1, 'Codex-only unlink must refuse when Copilot is detected');
  assert.match(codexOnlyUnlink.stderr, /copilot/);
  assert.equal(fs.existsSync(path.join(guardHome, '.agents', 'skills', 'peer-review')), true);
  assert.equal(fs.existsSync(path.join(guardHome, '.codex', HOOK_RECEIPT_NAME)), true);

  const invalidHomeUnlink = runCli(guardHome, ['unlink', '--engine', 'codex'], {
    COPILOT_HOME: 'relative/bad',
  });
  assert.equal(invalidHomeUnlink.status, 1, 'Codex-only unlink must refuse fail-closed on invalid COPILOT_HOME');
  assert.match(invalidHomeUnlink.stderr, /COPILOT_HOME/);
  assert.equal(fs.existsSync(path.join(guardHome, '.agents', 'skills', 'peer-review')), true);
  assert.equal(fs.existsSync(path.join(guardHome, '.codex', HOOK_RECEIPT_NAME)), true);
});

test('COPILOT_HOME padded with leading or trailing whitespace is refused before mutation with an explanation', () => {
  for (const [label, pad] of [
    ['leading', (value) => ` ${value}`],
    ['trailing', (value) => `${value} `],
  ]) {
    const home = path.join(scratch, `padded-copilot-home-${label}`);
    const cwd = path.join(scratch, `padded-copilot-cwd-${label}`);
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    const target = path.join(home, 'dev-copilot');
    const padded = pad(target);
    for (const args of [['link', '--engine', 'copilot'], ['link']]) {
      const result = runCli(home, args, { COPILOT_HOME: padded }, { cwd });
      const context = `${label} ${args.join(' ')}`;
      assert.equal(result.status, 1, `${context}: expected exit 1, got ${result.status}\n${result.stderr}`);
      assert.match(result.stderr, /COPILOT_HOME/);
      assert.ok(
        result.stderr.includes('COPILOT_HOME must be an absolute path without leading or trailing whitespace'),
        `${context}: refusal must state the whitespace rule\n${result.stderr}`,
      );
      assert.ok(result.stderr.includes(JSON.stringify(padded)), `${context}: refusal must quote the value`);
      assert.match(result.stderr, /unset it to use ~\/\.copilot with the shared ~\/\.agents\/skills/);
      assert.equal(fs.existsSync(path.join(home, '.agents')), false, `${context}: must not create ~/.agents`);
      assert.equal(fs.existsSync(path.join(home, '.copilot')), false, `${context}: must not create ~/.copilot`);
      assert.equal(fs.existsSync(target), false, `${context}: must not create the unpadded home`);
      assert.equal(fs.existsSync(path.resolve(cwd, padded)), false, `${context}: must not create the padded home`);
      assert.deepEqual(fs.readdirSync(cwd), [], `${context}: must not write in the working directory`);
    }
  }
});

test('copilot check warns about other possible skill providers without failing or changing them', () => {
  const home = path.join(scratch, 'copilot-overlap');
  const copilotDir = path.join(home, '.copilot');
  fs.mkdirSync(copilotDir, { recursive: true });
  assert.equal(runCli(home, ['link', '--engine', 'copilot']).status, 0);
  const shared = path.join(home, '.agents', 'skills');
  assert.equal(fs.lstatSync(path.join(shared, 'peer-review')).isSymbolicLink(), true);

  const clean = runCli(home, ['check', '--engine', 'copilot']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.doesNotMatch(clean.stdout + clean.stderr, /^warning/m, 'no other provider, no warning');

  // A same-named personal skill in the default Copilot home and an installed Peer plugin.
  const personal = path.join(copilotDir, 'skills', 'peer-review');
  fs.mkdirSync(personal, { recursive: true });
  fs.writeFileSync(path.join(personal, 'SKILL.md'), '---\nname: peer-review\n---\n');
  const plugin = path.join(copilotDir, 'installed-plugins', 'peer', 'peer');
  fs.mkdirSync(path.join(plugin, 'skills'), { recursive: true });
  const before = fs.readdirSync(copilotDir, { recursive: true }).sort();

  const overlap = runCli(home, ['check', '--engine', 'copilot']);
  const output = overlap.stdout + overlap.stderr;
  assert.equal(overlap.status, 0, `another possible provider is a warning, not a failed check\n${output}`);
  assert.match(output, new RegExp(`^warning .*${personal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'));
  assert.match(output, new RegExp(`^warning .*${plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'));
  assert.match(output, /copilot skill list/);
  assert.match(output, /copilot plugin list/);
  assert.deepEqual(fs.readdirSync(copilotDir, { recursive: true }).sort(), before, 'diagnostics change nothing');

  // Copilot CLI 1.0.117 did not read ~/.agents/skills with a separate absolute home; setting
  // COPILOT_HOME to ~/.copilot itself was not tested. The installer applies that to every absolute
  // home: shared links do not trigger an inactive provider warning, while a local Peer plugin in
  // $COPILOT_HOME still warns.
  const custom = path.join(home, 'dev-copilot');
  fs.mkdirSync(custom);
  assert.equal(runCli(home, ['link', '--engine', 'copilot'], { COPILOT_HOME: custom }).status, 0);
  const dedicated = runCli(home, ['check', '--engine', 'copilot'], { COPILOT_HOME: custom });
  assert.equal(dedicated.status, 0, dedicated.stderr);
  assert.doesNotMatch(
    dedicated.stdout + dedicated.stderr,
    /^warning /m,
    `explicit COPILOT_HOME must not warn about inactive ~/.agents/skills:\n${dedicated.stdout}${dedicated.stderr}`,
  );
  const customPlugin = path.join(custom, 'installed-plugins', 'peer', 'peer');
  fs.mkdirSync(path.join(customPlugin, 'skills'), { recursive: true });
  const dedicatedPlugin = runCli(home, ['check', '--engine', 'copilot'], { COPILOT_HOME: custom });
  assert.equal(dedicatedPlugin.status, 0, dedicatedPlugin.stderr);
  assert.match(
    dedicatedPlugin.stdout + dedicatedPlugin.stderr,
    new RegExp(`^warning .*${customPlugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'),
  );
});

test('copilot reports effective destinations, enforces shared-link detection/ownership/unlink lifecycle, and stays isolated from other engines', () => {
  // 1. Explicit default home ($HOME/.copilot) links into $HOME/.copilot/skills, prints effective destination,
  // installs the dedicated successor hook file for workflow (not writing), and prints no Codex instructions.
  const home = path.join(scratch, 'copilot-lifecycle');
  fs.mkdirSync(home, { recursive: true });
  const explicitDefault = path.join(home, '.copilot');
  const writeLink = runCli(home, ['link', 'writing', '--engine', 'copilot'], { COPILOT_HOME: explicitDefault });
  assert.equal(writeLink.status, 0, writeLink.stderr);
  assert.match(
    writeLink.stdout,
    new RegExp(`^scopes\\s+.*${path.join(explicitDefault, 'skills').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'),
  );
  assert.doesNotMatch(writeLink.stdout, /hooks note copilot/);
  assert.doesNotMatch(writeLink.stdout, /developer_instructions/);

  const wfLink = runCli(home, ['link', 'workflow', '--engine', 'copilot'], { COPILOT_HOME: explicitDefault });
  assert.equal(wfLink.status, 0, wfLink.stderr);
  assert.match(wfLink.stdout, /^hooks installed .*peer-successor\.json/m);
  assert.doesNotMatch(wfLink.stdout, /developer_instructions/);
  assert.deepEqual(fs.readdirSync(path.join(explicitDefault, 'hooks')), ['peer-successor.json']);
  assert.equal(fs.existsSync(path.join(explicitDefault, HOOK_RECEIPT_NAME)), true);

  // Unlink workflow leaves writing skills intact.
  const wfUnlink = runCli(home, ['unlink', 'workflow', '--engine', 'copilot'], { COPILOT_HOME: explicitDefault });
  assert.equal(wfUnlink.status, 0, wfUnlink.stderr);
  assert.equal(fs.existsSync(path.join(explicitDefault, 'skills', 'peer-review')), false);
  assert.equal(fs.existsSync(path.join(explicitDefault, 'skills', 'write-for-humans')), true);

  // Unlink remaining writing skills, then repeat as a no-op that still reports effective destination.
  assert.equal(runCli(home, ['unlink', '--engine', 'copilot'], { COPILOT_HOME: explicitDefault }).status, 0);
  const noopUnlink = runCli(home, ['unlink', '--engine', 'copilot'], { COPILOT_HOME: explicitDefault });
  assert.equal(noopUnlink.status, 0, noopUnlink.stderr);
  assert.match(
    noopUnlink.stdout,
    new RegExp(`^scopes\\s+.*${path.join(explicitDefault, 'skills').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'),
  );

  // 2. Shared links alone never detect Copilot for link, while check/unlink preserve orphaned shared links.
  const orphanHome = path.join(scratch, 'copilot-orphan-shared');
  fs.mkdirSync(orphanHome, { recursive: true });
  assert.equal(runCli(orphanHome, ['link', 'writing', '--engine', 'copilot']).status, 0);
  const autoLink = runCli(orphanHome, ['link', 'writing']);
  assert.equal(autoLink.status, 1, 'shared links alone must not auto-select any engine for link');
  const autoCheck = runCli(orphanHome, ['check', 'writing']);
  assert.equal(autoCheck.status, 0, `orphaned shared links remain checkable\n${autoCheck.stderr}`);
  const autoUnlink = runCli(orphanHome, ['unlink', 'writing']);
  assert.equal(autoUnlink.status, 0, `orphaned shared links remain unlinkable\n${autoUnlink.stderr}`);
  assert.equal(fs.existsSync(path.join(orphanHome, '.agents', 'skills', 'write-for-humans')), false);

  // 3. Copilot-only unlink refuses when Codex is detected, and succeeds when both are selected.
  const sharedGuardHome = path.join(scratch, 'copilot-only-unlink-guard');
  fs.mkdirSync(path.join(sharedGuardHome, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(sharedGuardHome, '.copilot'), { recursive: true });
  assert.equal(runCli(sharedGuardHome, ['link', 'writing']).status, 0);
  const copilotOnlyUnlink = runCli(sharedGuardHome, ['unlink', 'writing', '--engine', 'copilot']);
  assert.equal(copilotOnlyUnlink.status, 1, 'Copilot-only unlink must refuse when Codex is detected');
  assert.match(copilotOnlyUnlink.stderr, /codex/);
  const bothUnlink = runCli(sharedGuardHome, ['unlink', 'writing', '--engine', 'codex', '--engine', 'copilot']);
  assert.equal(bothUnlink.status, 0, bothUnlink.stderr);
  assert.equal(fs.existsSync(path.join(sharedGuardHome, '.agents', 'skills', 'write-for-humans')), false);

  // 4. Broken/foreign required link still fails check (exit 1) even alongside overlap warnings.
  const brokenHome = path.join(scratch, 'copilot-broken-with-warning');
  fs.mkdirSync(path.join(brokenHome, '.copilot', 'skills', 'write-for-humans'), { recursive: true });
  fs.mkdirSync(path.join(brokenHome, '.agents', 'skills', 'write-for-humans'), { recursive: true });
  const brokenCheck = runCli(brokenHome, ['check', 'writing', '--engine', 'copilot']);
  assert.equal(brokenCheck.status, 1, 'foreign occupant at required link must fail check');
  assert.match(brokenCheck.stdout + brokenCheck.stderr, /^warning /m);
});

test('copilot-only operations preserve other engines settings, receipts and skill links across separate and default homes', () => {
  // Every entry under home except the excluded top-level names: file byte digests, link targets and directories.
  const snapshot = (home, excluded = []) => {
    const entries = {};
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, name);
        const rel = path.relative(home, full);
        if (excluded.includes(rel)) continue;
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) entries[rel] = `link ${fs.readlinkSync(full)}`;
        else if (stat.isDirectory()) {
          entries[rel] = 'dir';
          walk(full);
        } else entries[rel] = `file sha256:${createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`;
      }
    };
    walk(home);
    return entries;
  };
  const linkNames = (dir) => {
    if (!fs.existsSync(dir)) return [];
    const names = fs.readdirSync(dir).sort();
    for (const name of names) assert.ok(fs.lstatSync(path.join(dir, name)).isSymbolicLink(), `${name} is a link`);
    return names;
  };
  const assertSeeded = (entries, files, linkDirs) => {
    for (const file of files) assert.match(entries[file] ?? '', /^file /, `${file} is seeded`);
    for (const dir of linkDirs) {
      const links = Object.keys(entries).filter((rel) => path.dirname(rel) === dir);
      assert.equal(links.length, WORKFLOW_INSTALL_SIZE, `${dir} holds the seeded links`);
      for (const rel of links) assert.match(entries[rel], /^link /, `${rel} is a link`);
    }
  };
  // Runs Copilot-only commands, checking exit status, Copilot's own links, that Copilot hooks are only
  // Peer's dedicated file with its receipt, and the unchanged snapshot of everything else after each command.
  const runCopilotOnly = ({ scenario, home, env, copilotHome, destination, excluded, steps }) => {
    const before = snapshot(home, excluded);
    for (const { args, status, links } of steps) {
      const label = `${scenario}: copilot ${args.join(' ')}`;
      const result = runCli(home, [...args, '--engine', 'copilot'], env);
      assert.equal(result.status, status, `${label}\n${result.stdout}\n${result.stderr}`);
      if (status === 1) assert.match(result.stderr, /refusing unlink/, label);
      if (links) assert.deepEqual(linkNames(destination), [...links].sort(), `${label}: Copilot links`);
      const hookDir = path.join(copilotHome, 'hooks');
      const hookFiles = fs.existsSync(hookDir) ? fs.readdirSync(hookDir) : [];
      assert.ok(
        hookFiles.every((name) => name === 'peer-successor.json'),
        `${label}: only Peer's Copilot hook file: ${hookFiles}`,
      );
      assert.equal(
        fs.existsSync(path.join(copilotHome, HOOK_RECEIPT_NAME)),
        hookFiles.length > 0,
        `${label}: Copilot receipt accompanies the owned hook file`,
      );
      assert.deepEqual(snapshot(home, excluded), before, `${label}: other engines unchanged`);
    }
  };
  const successSteps = [
    { args: ['link', 'workflow'], status: 0, links: [...WORKFLOW_SKILLS, ...WRITING_SKILLS] },
    { args: ['check', 'workflow'], status: 0, links: [...WORKFLOW_SKILLS, ...WRITING_SKILLS] },
    { args: ['unlink', 'workflow'], status: 0, links: WRITING_SKILLS },
    { args: ['unlink'], status: 0, links: [] },
  ];

  // Codex, Claude and Antigravity linked, with an existing Codex config.
  const home = path.join(scratch, 'copilot-only-preserves-peers');
  for (const dir of ['.codex', '.claude', path.join('.gemini', 'config')]) {
    fs.mkdirSync(path.join(home, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "fixture"\n');
  const seed = runCli(home, ['link', 'workflow', '--engine', 'codex', '--engine', 'claude', '--engine', 'antigravity']);
  assert.equal(seed.status, 0, seed.stderr);
  const peerFiles = [
    path.join('.codex', 'hooks.json'),
    path.join('.codex', HOOK_RECEIPT_NAME),
    path.join('.codex', 'config.toml'),
    path.join('.claude', 'settings.json'),
    path.join('.claude', HOOK_RECEIPT_NAME),
    path.join('.gemini', 'config', 'hooks.json'),
    path.join('.gemini', 'config', HOOK_RECEIPT_NAME),
  ];
  const peerLinkDirs = [path.join('.claude', 'skills'), path.join('.agents', 'skills')];
  assertSeeded(snapshot(home), peerFiles, peerLinkDirs);

  // 1. A separate absolute COPILOT_HOME succeeds and leaves everything under home unchanged.
  const separateHome = path.join(scratch, 'copilot-only-preserves-peers-copilot-home');
  runCopilotOnly({
    scenario: 'separate COPILOT_HOME',
    home,
    env: { COPILOT_HOME: separateHome },
    copilotHome: separateHome,
    destination: path.join(separateHome, 'skills'),
    excluded: [],
    steps: successSteps,
  });

  // 2. With COPILOT_HOME unset, Copilot shares ~/.agents/skills: link and check change nothing, and
  // unlink refuses because the sharing peers are detected.
  runCopilotOnly({
    scenario: 'default home with sharing peers',
    home,
    env: {},
    copilotHome: path.join(home, '.copilot'),
    destination: path.join(home, '.agents', 'skills'),
    excluded: ['.copilot'],
    steps: [
      { args: ['link', 'workflow'], status: 0, links: [...WORKFLOW_SKILLS, ...WRITING_SKILLS] },
      { args: ['check', 'workflow'], status: 0, links: [...WORKFLOW_SKILLS, ...WRITING_SKILLS] },
      { args: ['unlink', 'workflow'], status: 1, links: [...WORKFLOW_SKILLS, ...WRITING_SKILLS] },
    ],
  });

  // 3. With COPILOT_HOME unset and only Claude linked, nothing else shares ~/.agents/skills, so unlink succeeds
  // past the shared-unlink guard while Claude's settings, receipt and links stay unchanged.
  const claudeHome = path.join(scratch, 'copilot-only-preserves-claude');
  fs.mkdirSync(path.join(claudeHome, '.claude'), { recursive: true });
  const claudeSeed = runCli(claudeHome, ['link', 'workflow', '--engine', 'claude']);
  assert.equal(claudeSeed.status, 0, claudeSeed.stderr);
  assertSeeded(
    snapshot(claudeHome),
    [path.join('.claude', 'settings.json'), path.join('.claude', HOOK_RECEIPT_NAME)],
    [path.join('.claude', 'skills')],
  );
  assert.equal(fs.existsSync(path.join(claudeHome, '.codex')), false);
  assert.equal(fs.existsSync(path.join(claudeHome, '.gemini')), false);
  runCopilotOnly({
    scenario: 'default home with Claude only',
    home: claudeHome,
    env: {},
    copilotHome: path.join(claudeHome, '.copilot'),
    destination: path.join(claudeHome, '.agents', 'skills'),
    excluded: ['.agents', '.copilot'],
    steps: successSteps,
  });
});

test('automatic check and unlink deduplicate an aliased Copilot home against ~/.agents/skills while preserving genuine orphans', () => {
  // 1. Direct match: COPILOT_HOME=$HOME/.agents with no other sharing engine detected.
  const directHome = path.join(scratch, 'copilot-orphan-direct');
  const directAgents = path.join(directHome, '.agents');
  fs.mkdirSync(directAgents, { recursive: true });
  const directEnv = { COPILOT_HOME: directAgents };
  assert.equal(runCli(directHome, ['link', 'writing', '--engine', 'copilot'], directEnv).status, 0);

  const directCheck = runCli(directHome, ['check', 'writing'], directEnv);
  assert.equal(directCheck.status, 0, directCheck.stderr);
  const directCheckScopes = directCheck.stdout.split(/\r?\n/).filter((line) => line.startsWith('scopes '));
  assert.equal(directCheckScopes.length, 1, `direct match must list one scope:\n${directCheck.stdout}`);
  assert.doesNotMatch(directCheck.stdout, /^scopes\s+shared:/m);
  const directCheckOk = directCheck.stdout.split(/\r?\n/).filter((line) => line.startsWith('ok      '));
  assert.equal(directCheckOk.length, 8, `expected 7 skill ok lines + 1 reference ok line:\n${directCheck.stdout}`);

  const directUnlink = runCli(directHome, ['unlink', 'writing'], directEnv);
  assert.equal(directUnlink.status, 0, directUnlink.stderr);
  const directUnlinkScopes = directUnlink.stdout.split(/\r?\n/).filter((line) => line.startsWith('scopes '));
  assert.equal(directUnlinkScopes.length, 1, `direct match unlink must list one scope:\n${directUnlink.stdout}`);
  assert.doesNotMatch(directUnlink.stdout, /^scopes\s+shared:/m);
  assert.deepEqual(fs.readdirSync(path.join(directAgents, 'skills')), []);

  // 2. Symlink alias: COPILOT_HOME -> symlink pointing at ~/.agents.
  const symHome = path.join(scratch, 'copilot-orphan-symlink');
  const symAgents = path.join(symHome, '.agents');
  const symAlias = path.join(symHome, 'copilot-alias');
  fs.mkdirSync(symAgents, { recursive: true });
  fs.symlinkSync(symAgents, symAlias, process.platform === 'win32' ? 'junction' : 'dir');
  const symEnv = { COPILOT_HOME: symAlias };
  assert.equal(runCli(symHome, ['link', 'writing', '--engine', 'copilot'], symEnv).status, 0);

  const symCheck = runCli(symHome, ['check', 'writing'], symEnv);
  assert.equal(symCheck.status, 0, symCheck.stderr);
  const symCheckScopes = symCheck.stdout.split(/\r?\n/).filter((line) => line.startsWith('scopes '));
  assert.equal(symCheckScopes.length, 1, `symlink alias must list one scope:\n${symCheck.stdout}`);
  assert.doesNotMatch(symCheck.stdout, /^scopes\s+shared:/m);
  const symCheckOk = symCheck.stdout.split(/\r?\n/).filter((line) => line.startsWith('ok      '));
  assert.equal(symCheckOk.length, 8, `expected 7 skill ok lines + 1 reference ok line:\n${symCheck.stdout}`);

  const symUnlink = runCli(symHome, ['unlink', 'writing'], symEnv);
  assert.equal(symUnlink.status, 0, symUnlink.stderr);
  const symUnlinkScopes = symUnlink.stdout.split(/\r?\n/).filter((line) => line.startsWith('scopes '));
  assert.equal(symUnlinkScopes.length, 1, `symlink alias unlink must list one scope:\n${symUnlink.stdout}`);
  assert.doesNotMatch(symUnlink.stdout, /^scopes\s+shared:/m);
  assert.deepEqual(fs.readdirSync(path.join(symAgents, 'skills')), []);

  // 3. Genuine orphan: separate dedicated COPILOT_HOME alongside orphaned owned links in ~/.agents/skills.
  const genuineHome = path.join(scratch, 'copilot-orphan-genuine');
  const dedicated = path.join(genuineHome, 'dedicated-copilot');
  fs.mkdirSync(dedicated, { recursive: true });
  assert.equal(runCli(genuineHome, ['link', 'writing', '--engine', 'copilot']).status, 0);
  assert.equal(runCli(genuineHome, ['link', 'writing', '--engine', 'copilot'], { COPILOT_HOME: dedicated }).status, 0);

  const genuineCheck = runCli(genuineHome, ['check', 'writing'], { COPILOT_HOME: dedicated });
  assert.equal(genuineCheck.status, 0, genuineCheck.stderr);
  const genuineCheckScopes = genuineCheck.stdout.split(/\r?\n/).filter((line) => line.startsWith('scopes '));
  assert.equal(genuineCheckScopes.length, 2, `genuine orphan must keep both scopes:\n${genuineCheck.stdout}`);
  assert.match(genuineCheck.stdout, /^scopes\s+shared:/m);
  assert.match(genuineCheck.stdout, /^scopes\s+copilot:/m);

  const genuineUnlink = runCli(genuineHome, ['unlink', 'writing'], { COPILOT_HOME: dedicated });
  assert.equal(genuineUnlink.status, 0, genuineUnlink.stderr);
  assert.deepEqual(fs.readdirSync(path.join(genuineHome, '.agents', 'skills')), []);
  assert.deepEqual(fs.readdirSync(path.join(dedicated, 'skills')), []);
});

test('the installer exports one skill selection with dependency expansion and unknown-set refusal', () => {
  const { selectedSkills } = installLib;
  assert.equal(typeof selectedSkills, 'function', 'tools/lib/install.mjs must export selectedSkills');
  assert.deepEqual(selectedSkills(['writing']), WRITING_SKILLS);
  assert.deepEqual(selectedSkills(['workflow']), [...WORKFLOW_SKILLS, ...WRITING_SKILLS]);
  assert.deepEqual(selectedSkills(['workflow'], false), WORKFLOW_SKILLS);
  assert.deepEqual(selectedSkills(['writing', 'workflow', 'writing']), [...WRITING_SKILLS, ...WORKFLOW_SKILLS]);
  assert.deepEqual(selectedSkills(), PACKAGE_SKILLS);
  assert.throws(() => selectedSkills(['nope']), /unknown skill set 'nope'/);
});

test('provider warnings use the installer skill selection, expanding dependencies and refusing unknown sets', () => {
  const home = path.join(scratch, 'provider-warnings-selection');
  const competing = path.join(home, '.copilot', 'skills', 'write-for-humans');
  fs.mkdirSync(competing, { recursive: true });
  const host = { platform: process.platform, env: {}, home };

  const workflowWarnings = providerWarnings({ engines: ['copilot'], host, sets: ['workflow'] });
  assert.equal(workflowWarnings.length, 1, workflowWarnings.join('\n'));
  assert.match(workflowWarnings[0], /another possible skill provider exists at .*write-for-humans/);

  assert.throws(
    () => providerWarnings({ engines: ['copilot'], host, sets: ['nope'] }),
    /unknown skill set 'nope'/,
    'an unknown set must be refused as the installer refuses it, not silently ignored',
  );
});

test('a Copilot workflow link installs the successor hook file only after an owned successor link', () => {
  // 1. A successful link installs the owned file and receipt, and check confirms them.
  const home = path.join(scratch, 'copilot-hooks-linked');
  const copilotHome = path.join(home, '.copilot');
  fs.mkdirSync(copilotHome, { recursive: true });
  const env = { COPILOT_HOME: copilotHome };
  const linked = runCli(home, ['link', 'workflow', '--engine', 'copilot'], env);
  assert.equal(linked.status, 0, linked.stdout + linked.stderr);
  assert.doesNotMatch(linked.stdout, /hooks note copilot/);
  assert.match(linked.stdout, /^hooks installed .*peer-successor\.json/m);
  assert.equal(fs.existsSync(path.join(copilotHome, HOOK_RECEIPT_NAME)), true);
  const checked = runCli(home, ['check', 'workflow', '--engine', 'copilot'], env);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /^hooks ok .*peer-successor\.json/m);

  // 2. A foreign occupant at successor fails the link and leaves Copilot hooks and receipt absent.
  const foreignHome = path.join(scratch, 'copilot-hooks-foreign');
  const foreignCopilot = path.join(foreignHome, '.copilot');
  const foreign = path.join(foreignCopilot, 'skills', 'successor');
  fs.mkdirSync(foreign, { recursive: true });
  const blocked = runCli(foreignHome, ['link', 'workflow', '--engine', 'copilot'], { COPILOT_HOME: foreignCopilot });
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /skipped .*successor/);
  assert.equal(fs.lstatSync(foreign).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(foreignCopilot, 'hooks')), false);
  assert.equal(fs.existsSync(path.join(foreignCopilot, HOOK_RECEIPT_NAME)), false);
});

test('Claude-only unlink on an invalid COPILOT_HOME refuses owned link removal, is a no-op when unowned, and still removes owned hooks and receipts', () => {
  const home = path.join(scratch, 'claude-invalid-copilot-home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  assert.equal(runCli(home, ['link', 'workflow', '--engine', 'claude']).status, 0);
  const skills = path.join(home, '.claude', 'skills');
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const receiptPath = path.join(home, '.claude', HOOK_RECEIPT_NAME);
  const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
  const receiptBefore = fs.readFileSync(receiptPath, 'utf8');
  const invalid = { COPILOT_HOME: 'relative/copilot' };

  // No Copilot CLI or configuration exists, yet sharing cannot be ruled out.
  const refused = runCli(home, ['unlink', 'workflow', '--engine', 'claude'], invalid);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /refusing unlink: .*COPILOT_HOME/);
  assert.match(refused.stderr, /no skill links or hook settings were changed/);
  assert.equal(fs.readdirSync(skills).length, WORKFLOW_INSTALL_SIZE);
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);
  assert.equal(fs.existsSync(path.join(home, '.copilot')), false);

  // With nothing owned to remove, the guard does not apply.
  assert.equal(runCli(home, ['unlink', '--engine', 'claude']).status, 0);
  assert.deepEqual(fs.readdirSync(skills), []);
  const noop = runCli(home, ['unlink', '--engine', 'claude'], invalid);
  assert.equal(noop.status, 0, noop.stdout + noop.stderr);
  assert.deepEqual(fs.readdirSync(skills), []);

  // Hooks only: the skill links are gone but the owned hooks and receipt remain.
  // The guard is skipped, and the selected engine still removes its own hooks.
  assert.equal(runCli(home, ['link', 'workflow', '--engine', 'claude']).status, 0);
  assert.equal(fs.existsSync(receiptPath), true);
  assert.match(fs.readFileSync(settingsPath, 'utf8'), /successor/);
  for (const entry of fs.readdirSync(skills)) fs.rmSync(path.join(skills, entry), { force: true });
  const hooksOnly = runCli(home, ['unlink', 'workflow', '--engine', 'claude'], invalid);
  assert.equal(hooksOnly.status, 0, hooksOnly.stdout + hooksOnly.stderr);
  assert.doesNotMatch(hooksOnly.stderr, /refusing unlink/);
  assert.equal(fs.existsSync(receiptPath), false);
  assert.doesNotMatch(fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : '', /successor/);
  assert.equal(fs.existsSync(path.join(home, '.copilot')), false);
});

test('the shared unlink guard detects a Copilot home that aliases ~/.agents by case or by canonical path', (t) => {
  // 1. Case-insensitive volume: COPILOT_HOME=$HOME/.AGENTS names the shared ~/.agents.
  const caseHome = path.join(scratch, 'copilot-case-alias');
  const lowerAgents = path.join(caseHome, '.agents');
  fs.mkdirSync(lowerAgents, { recursive: true });
  fs.mkdirSync(path.join(caseHome, '.codex'), { recursive: true });
  const upperAgents = path.join(caseHome, '.AGENTS');
  if (fs.existsSync(upperAgents)) {
    assert.equal(runCli(caseHome, ['link', 'writing', '--engine', 'codex']).status, 0);
    const shared = path.join(lowerAgents, 'skills');
    const refused = runCli(caseHome, ['unlink', 'writing', '--engine', 'codex'], { COPILOT_HOME: upperAgents });
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /refusing unlink: .* shared with detected engine\(s\) copilot/);
    assert.equal(fs.readdirSync(shared).length, 7);
  } else {
    t.diagnostic('volume is case-sensitive; skipping live OS case-alias probe');
  }

  // 2. Injected canonical path: a distinct-looking Copilot home resolves to the shared directory.
  const home = path.join(scratch, 'copilot-injected-alias');
  const copilotDir = path.join(home, 'copilot-elsewhere');
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  const shared = path.join(home, '.agents', 'skills');
  const host = { platform: process.platform, env: { COPILOT_HOME: copilotDir }, home };
  const lines = [];
  const out = { info: (line) => lines.push(line), error: (line) => lines.push(line) };
  assert.equal(
    runInstall(['link', 'writing', '--engine', 'codex'], { host, sourceRoot: root, out, hasCommand: () => false }),
    0,
    lines.join('\n'),
  );
  const aliasOf = (target) =>
    target === path.join(copilotDir, 'skills') ? fs.realpathSync.native(shared) : fs.realpathSync.native(target);
  lines.length = 0;
  const refusedStatus = runInstall(['unlink', 'writing', '--engine', 'codex'], {
    host,
    sourceRoot: root,
    out,
    hasCommand: () => false,
    canonicalPath: aliasOf,
  });
  assert.equal(refusedStatus, 1, lines.join('\n'));
  assert.match(lines.join('\n'), /shared with detected engine\(s\) copilot/);
  assert.equal(fs.readdirSync(shared).length, 7);

  // Control: with the real canonical path the directories are distinct and Codex-only unlink proceeds.
  lines.length = 0;
  assert.equal(
    runInstall(['unlink', 'writing', '--engine', 'codex'], { host, sourceRoot: root, out, hasCommand: () => false }),
    0,
    lines.join('\n'),
  );
  assert.deepEqual(fs.readdirSync(shared), []);
});

test('a fresh link counts a case-aliased Copilot home and ~/.agents as one scope only when they are one directory', (t) => {
  const scopeLines = (lines) => lines.filter((line) => line.startsWith('scopes  '));
  const count = (lines, prefix) => lines.filter((line) => line.startsWith(prefix)).length;
  const linkFresh = (name, options = {}) => {
    const home = path.join(scratch, name);
    fs.mkdirSync(home, { recursive: true });
    const upper = path.join(home, '.AGENTS');
    const host = { platform: process.platform, env: { COPILOT_HOME: upper }, home };
    const lines = [];
    const out = { info: (line) => lines.push(line), error: (line) => lines.push(line) };
    // Read-only commands create nothing on the fresh home.
    runInstall(['check', 'writing', '--engine', 'codex', '--engine', 'copilot'], {
      host,
      sourceRoot: root,
      out: { info() {}, error() {} },
      hasCommand: () => false,
      ...options,
    });
    assert.deepEqual(fs.readdirSync(home), []);
    const status = runInstall(['link', 'writing', '--engine', 'codex', '--engine', 'copilot'], {
      host,
      sourceRoot: root,
      out,
      hasCommand: () => false,
      ...options,
    });
    assert.equal(status, 0, lines.join('\n'));
    return { home, upper, lines };
  };

  // 1. Live: on a case-folding volume, .AGENTS and .agents are one directory once created.
  const probe = path.join(scratch, 'case-probe');
  fs.mkdirSync(probe, { recursive: true });
  const folds = fs.existsSync(path.join(scratch, 'CASE-PROBE'));
  const live = linkFresh('copilot-fresh-case-alias');
  if (folds) {
    assert.deepEqual(scopeLines(live.lines), [`scopes  codex, copilot: ${path.join(live.home, '.agents', 'skills')}`]);
    assert.equal(count(live.lines, 'linked '), WRITING_SKILLS.length, live.lines.join('\n'));
    assert.equal(count(live.lines, 'ok      '), 0, live.lines.join('\n'));
  } else {
    t.diagnostic('volume is case-sensitive; the live case is the distinct-directory control');
    assert.equal(scopeLines(live.lines).length, 2, live.lines.join('\n'));
    assert.equal(count(live.lines, 'linked '), 2 * WRITING_SKILLS.length, live.lines.join('\n'));
  }

  // 2. Control: an identity that keeps each spelling distinct, as a case-sensitive volume does,
  // keeps two scopes and links each spelling.
  const control = linkFresh('copilot-fresh-case-control', { canonicalPath: (target) => path.resolve(target) });
  assert.deepEqual(scopeLines(control.lines), [
    `scopes  codex: ${path.join(control.home, '.agents', 'skills')}`,
    `scopes  copilot: ${path.join(control.upper, 'skills')}`,
  ]);

  // 3. Precheck order: a missing or empty Codex instruction file refuses before creating any scope directory.
  for (const [label, createEmpty] of [
    ['missing', false],
    ['empty', true],
  ]) {
    const precheckHome = path.join(scratch, `copilot-fresh-precheck-${label}`);
    fs.mkdirSync(precheckHome, { recursive: true });
    const fakeSource = path.join(scratch, `copilot-fresh-source-${label}`);
    fs.mkdirSync(path.join(fakeSource, 'docs', 'guidance'), { recursive: true });
    if (createEmpty) fs.writeFileSync(path.join(fakeSource, 'docs', 'guidance', 'codex-session-instructions.txt'), '');
    const precheckHost = {
      platform: process.platform,
      env: { COPILOT_HOME: path.join(precheckHome, '.AGENTS') },
      home: precheckHome,
    };
    assert.throws(() =>
      runInstall(['link', 'writing', '--engine', 'codex', '--engine', 'copilot'], {
        host: precheckHost,
        sourceRoot: fakeSource,
        out: { info() {}, error() {} },
        hasCommand: () => false,
      }),
    );
    assert.deepEqual(fs.readdirSync(precheckHome), [], `${label} Codex instruction must create no scope directory`);
  }
});

test('a fresh link that merges case-aliased scopes keeps the canonical engine order', () => {
  // Claude's skills under <home>/.AGENTS fold into the shared ~/.agents scope once
  // created; an injected case-folding identity makes the case volume-independent.
  const home = path.join(scratch, 'fresh-merge-order');
  fs.mkdirSync(home, { recursive: true });
  const host = { platform: process.platform, env: { CLAUDE_CONFIG_DIR: path.join(home, '.AGENTS') }, home };
  const lines = [];
  const out = { info: (line) => lines.push(line), error: (line) => lines.push(line) };
  const status = runInstall(['link', 'writing', '--engine', 'antigravity', '--engine', 'claude', '--engine', 'codex'], {
    host,
    sourceRoot: root,
    out,
    hasCommand: () => false,
    canonicalPath: (target) => path.resolve(target).toLowerCase(),
  });
  assert.equal(status, 0, lines.join('\n'));
  assert.deepEqual(
    lines.filter((line) => line.startsWith('scopes  ')).map((line) => line.split(':')[0]),
    ['scopes  codex, claude, antigravity'],
    lines.join('\n'),
  );
});

test('Copilot provider warnings report EACCES on each lookup with exit 0 and change nothing', () => {
  const home = path.join(scratch, 'copilot-warning-eacces');
  const copilotDir = path.join(home, '.copilot');
  fs.mkdirSync(copilotDir, { recursive: true });
  assert.equal(runCli(home, ['link', 'writing', '--engine', 'copilot']).status, 0);
  const installed = path.join(copilotDir, 'installed-plugins');
  fs.mkdirSync(path.join(installed, 'peer', 'peer'), { recursive: true });
  const alternate = path.join(copilotDir, 'skills', 'write-for-humans');
  const pluginPath = path.join(installed, 'peer', 'peer');
  const host = { platform: process.platform, env: {}, home };
  const denied = (target) => Object.assign(new Error(`permission denied ${target}`), { code: 'EACCES' });
  const snapshot = () => fs.readdirSync(home, { recursive: true }).sort();

  for (const [label, failing, overrides] of [
    [
      'alternate skill path',
      alternate,
      {
        lstatSync: (target, ...rest) =>
          target === alternate
            ? (() => {
                throw denied(target);
              })()
            : fs.lstatSync(target, ...rest),
      },
    ],
    [
      'installed Peer directory',
      pluginPath,
      {
        lstatSync: (target, ...rest) =>
          target === pluginPath
            ? (() => {
                throw denied(target);
              })()
            : fs.lstatSync(target, ...rest),
      },
    ],
    [
      'plugin directory enumeration',
      installed,
      {
        readdirSync: (target, ...rest) =>
          target === installed
            ? (() => {
                throw denied(target);
              })()
            : fs.readdirSync(target, ...rest),
      },
    ],
  ]) {
    const before = snapshot();
    const lines = [];
    const out = { info: (line) => lines.push(line), error: (line) => lines.push(line) };
    const status = runInstall(['check', 'writing', '--engine', 'copilot'], {
      host,
      sourceRoot: root,
      out,
      hasCommand: () => false,
      fsOps: { ...fs, ...overrides },
    });
    const text = lines.join('\n');
    assert.equal(status, 0, `${label}: a lookup error is a warning, not a failed check\n${text}`);
    const warning = lines.find((line) => line.startsWith('warning copilot: cannot inspect') && line.includes(failing));
    assert.ok(warning, `${label}: expected an actionable warning naming ${failing}\n${text}`);
    assert.match(warning, /EACCES/);
    assert.match(warning, /copilot (skill|plugin) list --json/);
    assert.deepEqual(snapshot(), before, `${label}: diagnostics change nothing`);
  }
});

test('a linked installation survives a switch of dedicated Copilot homes and back (A -> B -> A)', () => {
  const home = path.join(scratch, 'copilot-changed-home');
  const homeA = path.join(home, 'copilot-a');
  const homeB = path.join(home, 'copilot-b');
  fs.mkdirSync(homeA, { recursive: true });
  fs.mkdirSync(homeB, { recursive: true });
  const skillsA = path.join(homeA, 'skills');
  const skillsB = path.join(homeB, 'skills');
  const count = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).length : 0);
  const scopeLine = (stdout) => stdout.split(/\r?\n/).filter((line) => line.startsWith('scopes '));
  const step = (args, env, expectedStatus, activeSkills, expectedA, expectedB) => {
    const result = runCli(home, [...args, 'writing', '--engine', 'copilot'], env);
    const text = result.stdout + result.stderr;
    assert.equal(result.status, expectedStatus, `${args.join(' ')} in ${env.COPILOT_HOME}\n${text}`);
    assert.deepEqual(scopeLine(result.stdout), [`scopes  copilot: ${activeSkills}`], text);
    assert.equal(count(skillsA), expectedA, `home A link count after ${args.join(' ')}`);
    assert.equal(count(skillsB), expectedB, `home B link count after ${args.join(' ')}`);
  };

  step(['link'], { COPILOT_HOME: homeA }, 0, skillsA, 7, 0);
  step(['check'], { COPILOT_HOME: homeB }, 1, skillsB, 7, 0);
  step(['unlink'], { COPILOT_HOME: homeB }, 0, skillsB, 7, 0);
  step(['check'], { COPILOT_HOME: homeA }, 0, skillsA, 7, 0);
  step(['unlink'], { COPILOT_HOME: homeA }, 0, skillsA, 0, 0);
  assert.equal(fs.existsSync(path.join(home, '.agents')), false, 'the shared directory is never used');
});

test('runInstall link creates scope directories with real fs even when fsOps supplies only lookup methods', () => {
  const home = path.join(scratch, 'lookup-only-fsops-link');
  fs.mkdirSync(home, { recursive: true });
  const host = { platform: process.platform, env: {}, home };
  const lookupOnlyFs = {
    statSync: (...args) => fs.statSync(...args),
    lstatSync: (...args) => fs.lstatSync(...args),
    readdirSync: (...args) => fs.readdirSync(...args),
    accessSync: (...args) => fs.accessSync(...args),
  };
  const lines = [];
  const out = { info: (line) => lines.push(line), error: (line) => lines.push(line) };
  const status = runInstall(['link', 'writing', '--engine', 'copilot'], {
    host,
    sourceRoot: root,
    out,
    hasCommand: () => false,
    fsOps: lookupOnlyFs,
  });
  assert.equal(status, 0, lines.join('\n'));
  const skillsDir = path.join(home, '.agents', 'skills');
  assert.equal(fs.readdirSync(skillsDir).length, 7);
  assert.equal(fs.lstatSync(path.join(skillsDir, 'write-for-humans')).isSymbolicLink(), true);
});

test('providerWarnings honors canonicalPath for alias, distinct, nullish and throwing lookups', () => {
  const home = path.join(scratch, 'provider-warnings-canonical-path');
  const host = { platform: process.platform, env: {}, home };
  const alternateSkill = path.join(home, '.copilot', 'skills', 'write-for-humans');
  const enoent = (target) => Object.assign(new Error(`ENOENT ${target}`), { code: 'ENOENT' });
  const lookupOnlyFs = {
    lstatSync: (target) => {
      if (target === alternateSkill) return {};
      throw enoent(target);
    },
    readdirSync: (target) => {
      throw enoent(target);
    },
  };

  let aliasCalls = 0;
  const aliasWarnings = providerWarnings({
    engines: ['copilot'],
    host,
    sets: ['writing'],
    fsOps: lookupOnlyFs,
    canonicalPath: () => {
      aliasCalls += 1;
      return path.join(home, 'canonical-shared-skills');
    },
  });
  assert.equal(aliasCalls, 2);
  assert.deepEqual(aliasWarnings, []);

  let distinctCalls = 0;
  const distinctWarnings = providerWarnings({
    engines: ['copilot'],
    host,
    sets: ['writing'],
    fsOps: lookupOnlyFs,
    canonicalPath: (target) => {
      distinctCalls += 1;
      return `distinct:${target}`;
    },
  });
  assert.equal(distinctCalls, 2);
  assert.equal(distinctWarnings.length, 1);
  assert.ok(distinctWarnings[0].includes(alternateSkill), distinctWarnings.join('\n'));

  for (const [label, result] of [
    ['null', null],
    ['undefined', undefined],
  ]) {
    let calls = 0;
    const warnings = providerWarnings({
      engines: ['copilot'],
      host,
      sets: ['writing'],
      fsOps: lookupOnlyFs,
      canonicalPath: () => {
        calls += 1;
        return result;
      },
    });
    assert.equal(calls, 2, `${label} callback should be invoked for both directories`);
    assert.equal(warnings.length, 1, `${label} fallback should keep distinct resolved directories separate`);
    assert.ok(warnings[0].includes(alternateSkill), warnings.join('\n'));
  }

  let throwCalls = 0;
  const throwWarnings = providerWarnings({
    engines: ['copilot'],
    host,
    sets: ['writing'],
    fsOps: lookupOnlyFs,
    canonicalPath: () => {
      throwCalls += 1;
      throw new Error('canonical lookup failed');
    },
  });
  assert.equal(throwCalls, 2);
  assert.equal(throwWarnings.length, 1);
  assert.ok(throwWarnings[0].includes(alternateSkill), throwWarnings.join('\n'));
});

test('runInstall check forwards canonicalPath to providerWarnings', () => {
  const home = path.join(scratch, 'run-install-check-canonical-path');
  fs.mkdirSync(home, { recursive: true });
  const host = { platform: process.platform, env: {}, home };
  assert.equal(
    runInstall(['link', 'writing', '--engine', 'copilot'], {
      host,
      sourceRoot: root,
      out: { info() {}, error() {} },
      hasCommand: () => false,
    }),
    0,
  );

  const alternateSkill = path.join(home, '.copilot', 'skills', 'write-for-humans');
  const lookupFs = {
    statSync: (...args) => fs.statSync(...args),
    lstatSync: (target, ...rest) => (target === alternateSkill ? {} : fs.lstatSync(target, ...rest)),
    readdirSync: (...args) => fs.readdirSync(...args),
    accessSync: (...args) => fs.accessSync(...args),
  };

  let calls = 0;
  const lines = [];
  const out = { info: (line) => lines.push(line), error: (line) => lines.push(line) };
  const status = runInstall(['check', 'writing', '--engine', 'copilot'], {
    host,
    sourceRoot: root,
    out,
    hasCommand: () => false,
    fsOps: lookupFs,
    canonicalPath: () => {
      calls += 1;
      return path.join(home, 'canonical-shared-skills');
    },
  });
  assert.equal(status, 0, lines.join('\n'));
  assert.ok(calls >= 2, `expected canonicalPath to be invoked, got ${calls}`);
  assert.equal(
    lines.some((line) => line.startsWith('warning copilot: another possible skill provider exists')),
    false,
    lines.join('\n'),
  );
});

test('mergeSkillScopes keeps distinct directories separate when canonicalPath returns null or throws', () => {
  const home = path.join(scratch, 'merge-skill-scopes-fallback');
  const host = { platform: process.platform, env: {}, home };
  const dirA = path.join(home, 'scope-a');
  const dirB = path.join(home, 'scope-b');
  const input = [
    { engine: 'codex', engines: ['codex'], dir: dirA },
    { engine: 'copilot', engines: ['copilot'], dir: dirB },
  ];

  const fromNull = mergeSkillScopes(input, host, { canonicalPath: () => null });
  assert.equal(fromNull.length, 2);
  assert.deepEqual(
    fromNull.map((scope) => ({ engine: scope.engine, engines: scope.engines, dir: scope.dir })),
    [
      { engine: 'codex', engines: ['codex'], dir: path.resolve(dirA) },
      { engine: 'copilot', engines: ['copilot'], dir: path.resolve(dirB) },
    ],
  );

  const fromThrow = mergeSkillScopes(input, host, {
    canonicalPath: () => {
      throw new Error('canonical lookup failed');
    },
  });
  assert.equal(fromThrow.length, 2);
  assert.deepEqual(
    fromThrow.map((scope) => ({ engine: scope.engine, engines: scope.engines, dir: scope.dir })),
    [
      { engine: 'codex', engines: ['codex'], dir: path.resolve(dirA) },
      { engine: 'copilot', engines: ['copilot'], dir: path.resolve(dirB) },
    ],
  );
});

// Asserts the single help line ends with the exact rerun command, so a retry
// keeps the requested set and engine selection.
function assertRerunHelp(stderr, rerun) {
  const helpLines = stderr.split(/\r?\n/).filter((line) => line.startsWith('help    '));
  assert.equal(helpLines.length, 1, `expected one help line:\n${stderr}`);
  assert.ok(helpLines[0].endsWith(`then rerun ${rerun}`), `expected help to end with rerun ${rerun}:\n${helpLines[0]}`);
}

function assertScopePrecheckRefusal(
  result,
  {
    home,
    scopeDir,
    conflictingPath,
    errorCode,
    expectedEntries,
    filePath = conflictingPath,
    fileContent,
    linkPath,
    linkTarget,
    rerun,
  },
) {
  const combined = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, combined);
  const errorLines = result.stderr.split(/\r?\n/).filter((line) => line.startsWith('error   '));
  assert.ok(errorLines.length >= 1, `expected formatted error line:\n${combined}`);
  const errorText = errorLines.join('\n');
  assert.ok(errorText.includes(scopeDir), `expected scope dir ${scopeDir} in error:\n${errorText}`);
  assert.ok(errorText.includes('copilot'), `expected engine name copilot in error:\n${errorText}`);
  assert.ok(
    errorText.includes(conflictingPath),
    `expected conflicting path ${conflictingPath} in error:\n${errorText}`,
  );
  if (errorCode !== undefined) {
    assert.ok(errorText.includes(errorCode), `expected error code ${errorCode} in error:\n${errorText}`);
  }
  assert.match(errorText, /no skill links or hook settings/i, `expected unchanged-state notice:\n${errorText}`);
  assert.match(result.stderr, /^help {4}/m, `expected actionable help line:\n${result.stderr}`);
  assertRerunHelp(result.stderr, rerun);
  assert.doesNotMatch(result.stderr, /node:fs/, `expected no Node fs stack trace:\n${result.stderr}`);
  assert.doesNotMatch(result.stderr, /^\s+at /m, `expected no Node stack frames:\n${result.stderr}`);
  assert.doesNotMatch(combined, /^linked\s/m, `expected no linked output:\n${combined}`);
  assert.deepEqual(fs.readdirSync(home).sort(), [...expectedEntries].sort(), 'no new entries under home');
  assert.equal(fs.existsSync(path.join(home, '.agents')), false, 'no .agents directory created');
  assert.equal(fs.existsSync(path.join(home, '.claude')), false, 'no .claude directory created');
  assert.equal(fs.existsSync(path.join(home, '.codex')), false, 'no .codex directory created');
  if (fileContent !== undefined) {
    assert.equal(fs.readFileSync(filePath, 'utf8'), fileContent, 'conflicting file preserved');
  }
  if (linkPath !== undefined) {
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, 'broken symbolic link preserved');
    assert.equal(
      path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath)),
      path.resolve(linkTarget),
      'broken symbolic link target preserved',
    );
  }
}

test('link refuses non-directory destination paths before creating any engine directories', () => {
  // 1. COPILOT_HOME names a regular file.
  const fileHome = path.join(scratch, 'link-precheck-home-file');
  fs.mkdirSync(fileHome, { recursive: true });
  const homeBlocker = path.join(fileHome, 'copilot-file');
  fs.writeFileSync(homeBlocker, 'keep-home-file\n');
  assertScopePrecheckRefusal(runCli(fileHome, ['link', '--engine', 'copilot'], { COPILOT_HOME: homeBlocker }), {
    home: fileHome,
    scopeDir: path.join(homeBlocker, 'skills'),
    conflictingPath: homeBlocker,
    expectedEntries: ['copilot-file'],
    fileContent: 'keep-home-file\n',
    rerun: 'node tools/install.mjs link --engine copilot',
  });

  // 2. COPILOT_HOME names a directory whose skills child is a regular file.
  const skillsFileHome = path.join(scratch, 'link-precheck-skills-file');
  const copilotDir = path.join(skillsFileHome, 'copilot-dir');
  fs.mkdirSync(copilotDir, { recursive: true });
  const skillsBlocker = path.join(copilotDir, 'skills');
  fs.writeFileSync(skillsBlocker, 'keep-skills-file\n');
  assertScopePrecheckRefusal(runCli(skillsFileHome, ['link', '--engine', 'copilot'], { COPILOT_HOME: copilotDir }), {
    home: skillsFileHome,
    scopeDir: skillsBlocker,
    conflictingPath: skillsBlocker,
    expectedEntries: ['copilot-dir'],
    fileContent: 'keep-skills-file\n',
    rerun: 'node tools/install.mjs link --engine copilot',
  });
  assert.deepEqual(fs.readdirSync(copilotDir), ['skills']);

  // 3. Mixed three-engine link in a fresh home with COPILOT_HOME naming a regular file.
  const mixedHome = path.join(scratch, 'link-precheck-mixed-engines');
  fs.mkdirSync(mixedHome, { recursive: true });
  const mixedBlocker = path.join(mixedHome, 'copilot-file');
  fs.writeFileSync(mixedBlocker, 'keep-mixed-file\n');
  assertScopePrecheckRefusal(
    runCli(mixedHome, ['link', '--engine', 'codex', '--engine', 'claude', '--engine', 'copilot'], {
      COPILOT_HOME: mixedBlocker,
    }),
    {
      home: mixedHome,
      scopeDir: path.join(mixedBlocker, 'skills'),
      conflictingPath: mixedBlocker,
      expectedEntries: ['copilot-file'],
      fileContent: 'keep-mixed-file\n',
      rerun: 'node tools/install.mjs link --engine codex --engine claude --engine copilot',
    },
  );

  // 4. Dangling symbolic link (or junction on Windows) at COPILOT_HOME.
  const danglingHome = path.join(scratch, 'link-precheck-dangling-link');
  const removedTarget = path.join(scratch, 'link-precheck-dangling-target');
  fs.mkdirSync(danglingHome, { recursive: true });
  fs.mkdirSync(removedTarget, { recursive: true });
  const danglingLink = path.join(danglingHome, 'copilot-dangling');
  fs.symlinkSync(removedTarget, danglingLink, process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmSync(removedTarget, { recursive: true, force: true });
  assertScopePrecheckRefusal(
    runCli(danglingHome, ['link', '--engine', 'claude', '--engine', 'copilot'], {
      COPILOT_HOME: danglingLink,
    }),
    {
      home: danglingHome,
      scopeDir: path.join(danglingLink, 'skills'),
      conflictingPath: danglingLink,
      errorCode: 'ENOENT',
      expectedEntries: ['copilot-dangling'],
      linkPath: danglingLink,
      linkTarget: removedTarget,
      rerun: 'node tools/install.mjs link --engine claude --engine copilot',
    },
  );

  // 5. An explicit set with reordered engines reruns the set with the selected engines in canonical order.
  const setHome = path.join(scratch, 'link-precheck-set-reordered');
  fs.mkdirSync(setHome, { recursive: true });
  const setBlocker = path.join(setHome, 'copilot-file');
  fs.writeFileSync(setBlocker, 'keep-set-file\n');
  assertScopePrecheckRefusal(
    runCli(setHome, ['link', 'writing', '--engine', 'copilot', '--engine', 'claude'], { COPILOT_HOME: setBlocker }),
    {
      home: setHome,
      scopeDir: path.join(setBlocker, 'skills'),
      conflictingPath: setBlocker,
      expectedEntries: ['copilot-file'],
      fileContent: 'keep-set-file\n',
      rerun: 'node tools/install.mjs link writing --engine claude --engine copilot',
    },
  );

  // 6. --engine all is kept as requested.
  const allHome = path.join(scratch, 'link-precheck-set-all');
  fs.mkdirSync(allHome, { recursive: true });
  const allBlocker = path.join(allHome, 'copilot-file');
  fs.writeFileSync(allBlocker, 'keep-all-file\n');
  assertScopePrecheckRefusal(runCli(allHome, ['link', 'writing', '--engine', 'all'], { COPILOT_HOME: allBlocker }), {
    home: allHome,
    scopeDir: path.join(allBlocker, 'skills'),
    conflictingPath: allBlocker,
    expectedEntries: ['copilot-file'],
    fileContent: 'keep-all-file\n',
    rerun: 'node tools/install.mjs link writing --engine all',
  });
});

test('link keeps automatic detection and the requested set in its rerun help after a refusal', () => {
  const home = path.join(scratch, 'link-precheck-auto-set');
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const skillsBlocker = path.join(claudeDir, 'skills');
  fs.writeFileSync(skillsBlocker, 'keep-claude-skills-file\n');
  const result = runCli(home, ['link', 'writing']);
  const combined = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, combined);
  const errorText = result.stderr
    .split(/\r?\n/)
    .filter((line) => line.startsWith('error   '))
    .join('\n');
  assert.ok(errorText.includes(skillsBlocker), `expected blocking path in error:\n${combined}`);
  assert.ok(errorText.includes('claude'), `expected engine name claude in error:\n${combined}`);
  assert.match(errorText, /no skill links or hook settings/i, `expected unchanged-state notice:\n${combined}`);
  assertRerunHelp(result.stderr, 'node tools/install.mjs link writing');
  assert.doesNotMatch(combined, /^linked\s/m, `expected no linked output:\n${combined}`);
  assert.deepEqual(fs.readdirSync(home), ['.claude'], 'no new entries under home');
  assert.deepEqual(fs.readdirSync(claudeDir), ['skills'], 'no new entries under .claude');
  assert.equal(fs.readFileSync(skillsBlocker, 'utf8'), 'keep-claude-skills-file\n', 'blocking file preserved');
});

test(
  'link refuses a broken symbolic link whose target traverses a regular file before creating any engine directories',
  { skip: process.platform === 'win32' },
  () => {
    const home = path.join(scratch, 'link-precheck-enotdir-link');
    fs.mkdirSync(home, { recursive: true });
    const regFile = path.join(home, 'reg-file');
    fs.writeFileSync(regFile, 'keep-regular-file\n');
    const linkTarget = path.join(regFile, 'child');
    const copLink = path.join(home, 'cop');
    fs.symlinkSync(linkTarget, copLink);
    assertScopePrecheckRefusal(
      runCli(home, ['link', '--engine', 'claude', '--engine', 'copilot'], {
        COPILOT_HOME: copLink,
      }),
      {
        home,
        scopeDir: path.join(copLink, 'skills'),
        conflictingPath: copLink,
        errorCode: 'ENOTDIR',
        expectedEntries: ['cop', 'reg-file'],
        filePath: regFile,
        fileContent: 'keep-regular-file\n',
        linkPath: copLink,
        linkTarget,
        rerun: 'node tools/install.mjs link --engine claude --engine copilot',
      },
    );
  },
);

test(
  'link reports the directories it created when a later scope directory cannot be created',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  () => {
    const home = path.join(scratch, 'link-create-failure');
    const readOnly = path.join(home, 'ro');
    fs.mkdirSync(readOnly, { recursive: true });
    fs.chmodSync(readOnly, 0o555);
    try {
      const result = runCli(home, ['link', '--engine', 'claude', '--engine', 'copilot'], {
        COPILOT_HOME: path.join(readOnly, 'cop'),
      });
      const combined = `${result.stdout}\n${result.stderr}`;
      assert.equal(result.status, 1, combined);
      const errorText = result.stderr
        .split(/\r?\n/)
        .filter((line) => line.startsWith('error   '))
        .join('\n');
      assert.ok(errorText.includes(path.join(readOnly, 'cop', 'skills')), `expected scope dir in error:\n${combined}`);
      assert.ok(errorText.includes('copilot'), `expected engine name copilot in error:\n${combined}`);
      assert.ok(errorText.includes('EACCES'), `expected error code in error:\n${combined}`);
      assert.ok(errorText.includes(path.join(home, '.claude')), `expected created directory in error:\n${combined}`);
      assert.match(errorText, /no skill links or hook settings/i, `expected unchanged-state notice:\n${combined}`);
      assert.match(result.stderr, /^help {4}/m, `expected actionable help line:\n${result.stderr}`);
      assertRerunHelp(result.stderr, 'node tools/install.mjs link --engine claude --engine copilot');
      assert.doesNotMatch(result.stderr, /node:fs/, `expected no Node fs stack trace:\n${result.stderr}`);
      assert.doesNotMatch(result.stderr, /^\s+at /m, `expected no Node stack frames:\n${result.stderr}`);
      assert.doesNotMatch(combined, /^linked\s/m, `expected no linked output:\n${combined}`);
      assert.deepEqual(fs.readdirSync(path.join(home, '.claude', 'skills')), [], 'no skill links created');
      assert.deepEqual(fs.readdirSync(readOnly), [], 'nothing created under the read-only directory');
    } finally {
      fs.chmodSync(readOnly, 0o755);
    }
  },
);

// external-ref: synthetic home path exercising cross-platform Windows path rules
const simulatedWindowsHome = 'C:\\Users\\tester';

test('simulated win32 COPILOT_HOME rejects unqualified or device paths and accepts drive-qualified or UNC paths', () => {
  const rejected = [
    '\\copilot',
    '/copilot',
    '\\\\',
    '\\\\server',
    '\\\\server\\',
    '\\\\?\\UNC\\server',
    '\\\\?\\C:copilot',
    '\\\\.\\pipe',
    '\\/server\\share',
  ];
  for (const value of rejected) {
    assert.throws(
      () =>
        resolveEngines({
          requested: ['copilot'],
          host: { platform: 'win32', home: simulatedWindowsHome, env: { COPILOT_HOME: value } },
          sourceRoot: root,
          hasCommand: () => false,
        }),
      (error) => {
        assert.ok(error instanceof EngineEnvironmentError, `expected EngineEnvironmentError for ${value}`);
        assert.ok(
          error.message.includes('COPILOT_HOME must be an absolute path without leading or trailing whitespace'),
          `missing prefix for ${value}: ${error.message}`,
        );
        assert.ok(
          error.message.includes('including a drive letter or \\\\server\\share on Windows'),
          `missing Windows wording for ${value}: ${error.message}`,
        );
        assert.ok(error.message.includes(JSON.stringify(value)), `missing quoted value for ${value}: ${error.message}`);
        return true;
      },
      `expected win32 refusal for ${value}`,
    );
  }

  const accepted = [
    'C:\\copilot',
    'C:/copilot',
    '\\\\server\\share',
    '\\\\server\\share\\copilot',
    '//server/share/copilot',
    '\\\\?\\C:\\copilot',
    '\\\\?\\UNC\\server\\share\\copilot',
  ];
  for (const value of accepted) {
    const resolved = resolveEngines({
      requested: ['copilot'],
      host: { platform: 'win32', home: simulatedWindowsHome, env: { COPILOT_HOME: value } },
      sourceRoot: root,
      hasCommand: () => false,
    });
    assert.equal(resolved.skillScopes.length, 1, `expected single scope for ${value}`);
    assert.equal(resolved.skillScopes[0].dir, path.win32.join(value, 'skills'), `unexpected skillDir for ${value}`);
  }
});

test('simulated win32 runInstall refuses unqualified COPILOT_HOME in explicit and automatic link modes before info output', () => {
  for (const value of ['\\copilot', '/copilot', '\\\\server']) {
    for (const args of [['link', '--engine', 'copilot'], ['link']]) {
      const info = [];
      const errors = [];
      const status = runInstall(args, {
        host: { platform: 'win32', home: simulatedWindowsHome, env: { COPILOT_HOME: value } },
        sourceRoot: root,
        hasCommand: () => false,
        out: {
          info: (line) => info.push(line),
          error: (line) => errors.push(line),
        },
      });
      const label = `${value} (${args.join(' ')})`;
      assert.equal(status, 1, `${label}: expected exit 1, got ${status}\n${info.join('\n')}\n${errors.join('\n')}`);
      assert.deepEqual(info, [], `${label}: expected no info output before refusal\n${info.join('\n')}`);
      const errorText = errors.join('\n');
      assert.ok(
        errorText.includes('error   COPILOT_HOME must be an absolute path without leading or trailing whitespace'),
        `${label}: missing error prefix:\n${errorText}`,
      );
      assert.ok(
        errorText.includes('including a drive letter or \\\\server\\share on Windows'),
        `${label}: missing Windows guidance:\n${errorText}`,
      );
    }
  }
});

test('copilot link emits advisory provider warnings for unset home, separate absolute home, partial link, and canonicalPath forwarding', () => {
  const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // (a) Unset COPILOT_HOME with both personal skill and installed Peer plugin: exits 0, emits both warnings, preserves seeded entries.
  const unsetHome = path.join(scratch, 'copilot-link-warnings-unset');
  const unsetCopilot = path.join(unsetHome, '.copilot');
  const personalSkill = path.join(unsetCopilot, 'skills', 'write-for-humans');
  fs.mkdirSync(personalSkill, { recursive: true });
  fs.writeFileSync(path.join(personalSkill, 'SKILL.md'), '---\nname: write-for-humans\n---\n');
  const installedPlugin = path.join(unsetCopilot, 'installed-plugins', 'peer', 'peer');
  fs.mkdirSync(path.join(installedPlugin, 'skills'), { recursive: true });
  const beforeSeeded = fs.readdirSync(unsetCopilot, { recursive: true }).sort();

  const unsetResult = runCli(unsetHome, ['link', 'writing', '--engine', 'copilot']);
  assert.equal(unsetResult.status, 0, unsetResult.stderr);
  assert.match(
    unsetResult.stdout,
    new RegExp(`^warning copilot:.*${escapeRegex(personalSkill)}`, 'm'),
    `expected personal-skill warning on link:\n${unsetResult.stdout}`,
  );
  assert.match(
    unsetResult.stdout,
    new RegExp(`^warning copilot:.*${escapeRegex(installedPlugin)}`, 'm'),
    `expected local-plugin warning on link:\n${unsetResult.stdout}`,
  );
  assert.deepEqual(fs.readdirSync(unsetCopilot, { recursive: true }).sort(), beforeSeeded);

  // (b) Separate absolute COPILOT_HOME warns on local Peer plugin without warning on ~/.agents/skills.
  const absHome = path.join(scratch, 'copilot-link-warnings-absolute');
  const sharedSkill = path.join(absHome, '.agents', 'skills', 'write-for-humans');
  fs.mkdirSync(sharedSkill, { recursive: true });
  const customCopilot = path.join(absHome, 'custom-copilot');
  const customPlugin = path.join(customCopilot, 'installed-plugins', 'peer', 'peer');
  fs.mkdirSync(path.join(customPlugin, 'skills'), { recursive: true });

  const absResult = runCli(absHome, ['link', 'writing', '--engine', 'copilot'], { COPILOT_HOME: customCopilot });
  assert.equal(absResult.status, 0, absResult.stderr);
  assert.match(
    absResult.stdout,
    new RegExp(`^warning copilot:.*${escapeRegex(customPlugin)}`, 'm'),
    `expected local-plugin warning for absolute home:\n${absResult.stdout}`,
  );
  assert.doesNotMatch(
    absResult.stdout + absResult.stderr,
    new RegExp(escapeRegex(sharedSkill)),
    `separate absolute COPILOT_HOME must not warn about ~/.agents/skills:\n${absResult.stdout}${absResult.stderr}`,
  );

  // (c) Partial link (foreign directory causes exit 1) still emits advisory provider warnings.
  const partialHome = path.join(scratch, 'copilot-link-warnings-partial');
  const partialPersonal = path.join(partialHome, '.copilot', 'skills', 'write-for-humans');
  fs.mkdirSync(partialPersonal, { recursive: true });
  const partialPlugin = path.join(partialHome, '.copilot', 'installed-plugins', 'peer', 'peer');
  fs.mkdirSync(path.join(partialPlugin, 'skills'), { recursive: true });
  const foreignOccupant = path.join(partialHome, '.agents', 'skills', 'write-pr');
  fs.mkdirSync(foreignOccupant, { recursive: true });

  const partialResult = runCli(partialHome, ['link', 'writing', '--engine', 'copilot']);
  assert.equal(
    partialResult.status,
    1,
    `expected exit 1 on partial link:\n${partialResult.stdout}\n${partialResult.stderr}`,
  );
  assert.equal(fs.lstatSync(path.join(partialHome, '.agents', 'skills', 'write-for-humans')).isSymbolicLink(), true);
  assert.match(
    partialResult.stdout,
    new RegExp(`^warning copilot:.*${escapeRegex(partialPersonal)}`, 'm'),
    `expected personal-skill warning on partial link:\n${partialResult.stdout}`,
  );
  assert.match(
    partialResult.stdout,
    new RegExp(`^warning copilot:.*${escapeRegex(partialPlugin)}`, 'm'),
    `expected local-plugin warning on partial link:\n${partialResult.stdout}`,
  );

  // (d) runInstall link forwards canonicalPath to providerWarnings: aliasing ~/.copilot/skills to ~/.agents/skills suppresses the alternate-skill warning while keeping the plugin warning.
  const aliasHome = path.join(scratch, 'copilot-link-warnings-canonical');
  const aliasPersonal = path.join(aliasHome, '.copilot', 'skills', 'write-for-humans');
  fs.mkdirSync(aliasPersonal, { recursive: true });
  const aliasPlugin = path.join(aliasHome, '.copilot', 'installed-plugins', 'peer', 'peer');
  fs.mkdirSync(path.join(aliasPlugin, 'skills'), { recursive: true });
  const altDir = path.resolve(path.join(aliasHome, '.copilot', 'skills'));
  const activeDir = path.resolve(path.join(aliasHome, '.agents', 'skills'));
  const info = [];
  const errors = [];
  const status = runInstall(['link', 'writing', '--engine', 'copilot'], {
    host: { platform: process.platform, env: {}, home: aliasHome },
    sourceRoot: root,
    canonicalPath: (dir) => {
      const resolved = path.resolve(dir);
      return resolved === altDir || resolved === activeDir ? '/virtual/shared-copilot-skills' : resolved;
    },
    out: {
      info: (line) => info.push(line),
      error: (line) => errors.push(line),
    },
  });
  assert.equal(status, 0, errors.join('\n'));
  const infoText = info.join('\n');
  assert.match(
    infoText,
    new RegExp(`^warning copilot:.*${escapeRegex(aliasPlugin)}`, 'm'),
    `expected plugin warning with aliased canonicalPath:\n${infoText}`,
  );
  assert.doesNotMatch(
    infoText,
    new RegExp(escapeRegex(aliasPersonal)),
    `canonicalPath forwarding must suppress alternate-skill warning when dirs alias:\n${infoText}`,
  );
});
