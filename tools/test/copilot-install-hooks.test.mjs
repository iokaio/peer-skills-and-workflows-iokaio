// Linked installer Copilot support hook ownership tests: dedicated
// $COPILOT_HOME/hooks/peer-successor.json file, receipt outside hooks/,
// unrelated/Orca hook preservation, pre-existing reuse, refusal on drift,
// and receipt-based auto-detection.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { test } from '../test-support/links.mjs';
import { fileURLToPath } from 'node:url';
import { detectEngines, HOOK_RECEIPT_NAME, INSTALL_ENGINES, supportHookScopes } from '../lib/install-engines.mjs';
import { supportHooks } from '../lib/install-support.mjs';
import { hookConfig } from '../lib/successor.mjs';

const sourceRoot = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-copilot-install-hooks-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function quietOut() {
  const infos = [];
  const errors = [];
  return { infos, errors, info: (m) => infos.push(m), error: (m) => errors.push(m) };
}

test('Copilot descriptor enables support hooks with dedicated peer-successor.json and receipt outside hooks/', () => {
  const copilot = INSTALL_ENGINES.find((e) => e.id === 'copilot');
  assert.equal(copilot.hasSupportHooks, true);
  assert.equal(copilot.unsupportedHookNote, null);

  const home = path.join(scratch, 'scope-home');
  const copilotHome = path.join(scratch, 'scope-copilot-home');
  const host = { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } };
  const [scope] = supportHookScopes(host, ['copilot']);
  assert.equal(scope.engine, 'copilot');
  assert.equal(scope.file, path.join(copilotHome, 'hooks', 'peer-successor.json'));
  assert.equal(scope.receiptFile, path.join(copilotHome, HOOK_RECEIPT_NAME));
});

test('Copilot linked hooks install, check, preserve unrelated/Orca files, refuse drift, and remove cleanly on unlink', () => {
  const home = path.join(scratch, 'lifecycle-home');
  const copilotHome = path.join(scratch, 'lifecycle-copilot-home');
  const hooksDir = path.join(copilotHome, 'hooks');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(hooksDir, { recursive: true });

  const orcaFile = path.join(hooksDir, 'orca-hooks.json');
  const witnessFile = path.join(hooksDir, 'witness.json');
  const orcaBytes = '{"version":1,"hooks":{"sessionStart":[{"type":"command","bash":"orca hook"}]}}\n';
  const witnessBytes = '{"version":1,"hooks":{"agentStop":[{"type":"command","bash":"echo witness"}]}}\n';
  fs.writeFileSync(orcaFile, orcaBytes);
  fs.writeFileSync(witnessFile, witnessBytes);

  const host = { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } };
  const scopes = [{ engine: 'copilot', engines: ['copilot'], dir: path.join(copilotHome, 'skills') }];

  // Create this checkout's successor skill link so supportHooks sees successor linked.
  const skillsDir = path.join(copilotHome, 'skills');
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.symlinkSync(
    path.join(sourceRoot, 'skills', 'successor'),
    path.join(skillsDir, 'successor'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  // writing-only does not touch Copilot hooks or receipt.
  const hookFile = path.join(hooksDir, 'peer-successor.json');
  const receiptFile = path.join(copilotHome, HOOK_RECEIPT_NAME);
  assert.equal(
    supportHooks({
      action: 'link',
      sourceRoot,
      scopes,
      sets: ['writing'],
      host,
      out: quietOut(),
      engines: ['copilot'],
    }),
    true,
  );
  assert.equal(fs.existsSync(hookFile), false);
  assert.equal(fs.existsSync(receiptFile), false);

  // Link workflow hooks installs peer-successor.json and receipt outside hooks/.
  const installOut = quietOut();
  assert.equal(
    supportHooks({
      action: 'link',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: installOut,
      engines: ['copilot'],
    }),
    true,
    installOut.errors.join('\n'),
  );
  assert.equal(fs.existsSync(hookFile), true);
  assert.equal(fs.existsSync(receiptFile), true);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(hookFile, 'utf8')),
    hookConfig('copilot', path.join(sourceRoot, 'tools', 'successor.mjs'), process.execPath, host.platform),
  );
  assert.equal(fs.readFileSync(orcaFile, 'utf8'), orcaBytes);
  assert.equal(fs.readFileSync(witnessFile, 'utf8'), witnessBytes);

  // Check succeeds.
  const checkOut = quietOut();
  assert.equal(
    supportHooks({
      action: 'check',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: checkOut,
      engines: ['copilot'],
    }),
    true,
    checkOut.errors.join('\n'),
  );

  // Receipt acts as auto-detection signal even when CLI is absent and configDir is checked.
  const detected = detectEngines({
    host,
    sourceRoot,
    hasCommand: () => false,
  });
  const copilotEntry = detected.engines.find((e) => e.id === 'copilot');
  assert.ok(copilotEntry?.reasons.includes('existing ownership receipt'));

  // Modified peer-successor.json is refused and preserved on unlink.
  const originalHookBytes = fs.readFileSync(hookFile, 'utf8');
  const modified = originalHookBytes.replace('--event agentStop', '--event agentStop --custom');
  fs.writeFileSync(hookFile, modified);
  const driftOut = quietOut();
  assert.equal(
    supportHooks({
      action: 'unlink',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: driftOut,
      engines: ['copilot'],
    }),
    false,
  );
  assert.equal(fs.readFileSync(hookFile, 'utf8'), modified);

  // Restoring exact owned bytes allows clean unlink removing peer-successor.json and receipt only.
  fs.writeFileSync(hookFile, originalHookBytes);
  const unlinkOut = quietOut();
  assert.equal(
    supportHooks({
      action: 'unlink',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: unlinkOut,
      engines: ['copilot'],
    }),
    true,
    unlinkOut.errors.join('\n'),
  );
  assert.equal(fs.existsSync(hookFile), false, 'owned dedicated hook file should be removed on unlink');
  assert.equal(fs.existsSync(receiptFile), false, 'ownership receipt should be removed on unlink');
  assert.equal(fs.readFileSync(orcaFile, 'utf8'), orcaBytes);
  assert.equal(fs.readFileSync(witnessFile, 'utf8'), witnessBytes);
});

test('Copilot linked hooks reuse a pre-existing exact peer-successor.json without adopting ownership', () => {
  const home = path.join(scratch, 'reuse-home');
  const copilotHome = path.join(scratch, 'reuse-copilot-home');
  const hooksDir = path.join(copilotHome, 'hooks');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(hooksDir, { recursive: true });

  const host = { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } };
  const scopes = [{ engine: 'copilot', engines: ['copilot'], dir: path.join(copilotHome, 'skills') }];
  const skillsDir = path.join(copilotHome, 'skills');
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.symlinkSync(
    path.join(sourceRoot, 'skills', 'successor'),
    path.join(skillsDir, 'successor'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  const hookFile = path.join(hooksDir, 'peer-successor.json');
  const expected = hookConfig(
    'copilot',
    path.join(sourceRoot, 'tools', 'successor.mjs'),
    process.execPath,
    host.platform,
  );
  const preExistingBytes = `${JSON.stringify(expected, null, 2)}\n`;
  fs.writeFileSync(hookFile, preExistingBytes);

  const receiptFile = path.join(copilotHome, HOOK_RECEIPT_NAME);
  assert.equal(
    supportHooks({
      action: 'link',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: quietOut(),
      engines: ['copilot'],
    }),
    true,
  );
  assert.equal(
    fs.existsSync(receiptFile),
    true,
    'link writes a receipt recording empty ownedHooks for pre-existing match',
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(receiptFile, 'utf8')).ownedHooks, {});
  assert.equal(
    supportHooks({
      action: 'unlink',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: quietOut(),
      engines: ['copilot'],
    }),
    true,
  );
  assert.equal(fs.existsSync(receiptFile), false);
  assert.equal(fs.existsSync(hookFile), true, 'pre-existing exact file must not be removed on unlink');
  assert.equal(fs.readFileSync(hookFile, 'utf8'), preExistingBytes);
});

test('Copilot linked hooks treat an existing empty {} hook file as foreign/modified across link, repair, and unlink', () => {
  const setup = (label) => {
    const home = path.join(scratch, `${label}-home`);
    const copilotHome = path.join(scratch, `${label}-copilot-home`);
    const hooksDir = path.join(copilotHome, 'hooks');
    const skillsDir = path.join(copilotHome, 'skills');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.symlinkSync(
      path.join(sourceRoot, 'skills', 'successor'),
      path.join(skillsDir, 'successor'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    return {
      host: { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } },
      scopes: [{ engine: 'copilot', engines: ['copilot'], dir: skillsDir }],
      hookFile: path.join(hooksDir, 'peer-successor.json'),
      receiptFile: path.join(copilotHome, HOOK_RECEIPT_NAME),
    };
  };

  // 1. Pre-existing empty {} file on link: refused without writing a receipt; file preserved.
  {
    const { host, scopes, hookFile, receiptFile } = setup('empty-foreign');
    fs.writeFileSync(hookFile, '{}\n');
    const out = quietOut();
    assert.equal(
      supportHooks({ action: 'link', sourceRoot, scopes, sets: ['workflow'], host, out, engines: ['copilot'] }),
      false,
    );
    assert.equal(fs.readFileSync(hookFile, 'utf8'), '{}\n');
    assert.equal(fs.existsSync(receiptFile), false);
  }

  // 2. Owned file modified to {}: both repair (link) and unlink refuse and preserve file + receipt.
  {
    const { host, scopes, hookFile, receiptFile } = setup('empty-owned-drift');
    assert.equal(
      supportHooks({
        action: 'link',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      true,
    );
    const receiptBefore = fs.readFileSync(receiptFile, 'utf8');
    fs.writeFileSync(hookFile, '{}\n');

    assert.equal(
      supportHooks({
        action: 'link',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      false,
    );
    assert.equal(fs.readFileSync(hookFile, 'utf8'), '{}\n');
    assert.equal(fs.readFileSync(receiptFile, 'utf8'), receiptBefore);

    assert.equal(
      supportHooks({
        action: 'unlink',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      false,
    );
    assert.equal(fs.readFileSync(hookFile, 'utf8'), '{}\n');
    assert.equal(fs.readFileSync(receiptFile, 'utf8'), receiptBefore);
  }

  // 3. Owned file deleted by operator: unlink removes only the receipt.
  {
    const { host, scopes, hookFile, receiptFile } = setup('empty-owned-absent');
    assert.equal(
      supportHooks({
        action: 'link',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      true,
    );
    fs.unlinkSync(hookFile);
    assert.equal(
      supportHooks({
        action: 'unlink',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      true,
    );
    assert.equal(fs.existsSync(hookFile), false);
    assert.equal(fs.existsSync(receiptFile), false);
  }

  // 4. Pre-existing exact file reused (ownedHooks: {}), then edited to {}: unlink removes receipt and preserves file.
  {
    const { host, scopes, hookFile, receiptFile } = setup('empty-reused-edited');
    const expected = hookConfig(
      'copilot',
      path.join(sourceRoot, 'tools', 'successor.mjs'),
      process.execPath,
      host.platform,
    );
    fs.writeFileSync(hookFile, `${JSON.stringify(expected, null, 2)}\n`);
    assert.equal(
      supportHooks({
        action: 'link',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      true,
    );
    fs.writeFileSync(hookFile, '{}\n');
    assert.equal(
      supportHooks({
        action: 'unlink',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      true,
    );
    assert.equal(fs.existsSync(receiptFile), false);
    assert.equal(fs.existsSync(hookFile), true);
    assert.equal(fs.readFileSync(hookFile, 'utf8'), '{}\n');
  }
});

test('Copilot check and link diagnostics omit internal file: key and give repair/preservation guidance', () => {
  const home = path.join(scratch, 'diag-home');
  const copilotHome = path.join(scratch, 'diag-copilot-home');
  const hooksDir = path.join(copilotHome, 'hooks');
  const skillsDir = path.join(copilotHome, 'skills');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.symlinkSync(
    path.join(sourceRoot, 'skills', 'successor'),
    path.join(skillsDir, 'successor'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  const host = { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } };
  const scopes = [{ engine: 'copilot', engines: ['copilot'], dir: skillsDir }];
  const hookFile = path.join(hooksDir, 'peer-successor.json');

  // Missing file on check: no "file:" prefix, names missing file and link workflow repair guidance.
  const missingOut = quietOut();
  assert.equal(
    supportHooks({
      action: 'check',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: missingOut,
      engines: ['copilot'],
    }),
    false,
  );
  const missingMsg = missingOut.errors.join('\n');
  assert.doesNotMatch(missingMsg, /\bfile:/);
  assert.match(missingMsg, /missing/i);
  assert.match(missingMsg, /link workflow/);

  // Changed/foreign file on check: no "file:" prefix, identifies changed file.
  fs.writeFileSync(hookFile, '{"version":1,"hooks":{}}\n');
  const changedOut = quietOut();
  assert.equal(
    supportHooks({
      action: 'check',
      sourceRoot,
      scopes,
      sets: ['workflow'],
      host,
      out: changedOut,
      engines: ['copilot'],
    }),
    false,
  );
  const changedMsg = changedOut.errors.join('\n');
  assert.doesNotMatch(changedMsg, /\bfile:/);
  assert.match(changedMsg, /changed|differ/i);

  // Conflicting file on link: no "file:" prefix, confirms preservation.
  const linkOut = quietOut();
  assert.equal(
    supportHooks({ action: 'link', sourceRoot, scopes, sets: ['workflow'], host, out: linkOut, engines: ['copilot'] }),
    false,
  );
  const linkMsg = linkOut.errors.join('\n');
  assert.doesNotMatch(linkMsg, /\bfile:/);
  assert.match(linkMsg, /preserved/i);
});

test('Windows Copilot hooks use PowerShell with literal arguments', () => {
  const config = hookConfig('copilot', "C:\\Peer's tools\\successor.mjs", 'C:\\Node JS\\node.exe', 'win32');
  for (const [event, handlers] of Object.entries(config.hooks)) {
    assert.equal(
      handlers[0].powershell,
      "& 'C:\\Node JS\\node.exe' 'C:\\Peer''s tools\\successor.mjs' hook --engine copilot --event " + event,
    );
    assert.equal(handlers[0].bash, undefined);
  }
});

// A disposable Copilot home with this checkout's successor link in place.
function linkedHome(label) {
  const home = path.join(scratch, `${label}-home`);
  const copilotHome = path.join(scratch, `${label}-copilot-home`);
  const hooksDir = path.join(copilotHome, 'hooks');
  const skillsDir = path.join(copilotHome, 'skills');
  for (const dir of [home, hooksDir, skillsDir]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(
    path.join(sourceRoot, 'skills', 'successor'),
    path.join(skillsDir, 'successor'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const host = { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } };
  const hookFile = path.join(hooksDir, 'peer-successor.json');
  const definition = hookConfig(
    'copilot',
    path.join(sourceRoot, 'tools', 'successor.mjs'),
    process.execPath,
    host.platform,
  );
  return {
    hookFile,
    receiptFile: path.join(copilotHome, HOOK_RECEIPT_NAME),
    exactBytes: `${JSON.stringify(definition, null, 2)}\n`,
    run(action, executable = process.execPath, from = sourceRoot) {
      const out = quietOut();
      const scopes = [{ engine: 'copilot', engines: ['copilot'], dir: skillsDir }];
      const ok = supportHooks({
        action,
        sourceRoot: from,
        scopes,
        sets: ['workflow'],
        host,
        out,
        engines: ['copilot'],
        executable,
      });
      const message = [...out.infos, ...out.errors].join('\n').replaceAll(hookFile, '<file>');
      return { ok, message };
    },
  };
}

test('Copilot link and unlink report what happened to the hook file', () => {
  const owned = linkedHome('report-owned');
  const installed = 'hooks installed <file> (sessionStart, userPromptSubmitted, agentStop)';
  assert.equal(owned.run('link').message, installed);
  assert.equal(owned.run('link').message, installed, 'an owned file stays installed on relink');
  assert.equal(owned.run('unlink').message, 'hooks removed <file> (unrelated hook files preserved)');

  const reused = linkedHome('report-reused');
  fs.writeFileSync(reused.hookFile, reused.exactBytes);
  assert.equal(reused.run('link').message, 'hooks kept <file> (pre-existing, not owned)');
  assert.equal(reused.run('unlink').message, 'hooks kept <file> (pre-existing, not owned; receipt removed)');
  assert.equal(fs.readFileSync(reused.hookFile, 'utf8'), reused.exactBytes);

  for (const label of ['owned', 'reused']) {
    const absent = linkedHome(`report-absent-${label}`);
    if (label === 'reused') fs.writeFileSync(absent.hookFile, absent.exactBytes);
    absent.run('link');
    fs.unlinkSync(absent.hookFile);
    assert.equal(absent.run('unlink').message, 'hooks receipt removed (<file> was already absent)');
    assert.equal(fs.existsSync(absent.receiptFile), false);
  }
});

test('Copilot refusals name the recovery step and whether an ownership receipt exists', () => {
  const foreign = linkedHome('refuse-foreign');
  fs.writeFileSync(foreign.hookFile, '{}\n');
  assert.match(foreign.run('link').message, /no ownership receipt was written/);

  const changed = linkedHome('refuse-changed');
  assert.equal(changed.run('link').ok, true);
  const receipt = fs.readFileSync(changed.receiptFile, 'utf8');
  fs.writeFileSync(changed.hookFile, '{}\n');
  const link = changed.run('link');
  assert.equal(link.ok, false);
  assert.match(link.message, /existing ownership receipt/);
  assert.doesNotMatch(link.message, /no ownership receipt/);
  const unlink = changed.run('unlink');
  assert.equal(unlink.ok, false);
  assert.match(unlink.message, /restore Peer's definition or remove the file yourself/i);
  assert.match(unlink.message, /rerun the same `unlink` command/);
  assert.doesNotMatch(unlink.message, /unlink workflow --engine copilot/);
  assert.equal(fs.readFileSync(changed.hookFile, 'utf8'), '{}\n');
  assert.equal(fs.readFileSync(changed.receiptFile, 'utf8'), receipt);

  // Both recoveries the refusal names work.
  fs.writeFileSync(changed.hookFile, changed.exactBytes);
  assert.equal(changed.run('unlink').ok, true);
  assert.equal(fs.existsSync(changed.hookFile), false);
});

test('Copilot link removes the hook file it just created when its receipt cannot be written', (t) => {
  const linkSync = fs.linkSync;
  // Fail receipt publication, after `before` runs as a concurrent writer would.
  const failReceipt = (target, before = () => {}) =>
    t.mock.method(fs, 'linkSync', (from, to) => {
      if (to !== target.receiptFile) return linkSync(from, to);
      before();
      throw new Error('injected receipt failure');
    });

  const clean = linkedHome('rollback-clean');
  let mock = failReceipt(clean);
  const failed = clean.run('link');
  mock.mock.restore();
  assert.equal(failed.ok, false);
  assert.match(failed.message, /injected receipt failure/);
  assert.equal(fs.existsSync(clean.hookFile), false, 'the unrecorded hook file is rolled back');
  assert.equal(clean.run('link').ok, true);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(clean.receiptFile, 'utf8')).ownedHooks), ['file']);

  // A file someone else edited or replaced is kept and named, even when the bytes are identical.
  for (const [label, content] of [
    ['edited', '{"edited":true}\n'],
    ['replaced', null],
  ]) {
    const target = linkedHome(`rollback-${label}`);
    const bytes = content ?? target.exactBytes;
    mock = failReceipt(target, () => {
      if (label === 'edited') return fs.writeFileSync(target.hookFile, bytes);
      fs.writeFileSync(`${target.hookFile}.new`, bytes);
      fs.renameSync(`${target.hookFile}.new`, target.hookFile);
    });
    const result = target.run('link');
    mock.mock.restore();
    assert.equal(result.ok, false);
    assert.match(result.message, /injected receipt failure/);
    assert.match(result.message, /<file>.*left in place/s);
    assert.equal(fs.readFileSync(target.hookFile, 'utf8'), bytes);
  }

  // A rollback that itself fails names the leftover file and both causes.
  const stuck = linkedHome('rollback-stuck');
  mock = failReceipt(stuck);
  const unlinkSync = fs.unlinkSync;
  const unlinkMock = t.mock.method(fs, 'unlinkSync', (file) => {
    if (file === stuck.hookFile) throw new Error('injected removal failure');
    return unlinkSync(file);
  });
  const leftover = stuck.run('link');
  unlinkMock.mock.restore();
  mock.mock.restore();
  assert.match(leftover.message, /injected receipt failure/);
  assert.match(leftover.message, /injected removal failure/);
  assert.match(leftover.message, /<file>.*left in place/s);

  // A pre-existing file is never rolled back.
  const existing = linkedHome('rollback-existing');
  fs.writeFileSync(existing.hookFile, existing.exactBytes);
  mock = failReceipt(existing);
  assert.equal(existing.run('link').ok, false);
  mock.mock.restore();
  assert.equal(fs.readFileSync(existing.hookFile, 'utf8'), existing.exactBytes);
});

test('Copilot receipt rollback keeps an edit made right after publication and still applies beside an older receipt', (t) => {
  // The edit lands between publishing the hook file and recording its identity.
  const edited = linkedHome('rollback-early-edit');
  const linkSync = fs.linkSync;
  const editBytes = '{"edited":true}\n';
  const linkMock = t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === edited.receiptFile) throw new Error('injected receipt failure');
    linkSync(from, to);
    if (to === edited.hookFile) fs.writeFileSync(edited.hookFile, editBytes);
  });
  const early = edited.run('link');
  linkMock.mock.restore();
  assert.equal(early.ok, false);
  assert.match(early.message, /<file>.*left in place/s);
  assert.equal(fs.readFileSync(edited.hookFile, 'utf8'), editBytes);

  // The owned file was deleted and the recorded Node path is out of date, so link writes both again.
  const older = linkedHome('rollback-older-receipt');
  assert.equal(older.run('link', path.join(scratch, 'older-node')).ok, true);
  const receipt = fs.readFileSync(older.receiptFile, 'utf8');
  fs.unlinkSync(older.hookFile);
  const renameSync = fs.renameSync;
  const renameMock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === older.receiptFile) throw new Error('injected receipt failure');
    return renameSync(from, to);
  });
  const failed = older.run('link');
  renameMock.mock.restore();
  assert.equal(failed.ok, false);
  assert.match(failed.message, /injected receipt failure/);
  assert.equal(fs.existsSync(older.hookFile), false);
  assert.equal(fs.readFileSync(older.receiptFile, 'utf8'), receipt);
  assert.equal(older.run('link').ok, true);
});

test('Copilot rollback removes a newly created hook when a competing malformed or unreadable receipt blocks publication, and retry names the receipt', (t) => {
  const linkSync = fs.linkSync;
  const unlinkSync = fs.unlinkSync;
  const lstatSync = fs.lstatSync;
  const readFileSync = fs.readFileSync;

  // (a) Malformed competing receipt created at linkSync publication.
  const atPub = linkedHome('publish-malformed-pub');
  const malformed = '{not valid json\n';
  let linkMock = t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === atPub.receiptFile) fs.writeFileSync(atPub.receiptFile, malformed);
    return linkSync(from, to);
  });
  const pubFail = atPub.run('link');
  linkMock.mock.restore();
  assert.equal(pubFail.ok, false);
  assert.equal(fs.existsSync(atPub.hookFile), false, 'unchanged newly created hook must be rolled back');
  assert.equal(
    fs.readFileSync(atPub.receiptFile, 'utf8'),
    malformed,
    'competing malformed receipt must stay untouched',
  );
  assert.ok(pubFail.message.includes(atPub.receiptFile), `expected receipt path in error: ${pubFail.message}`);

  // Retry link, check, and unlink while receipt is malformed must each name receiptFile and leave no hook.
  for (const action of ['link', 'check', 'unlink']) {
    const retry = atPub.run(action);
    assert.equal(retry.ok, false, `${action} must fail on malformed receipt`);
    assert.ok(retry.message.includes(atPub.receiptFile), `${action} must name malformed receipt: ${retry.message}`);
  }
  assert.equal(fs.existsSync(atPub.hookFile), false);

  // Removing the malformed receipt allows link to succeed with an owned pair.
  fs.unlinkSync(atPub.receiptFile);
  assert.equal(atPub.run('link').ok, true);
  assert.equal(atPub.run('check').ok, true);

  // (b) Malformed competing receipt created just before unchanged(receiptSnapshot).
  const beforeUnchanged = linkedHome('publish-malformed-unchanged');
  let sawReceiptTemp = false;
  let lstatMock = t.mock.method(fs, 'lstatSync', (p, ...rest) => {
    const res = lstatSync(p, ...rest);
    if (
      !sawReceiptTemp &&
      typeof p === 'string' &&
      p.startsWith(`${beforeUnchanged.receiptFile}.`) &&
      p.endsWith('.tmp')
    ) {
      sawReceiptTemp = true;
      fs.writeFileSync(beforeUnchanged.receiptFile, malformed);
    }
    return res;
  });
  const unchangedFail = beforeUnchanged.run('link');
  lstatMock.mock.restore();
  assert.equal(unchangedFail.ok, false);
  assert.equal(fs.existsSync(beforeUnchanged.hookFile), false, 'hook must be rolled back on unchanged() parse failure');
  assert.equal(fs.readFileSync(beforeUnchanged.receiptFile, 'utf8'), malformed);
  assert.ok(unchangedFail.message.includes(beforeUnchanged.receiptFile));

  // (c) Unreadable receipt on publication failure rolls back hook without rereading.
  const unreadable = linkedHome('publish-unreadable-receipt');
  linkMock = t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === unreadable.receiptFile) {
      fs.writeFileSync(unreadable.receiptFile, '{}\n');
      const err = new Error(`EEXIST: file already exists, link -> '${to}'`);
      err.code = 'EEXIST';
      throw err;
    }
    return linkSync(from, to);
  });
  const readMock = t.mock.method(fs, 'readFileSync', (p, ...rest) => {
    if (p === unreadable.receiptFile) {
      const err = new Error(`EACCES: permission denied, open '${p}'`);
      err.code = 'EACCES';
      throw err;
    }
    return readFileSync(p, ...rest);
  });
  const unreadableFail = unreadable.run('link');
  readMock.mock.restore();
  linkMock.mock.restore();
  assert.equal(unreadableFail.ok, false);
  assert.match(unreadableFail.message, /EEXIST/);
  assert.equal(fs.existsSync(unreadable.hookFile), false, 'hook must be rolled back even if receipt is unreadable');

  // (d) Both receipt publication and receipt temp cleanup fail: the publication error comes first and the hook rolls back.
  const bothFail = linkedHome('publish-pub-and-cleanup');
  linkMock = t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === bothFail.receiptFile) throw new Error('injected receipt publication error');
    return linkSync(from, to);
  });
  let unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${bothFail.receiptFile}.`) && p.endsWith('.tmp')) {
      throw new Error(`injected receipt temp cleanup error for ${p}`);
    }
    return unlinkSync(p);
  });
  const pubWins = bothFail.run('link');
  unlinkMock.mock.restore();
  linkMock.mock.restore();
  assert.equal(pubWins.ok, false);
  assert.match(
    pubWins.message,
    /injected receipt publication error.*injected receipt temp cleanup error for .*\.tmp/s,
    'the leftover temporary file is named after the reason publication failed',
  );
  assert.equal(fs.existsSync(bothFail.hookFile), false, 'hook must roll back when receipt publication failed');

  // (e) Receipt publication succeeds, then receipt temp cleanup fails: keep complete pair and report cleanup error.
  const postPubCleanup = linkedHome('publish-post-pub-cleanup');
  unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${postPubCleanup.receiptFile}.`) && p.endsWith('.tmp')) {
      throw new Error('injected post-pub receipt cleanup error');
    }
    return unlinkSync(p);
  });
  const keptPair = postPubCleanup.run('link');
  unlinkMock.mock.restore();
  assert.equal(keptPair.ok, false);
  assert.match(keptPair.message, /injected post-pub receipt cleanup error/);
  assert.equal(fs.existsSync(postPubCleanup.hookFile), true);
  assert.equal(fs.existsSync(postPubCleanup.receiptFile), true);
  assert.equal(postPubCleanup.run('check').ok, true);
});

test('Copilot link defers post-publication hook temp cleanup errors to attempt receipt publication and orders combined errors receipt-first', (t) => {
  const linkSync = fs.linkSync;
  const unlinkSync = fs.unlinkSync;

  // (a) Hook published, hook temp cleanup fails, receipt publishes cleanly: keep owned pair, fail with hook cleanup error.
  const hookCleanupOnly = linkedHome('publish-hook-cleanup-only');
  let unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${hookCleanupOnly.hookFile}.`) && p.endsWith('.tmp')) {
      throw new Error(`EACCES: cannot remove '${p}'`);
    }
    return unlinkSync(p);
  });
  const resA = hookCleanupOnly.run('link');
  unlinkMock.mock.restore();
  assert.equal(resA.ok, false);
  assert.match(resA.message, /EACCES: cannot remove/);
  assert.match(resA.message, /\.tmp/);
  assert.equal(fs.existsSync(hookCleanupOnly.hookFile), true);
  assert.equal(fs.existsSync(hookCleanupOnly.receiptFile), true);
  assert.equal(hookCleanupOnly.run('check').ok, true, 'owned pair must pass check');
  assert.equal(hookCleanupOnly.run('unlink').ok, true, 'owned pair must unlink cleanly');
  assert.equal(fs.existsSync(hookCleanupOnly.hookFile), false);

  // (b) Already-current receipt (write returns null): hook recreated and its temp cleanup fails -> keep owned pair, do NOT roll back.
  const alreadyCurrent = linkedHome('publish-already-current-receipt');
  assert.equal(alreadyCurrent.run('link').ok, true);
  fs.unlinkSync(alreadyCurrent.hookFile);
  unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${alreadyCurrent.hookFile}.`) && p.endsWith('.tmp')) {
      throw new Error(`EACCES: cannot remove '${p}'`);
    }
    return unlinkSync(p);
  });
  const resB = alreadyCurrent.run('link');
  unlinkMock.mock.restore();
  assert.equal(resB.ok, false);
  assert.match(resB.message, /EACCES: cannot remove/);
  assert.equal(
    fs.existsSync(alreadyCurrent.hookFile),
    true,
    'recreated owned hook must stay when receipt is already current',
  );
  assert.equal(alreadyCurrent.run('check').ok, true);

  // (c) Hook temp cleanup fails AND receipt publication fails: roll back hook, report receipt error BEFORE hook cleanup error.
  const hookCleanReceiptPub = linkedHome('publish-hook-clean-receipt-pub');
  let linkMock = t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === hookCleanReceiptPub.receiptFile) throw new Error('injected receipt publish error');
    return linkSync(from, to);
  });
  unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${hookCleanReceiptPub.hookFile}.`) && p.endsWith('.tmp')) {
      throw new Error('injected hook cleanup error');
    }
    return unlinkSync(p);
  });
  const resC = hookCleanReceiptPub.run('link');
  unlinkMock.mock.restore();
  linkMock.mock.restore();
  assert.equal(resC.ok, false);
  assert.equal(fs.existsSync(hookCleanReceiptPub.hookFile), false, 'unchanged hook must roll back when receipt fails');
  const receiptIdxC = resC.message.indexOf('injected receipt publish error');
  const hookIdxC = resC.message.indexOf('injected hook cleanup error');
  assert.ok(
    receiptIdxC >= 0 && hookIdxC > receiptIdxC,
    `expected receipt error before hook cleanup error: ${resC.message}`,
  );
  assert.equal(hookCleanReceiptPub.run('link').ok, true);

  // (d) Same as (c) with concurrent hook edit before rollback: keep edited hook, report receipt error first, then hook cleanup error, plus leftover file.
  const editedBeforeRollback = linkedHome('publish-edited-before-rollback');
  linkMock = t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === editedBeforeRollback.receiptFile) {
      fs.writeFileSync(editedBeforeRollback.hookFile, '{"edited":true}\n');
      throw new Error('injected receipt publish error');
    }
    return linkSync(from, to);
  });
  unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${editedBeforeRollback.hookFile}.`) && p.endsWith('.tmp')) {
      throw new Error('injected hook cleanup error');
    }
    return unlinkSync(p);
  });
  const resD = editedBeforeRollback.run('link');
  unlinkMock.mock.restore();
  linkMock.mock.restore();
  assert.equal(resD.ok, false);
  assert.equal(fs.readFileSync(editedBeforeRollback.hookFile, 'utf8'), '{"edited":true}\n');
  assert.match(resD.message, /<file>.*left in place/s);
  const receiptIdxD = resD.message.indexOf('injected receipt publish error');
  const hookIdxD = resD.message.indexOf('injected hook cleanup error');
  assert.ok(
    receiptIdxD >= 0 && hookIdxD > receiptIdxD,
    `expected receipt error before hook cleanup error: ${resD.message}`,
  );

  // (e) Both hook and receipt temp cleanups fail after publication: keep owned pair, report receipt cleanup error BEFORE hook cleanup error.
  const bothCleanups = linkedHome('publish-both-cleanups');
  unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${bothCleanups.hookFile}.`) && p.endsWith('.tmp')) {
      throw new Error('injected hook temp cleanup error');
    }
    if (typeof p === 'string' && p.startsWith(`${bothCleanups.receiptFile}.`) && p.endsWith('.tmp')) {
      throw new Error('injected receipt temp cleanup error');
    }
    return unlinkSync(p);
  });
  const resE = bothCleanups.run('link');
  unlinkMock.mock.restore();
  assert.equal(resE.ok, false);
  assert.equal(fs.existsSync(bothCleanups.hookFile), true);
  assert.equal(fs.existsSync(bothCleanups.receiptFile), true);
  assert.equal(bothCleanups.run('check').ok, true);
  const receiptIdxE = resE.message.indexOf('injected receipt temp cleanup error');
  const hookIdxE = resE.message.indexOf('injected hook temp cleanup error');
  assert.ok(
    receiptIdxE >= 0 && hookIdxE > receiptIdxE,
    `expected receipt cleanup error before hook cleanup error: ${resE.message}`,
  );

  // (f) Lock removal failure in finally must not mask an earlier cleanup error (appended after it).
  const lockMasked = linkedHome('publish-lock-cleanup-mask');
  const lockPath = `${lockMasked.receiptFile}.lock`;
  unlinkMock = t.mock.method(fs, 'unlinkSync', (p) => {
    if (typeof p === 'string' && p.startsWith(`${lockMasked.receiptFile}.`) && p.endsWith('.tmp')) {
      throw new Error('injected receipt temp cleanup error');
    }
    if (p === lockPath) throw new Error('injected lock removal error');
    return unlinkSync(p);
  });
  const resF = lockMasked.run('link');
  unlinkMock.mock.restore();
  if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
  assert.equal(resF.ok, false);
  const receiptIdxF = resF.message.indexOf('injected receipt temp cleanup error');
  const lockIdxF = resF.message.indexOf('injected lock removal error');
  assert.ok(
    receiptIdxF >= 0 && lockIdxF > receiptIdxF,
    `expected earlier error preserved before lock removal error: ${resF.message}`,
  );
});

test('Copilot link reports each remaining publication and cleanup failure without losing ownership or an edit', (t) => {
  const { linkSync, unlinkSync } = fs;
  const isTemp = (target, file) => String(file).startsWith(`${target}.`) && String(file).endsWith('.tmp');
  const mockFs = (link, unlink) => {
    const mocks = [
      t.mock.method(fs, 'linkSync', (from, to) => link(to, () => linkSync(from, to))),
      t.mock.method(fs, 'unlinkSync', (file) => unlink(file, () => unlinkSync(file))),
    ];
    return () => mocks.forEach((mock) => mock.mock.restore());
  };
  const proceed = (file, next) => next();

  // The hook itself is not published: its error comes first, then the leftover file, and no receipt is attempted.
  const unpublished = linkedHome('fail-hook-publication');
  const published = [];
  let restore = mockFs(
    (to, next) => {
      published.push(to);
      if (to === unpublished.hookFile) throw new Error('injected hook publication error');
      return next();
    },
    (file, next) => {
      if (isTemp(unpublished.hookFile, file)) throw new Error(`injected hook cleanup error for ${file}`);
      return next();
    },
  );
  let result = unpublished.run('link');
  restore();
  assert.equal(result.ok, false);
  assert.match(result.message, /injected hook publication error.*injected hook cleanup error for <file>\..*\.tmp/s);
  assert.doesNotMatch(result.message, /receipt/);
  assert.deepEqual(published, [unpublished.hookFile], 'no receipt is attempted');
  assert.equal(fs.existsSync(unpublished.hookFile), false);
  assert.equal(fs.existsSync(unpublished.receiptFile), false);

  // Nothing can be deleted and the receipt fails: every problem is reported in order, the lock last.
  const denied = linkedHome('fail-delete-denied');
  restore = mockFs(
    (to, next) => {
      if (to === denied.receiptFile) throw new Error('injected receipt error');
      return next();
    },
    (file, next) => {
      if (isTemp(denied.receiptFile, file)) throw new Error('injected receipt cleanup error');
      if (isTemp(denied.hookFile, file)) throw new Error('injected hook cleanup error');
      if (file === denied.hookFile) throw new Error('injected removal error');
      if (file === `${denied.receiptFile}.lock`) throw new Error('injected lock removal error');
      return next();
    },
  );
  result = denied.run('link');
  restore();
  assert.equal(result.ok, false);
  assert.match(
    result.message,
    /injected receipt error.*injected receipt cleanup error.*injected hook cleanup error.*injected removal error.*<file> was left in place.*injected lock removal error/s,
  );
  assert.ok(result.message.includes(denied.receiptFile));
  assert.match(result.message, /inspect it and repair or remove it/);

  // An edit between a failed hook cleanup and a successful receipt is detected and preserved.
  const edited = linkedHome('fail-edited-then-recorded');
  restore = mockFs(proceed, (file, next) => {
    if (isTemp(edited.hookFile, file)) {
      fs.writeFileSync(edited.hookFile, '{"edited":true}\n');
      throw new Error('injected hook cleanup error');
    }
    return next();
  });
  result = edited.run('link');
  restore();
  assert.match(result.message, /injected hook cleanup error/);
  for (const action of ['check', 'link', 'unlink']) assert.equal(edited.run(action).ok, false, action);
  assert.equal(fs.readFileSync(edited.hookFile, 'utf8'), '{"edited":true}\n');
  fs.writeFileSync(edited.hookFile, edited.exactBytes);
  assert.equal(edited.run('unlink').ok, true, 'the receipt still owns the restored definition');
  assert.equal(fs.existsSync(edited.hookFile), false);

  // Only the lock cannot be removed: that is still a failure.
  const locked = linkedHome('fail-lock-only');
  restore = mockFs(proceed, (file, next) => {
    if (file === `${locked.receiptFile}.lock`) throw new Error('injected lock removal error');
    return next();
  });
  result = locked.run('link');
  restore();
  assert.equal(result.ok, false);
  assert.match(result.message, /injected lock removal error/);
});

// Recovery advice. The returned home holds hooks installed by another checkout,
// while its skill link now points at this one, as after an ordinary skill relink.
const LINK_COMMAND = /node tools\/install\.mjs link workflow --engine copilot/;
const REMOVAL_ADVICE = /\b(remove|reconcile|delete)\b/i;

function hooksFromAnotherCheckout(label) {
  const target = linkedHome(label);
  const checkout = path.join(scratch, `${label}-checkout`);
  fs.mkdirSync(path.join(checkout, 'skills', 'successor'), { recursive: true });
  const skillLink = path.join(path.dirname(target.receiptFile), 'skills', 'successor');
  const from = (action) => {
    fs.unlinkSync(skillLink);
    fs.symlinkSync(
      path.join(checkout, 'skills', 'successor'),
      skillLink,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const result = target.run(action, process.execPath, checkout);
    fs.unlinkSync(skillLink);
    fs.symlinkSync(
      path.join(sourceRoot, 'skills', 'successor'),
      skillLink,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    return result;
  };
  assert.equal(from('link').ok, true);
  return { ...target, checkout, from };
}

const bytesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

test('Copilot check and link name another existing owner first and never suggest removing its hook file', () => {
  for (const [label, content] of [
    ['exact', undefined],
    ['missing', null],
    ['edited', '{"edited":true}\n'],
    ['malformed', '{not json\n'],
  ]) {
    const other = hooksFromAnotherCheckout(`owner-${label}`);
    if (content === null) fs.unlinkSync(other.hookFile);
    else if (content !== undefined) fs.writeFileSync(other.hookFile, content);
    const before = [bytesOf(other.hookFile), bytesOf(other.receiptFile)];
    for (const action of ['check', 'link']) {
      const { ok, message } = other.run(action);
      assert.equal(ok, false, `${label} ${action}`);
      assert.ok(message.includes(other.checkout), `${label} ${action}: ${message}`);
      assert.match(message, /unlink there/, `${label} ${action}`);
      assert.doesNotMatch(message, REMOVAL_ADVICE, `${label} ${action}`);
      assert.doesNotMatch(message, /is missing/, `${label} ${action}`);
      assert.deepEqual([bytesOf(other.hookFile), bytesOf(other.receiptFile)], before, `${label} ${action}`);
    }
    if (label === 'exact' || label === 'missing') {
      assert.equal(other.from('unlink').ok, true, label);
      assert.equal(other.run('link').ok, true, label);
      assert.equal(other.run('check').ok, true, label);
    }
  }
});

test('Copilot check and link treat an owner whose absence is uncertain as existing', (t) => {
  const other = hooksFromAnotherCheckout('owner-uncertain');
  const statSync = fs.statSync;
  t.mock.method(fs, 'statSync', (file, ...rest) => {
    if (String(file).startsWith(other.checkout)) {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    }
    return statSync(file, ...rest);
  });
  const before = [bytesOf(other.hookFile), bytesOf(other.receiptFile)];
  for (const action of ['check', 'link']) {
    const { ok, message } = other.run(action);
    assert.equal(ok, false, action);
    assert.ok(message.includes(other.checkout), `${action}: ${message}`);
    assert.match(message, /unlink there/, action);
    assert.doesNotMatch(message, REMOVAL_ADVICE, action);
  }
  assert.deepEqual([bytesOf(other.hookFile), bytesOf(other.receiptFile)], before);
});

test('Copilot check directs an unedited out-of-date hook file to link, which updates it', () => {
  const older = linkedHome('stale-node');
  assert.equal(older.run('link', path.join(scratch, 'older-node')).ok, true);
  const moved = hooksFromAnotherCheckout('stale-moved');
  fs.rmSync(moved.checkout, { recursive: true });
  for (const [label, target] of [
    ['older Node path', older],
    ['missing former checkout', moved],
  ]) {
    const { ok, message } = target.run('check');
    assert.equal(ok, false, label);
    assert.match(message, /out of date/, label);
    assert.match(message, LINK_COMMAND, label);
    assert.doesNotMatch(message, REMOVAL_ADVICE, label);
    if (target === moved) assert.ok(message.includes(moved.checkout), message);
    assert.equal(target.run('link').ok, true, label);
    assert.equal(target.run('check').ok, true, label);
    assert.equal(JSON.parse(bytesOf(target.receiptFile)).sourceRoot, sourceRoot, label);
  }
});

test('Copilot check keeps directing a missing hook file to link when no other checkout owns it', () => {
  const own = linkedHome('missing-own');
  assert.equal(own.run('link').ok, true);
  const moved = hooksFromAnotherCheckout('missing-moved');
  fs.rmSync(moved.checkout, { recursive: true });
  for (const target of [own, moved]) {
    fs.unlinkSync(target.hookFile);
    const { ok, message } = target.run('check');
    assert.equal(ok, false);
    assert.match(message, /is missing/);
    assert.match(message, LINK_COMMAND);
    assert.equal(target.run('link').ok, true);
    assert.equal(target.run('check').ok, true);
  }
});

test('Copilot preserves a foreign, edited or malformed hook file and gives recovery for the command that was run', () => {
  const owned = (label) => {
    const target = linkedHome(label);
    assert.equal(target.run('link').ok, true);
    return target;
  };
  const stale = (label) => {
    const target = linkedHome(label);
    assert.equal(target.run('link', path.join(scratch, 'older-node')).ok, true);
    return target;
  };
  const moved = (label) => {
    const target = hooksFromAnotherCheckout(label);
    fs.rmSync(target.checkout, { recursive: true });
    return target;
  };
  for (const [state, create] of [
    ['foreign', linkedHome],
    ['owned', owned],
    ['stale', stale],
    ['moved', moved],
  ]) {
    for (const [kind, content] of [
      ['edited', '{"edited":true}\n'],
      ['malformed', '{not json\n'],
    ]) {
      const label = `${state} ${kind}`;
      const target = create(`advice-${state}-${kind}`);
      const installed = bytesOf(target.hookFile);
      fs.writeFileSync(target.hookFile, content);
      const receipt = bytesOf(target.receiptFile);
      for (const action of ['check', 'link']) {
        const { ok, message } = target.run(action);
        assert.equal(ok, false, `${label} ${action}`);
        assert.ok(message.includes('<file>'), `${label} ${action}`);
        assert.match(message, /preserved/, `${label} ${action}`);
        assert.match(message, /restore the previously installed definition.*or remove the file/i, `${label} ${action}`);
        assert.match(message, LINK_COMMAND, `${label} ${action}`);
        assert.doesNotMatch(message, /unlink workflow/, `${label} ${action}`);
      }
      if (state === 'owned' || state === 'stale') {
        const { ok, message } = target.run('unlink');
        assert.equal(ok, false, `${label} unlink`);
        assert.match(message, /restore Peer's definition or remove the file yourself/i, `${label} unlink`);
        assert.match(message, /rerun the same `unlink` command/, `${label} unlink`);
        assert.doesNotMatch(message, /unlink workflow --engine copilot/, `${label} unlink`);
      }
      assert.equal(bytesOf(target.hookFile), content, label);
      assert.equal(bytesOf(target.receiptFile), receipt, label);

      // Both recoveries work: restoring the installed definition, or removing the file.
      if (installed !== null && kind === 'edited') fs.writeFileSync(target.hookFile, installed);
      else fs.unlinkSync(target.hookFile);
      assert.equal(target.run('link').ok, true, `${label} recovery`);
      assert.equal(target.run('check').ok, true, `${label} recovery`);
    }
  }
});

test('Copilot unlink never suggests removing a malformed hook file that another checkout owns', () => {
  const other = hooksFromAnotherCheckout('unlink-other-malformed');
  fs.writeFileSync(other.hookFile, '{not json\n');
  const receipt = bytesOf(other.receiptFile);
  const { ok, message } = other.run('unlink');
  assert.equal(ok, false);
  assert.ok(message.includes(other.checkout), message);
  assert.doesNotMatch(message, REMOVAL_ADVICE);
  assert.equal(bytesOf(other.hookFile), '{not json\n');
  assert.equal(bytesOf(other.receiptFile), receipt);
});

test('Copilot reports an unreadable hook file as the read failure, not as an edited or malformed file', (t) => {
  const target = linkedHome('unreadable-hook');
  assert.equal(target.run('link').ok, true);
  const { readFileSync } = fs;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (file === target.hookFile) {
      throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' });
    }
    return readFileSync(file, ...rest);
  });
  for (const action of ['check', 'link', 'unlink']) {
    const { ok, message } = target.run(action);
    assert.equal(ok, false, action);
    assert.match(message, /EACCES: permission denied/, action);
    assert.doesNotMatch(message, /malformed|was changed/, action);
    assert.doesNotMatch(message, REMOVAL_ADVICE, action);
  }
});

test('Copilot link replaces a stale receipt for an already-matching hook file without adopting ownership, and check/unlink report accurate diagnostics', () => {
  // (a) Missing former checkout with an already-matching hook file.
  const moved = hooksFromAnotherCheckout('stale-receipt-missing-owner');
  fs.rmSync(moved.checkout, { recursive: true });
  fs.writeFileSync(moved.hookFile, moved.exactBytes);
  const movedCheck = moved.run('check');
  assert.equal(movedCheck.ok, false);
  assert.ok(movedCheck.message.includes(moved.checkout), movedCheck.message);
  assert.match(movedCheck.message, LINK_COMMAND, movedCheck.message);

  const movedLink = moved.run('link');
  assert.equal(movedLink.ok, true, movedLink.message);
  assert.match(movedLink.message, /hooks kept .* \(pre-existing, not owned\)/);
  assert.equal(bytesOf(moved.hookFile), moved.exactBytes);
  const movedReceipt = JSON.parse(bytesOf(moved.receiptFile));
  assert.equal(movedReceipt.sourceRoot, sourceRoot);
  assert.deepEqual(movedReceipt.ownedHooks, {});
  assert.equal(moved.run('check').ok, true);

  const movedUnlink = moved.run('unlink');
  assert.equal(movedUnlink.ok, true, movedUnlink.message);
  assert.match(movedUnlink.message, /hooks kept .* \(pre-existing, not owned; receipt removed\)/);
  assert.equal(bytesOf(moved.hookFile), moved.exactBytes);
  assert.equal(fs.existsSync(moved.receiptFile), false);

  // (b) Same checkout after Node path change / failed receipt write: hook file matches current definition while receipt is stale.
  const sameCheckout = linkedHome('stale-receipt-same-checkout');
  assert.equal(sameCheckout.run('link', path.join(scratch, 'older-node')).ok, true);
  fs.writeFileSync(sameCheckout.hookFile, sameCheckout.exactBytes);
  const sameLink = sameCheckout.run('link');
  assert.equal(sameLink.ok, true, sameLink.message);
  assert.match(sameLink.message, /hooks kept .* \(pre-existing, not owned\)/);
  assert.equal(bytesOf(sameCheckout.hookFile), sameCheckout.exactBytes);
  const sameReceipt = JSON.parse(bytesOf(sameCheckout.receiptFile));
  assert.equal(sameReceipt.executable, process.execPath);
  assert.deepEqual(sameReceipt.ownedHooks, {});
  assert.equal(sameCheckout.run('check').ok, true);

  const sameUnlink = sameCheckout.run('unlink');
  assert.equal(sameUnlink.ok, true, sameUnlink.message);
  assert.match(sameUnlink.message, /hooks kept .* \(pre-existing, not owned; receipt removed\)/);
  assert.equal(bytesOf(sameCheckout.hookFile), sameCheckout.exactBytes);
  assert.equal(fs.existsSync(sameCheckout.receiptFile), false);

  // (c) unlink on a valid file that differs from the receipt's recorded owned definition.
  const validDiff = linkedHome('unlink-valid-differs');
  assert.equal(validDiff.run('link', path.join(scratch, 'older-node')).ok, true);
  fs.writeFileSync(validDiff.hookFile, validDiff.exactBytes);
  const validDiffReceipt = bytesOf(validDiff.receiptFile);
  const validUnlink = validDiff.run('unlink');
  assert.equal(validUnlink.ok, false);
  assert.match(validUnlink.message, /differs from.*recorded owned definition/i);
  assert.doesNotMatch(validUnlink.message, /was changed since the installer wrote it/i);
  assert.match(validUnlink.message, /restore Peer's definition or remove the file yourself/i);
  assert.match(validUnlink.message, /rerun the same `unlink` command/);
  assert.doesNotMatch(validUnlink.message, /unlink workflow --engine copilot/);
  assert.doesNotMatch(validUnlink.message, LINK_COMMAND);
  assert.equal(bytesOf(validDiff.hookFile), validDiff.exactBytes);
  assert.equal(bytesOf(validDiff.receiptFile), validDiffReceipt);

  // (d) unlink on a malformed file that Peer does not own (ownedHooks: {}).
  const unownedMalformed = linkedHome('unlink-malformed-unowned');
  fs.mkdirSync(path.dirname(unownedMalformed.hookFile), { recursive: true });
  fs.writeFileSync(unownedMalformed.hookFile, unownedMalformed.exactBytes);
  assert.equal(unownedMalformed.run('link').ok, true);
  fs.writeFileSync(unownedMalformed.hookFile, '{not json\n');
  const unownedReceipt = bytesOf(unownedMalformed.receiptFile);
  const malformedUnlink = unownedMalformed.run('unlink');
  assert.equal(malformedUnlink.ok, false);
  assert.match(malformedUnlink.message, /malformed/i);
  assert.match(malformedUnlink.message, /not (?:installed or )?owned by Peer/i);
  assert.doesNotMatch(malformedUnlink.message, /was changed since the installer wrote it/i);
  assert.match(malformedUnlink.message, /restore Peer's definition or remove the file yourself/i);
  assert.match(malformedUnlink.message, /rerun the same `unlink` command/);
  assert.doesNotMatch(malformedUnlink.message, /unlink workflow --engine copilot/);
  assert.equal(bytesOf(unownedMalformed.hookFile), '{not json\n');
  assert.equal(bytesOf(unownedMalformed.receiptFile), unownedReceipt);
});

// `JSON.parse` keeps only the last of repeated members, so either order can
// hide an edit or a claim of ownership from the installer.
test('Copilot refuses repeated members in its hook file or receipt before deciding ownership, and preserves both', (t) => {
  const locks = [];
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (file, ...rest) => {
    if (String(file).endsWith('.lock')) locks.push(String(file));
    return Reflect.apply(openSync, fs, [file, ...rest]);
  });
  const edit = (from, to) => (text) => {
    assert.ok(text.includes(from), from);
    return text.replace(from, () => to);
  };
  const refuses = (target, actions, label, inspect) => {
    const before = [bytesOf(target.hookFile), bytesOf(target.receiptFile)];
    for (const action of actions) {
      locks.length = 0;
      const { ok, message } = target.run(action);
      const context = `${label} ${action}: ${message}`;
      assert.deepEqual([bytesOf(target.hookFile), bytesOf(target.receiptFile)], before, context);
      assert.equal(ok, false, context);
      inspect(message, action, context);
    }
  };
  const actions = ['check', 'link', 'unlink'];
  const owned = (label) => {
    const target = linkedHome(label);
    assert.equal(target.run('link').ok, true);
    return target;
  };
  const moved = (label) => {
    const target = hooksFromAnotherCheckout(label);
    fs.rmSync(target.checkout, { recursive: true });
    return target;
  };

  const hookEdits = [
    ['conflict first', 'version', edit('"version": 1', '"version": 2, "version": 1')],
    ['conflict last', 'version', edit('"version": 1', '"version": 1, "version": 2')],
    ['escaped', 'version', edit('"version": 1', String.raw`"\u0076ersion": 2, "version": 1`)],
    [
      'nested',
      'hooks.agentStop.0.type',
      (text) => {
        const at = text.indexOf('"type"', text.indexOf('"agentStop"'));
        return `${text.slice(0, at)}"type": "other", ${text.slice(at)}`;
      },
    ],
  ];
  for (const [state, create] of [
    ['owned', owned],
    ['moved', moved],
  ]) {
    for (const [kind, member, tamper] of hookEdits) {
      const target = create(`repeat-hook-${state}-${kind.replace(' ', '-')}`);
      fs.writeFileSync(target.hookFile, tamper(bytesOf(target.hookFile)));
      // The unlink of another checkout's hooks is refused by owner, not repaired here.
      refuses(
        target,
        state === 'moved' ? ['check', 'link'] : actions,
        `${state} ${kind}`,
        (message, action, context) => {
          assert.ok(message.includes('<file>'), context);
          assert.ok(message.includes(`repeats the JSON member ${member}`), context);
          assert.match(message, /preserved/, context);
          if (action === 'unlink')
            assert.match(message, /restore Peer's definition or remove the file yourself/i, context);
          else {
            assert.match(message, /restore the previously installed definition.*or remove the file/i, context);
            assert.match(message, LINK_COMMAND, context);
          }
        },
      );
    }
  }

  // Another checkout that still exists is named first, without removal advice.
  const other = hooksFromAnotherCheckout('repeat-hook-other-owner');
  fs.writeFileSync(other.hookFile, hookEdits[0][2](bytesOf(other.hookFile)));
  refuses(other, actions, 'other owner', (message, action, context) => {
    assert.ok(message.includes(other.checkout), context);
    assert.doesNotMatch(message, REMOVAL_ADVICE, context);
    if (action === 'unlink') assert.ok(message.includes('repeats the JSON member version'), context);
    else assert.match(message, /unlink there/, context);
  });

  // A reused hook file is not Peer's. A receipt that says both must not let
  // unlink delete it, whichever claim comes last.
  const claims = (target) => `"ownedHooks": {"file": ${target.exactBytes}}`;
  for (const [kind, member, tamper] of [
    ['claim last', 'ownedHooks', (target) => edit('"ownedHooks": {}', `"ownedHooks": {}, ${claims(target)}`)],
    ['claim first', 'ownedHooks', (target) => edit('"ownedHooks": {}', `${claims(target)}, "ownedHooks": {}`)],
    [
      'escaped claim',
      'ownedHooks',
      (target) => edit('"ownedHooks": {}', String.raw`"owned\u0048ooks": {}, ${claims(target)}`),
    ],
    [
      'nested claim',
      'ownedHooks.file',
      (target) =>
        edit('"ownedHooks": {}', `"ownedHooks": {"file": {}, ${claims(target).slice('"ownedHooks": {'.length)}`),
    ],
    ['source', 'sourceRoot', () => edit('"sourceRoot"', '"sourceRoot": "/elsewhere", "sourceRoot"')],
  ]) {
    const target = linkedHome(`repeat-receipt-${kind.replace(' ', '-')}`);
    fs.writeFileSync(target.hookFile, target.exactBytes);
    assert.equal(target.run('link').ok, true, kind);
    fs.writeFileSync(target.receiptFile, tamper(target)(bytesOf(target.receiptFile)));
    JSON.parse(bytesOf(target.receiptFile));
    refuses(target, actions, `reused, ${kind}`, (message, action, context) => {
      assert.ok(message.includes(`${target.receiptFile}: repeats the JSON member ${member};`), context);
      assert.match(message, /left unchanged/, context);
      // Unlink refuses at its first look at the receipt, before locking.
      if (action === 'unlink') assert.deepEqual(locks, [], context);
    });
  }
});

test('Copilot refuses extra receipt members, invalid UTF-8, and noncanonical numbers while preserving whitespace and key order', (t) => {
  const locks = [];
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (file, ...rest) => {
    if (String(file).endsWith('.lock')) locks.push(String(file));
    return Reflect.apply(openSync, fs, [file, ...rest]);
  });
  const actions = ['check', 'link', 'unlink'];
  const rawOf = (file) => fs.readFileSync(file);
  const refuses = (target, label, reason, { expectNoUnlinkLock = false } = {}) => {
    const beforeHook = rawOf(target.hookFile);
    const beforeReceipt = rawOf(target.receiptFile);
    for (const action of actions) {
      locks.length = 0;
      const { ok, message } = target.run(action);
      const context = `${label} ${action}: ${message}`;
      assert.equal(ok, false, context);
      assert.match(message, reason, context);
      assert.ok(rawOf(target.hookFile).equals(beforeHook), `${context} (hook bytes changed)`);
      assert.ok(rawOf(target.receiptFile).equals(beforeReceipt), `${context} (receipt bytes changed)`);
      if (expectNoUnlinkLock && action === 'unlink') assert.deepEqual(locks, [], context);
    }
  };
  const owned = (label) => {
    const target = linkedHome(label);
    assert.equal(target.run('link').ok, true, label);
    return target;
  };

  // 1. Extra top-level receipt member is refused and preserved across check, link, and unlink.
  const extraMember = owned('strict-extra-receipt-member');
  const parsedReceipt = JSON.parse(bytesOf(extraMember.receiptFile));
  fs.writeFileSync(extraMember.receiptFile, `${JSON.stringify({ ...parsedReceipt, operatorNote: 'keep' }, null, 2)}\n`);
  refuses(extraMember, 'extra receipt member', /unsupported or malformed ownership receipt/);

  // 2. Invalid UTF-8 (raw 0xFF) in receipt (including reused sourceRoot) and hook file.
  const badUtf8Receipt = owned('strict-invalid-utf8-receipt');
  const receiptRaw = rawOf(badUtf8Receipt.receiptFile);
  const idxNote = receiptRaw.indexOf(Buffer.from('"engine"'));
  assert.ok(idxNote > 0);
  fs.writeFileSync(
    badUtf8Receipt.receiptFile,
    Buffer.concat([
      receiptRaw.subarray(0, idxNote),
      Buffer.from('"note": "'),
      Buffer.from([0xff]),
      Buffer.from('", '),
      receiptRaw.subarray(idxNote),
    ]),
  );
  refuses(badUtf8Receipt, 'invalid UTF-8 in receipt', /not valid UTF-8/, { expectNoUnlinkLock: true });

  const badUtf8Reused = linkedHome('strict-invalid-utf8-reused-sourceRoot');
  fs.writeFileSync(badUtf8Reused.hookFile, badUtf8Reused.exactBytes);
  assert.equal(badUtf8Reused.run('link').ok, true);
  const reusedRaw = rawOf(badUtf8Reused.receiptFile);
  const srStart = reusedRaw.indexOf(Buffer.from('"sourceRoot": "')) + '"sourceRoot": "'.length;
  fs.writeFileSync(
    badUtf8Reused.receiptFile,
    Buffer.concat([reusedRaw.subarray(0, srStart), Buffer.from([0xff]), reusedRaw.subarray(srStart)]),
  );
  refuses(badUtf8Reused, 'invalid UTF-8 in reused receipt sourceRoot', /not valid UTF-8/, { expectNoUnlinkLock: true });

  const badUtf8Hook = owned('strict-invalid-utf8-hook');
  const hookRaw = rawOf(badUtf8Hook.hookFile);
  const key = process.platform === 'win32' ? '"powershell": "' : '"bash": "';
  const cmdStart = hookRaw.indexOf(Buffer.from(key)) + key.length;
  fs.writeFileSync(
    badUtf8Hook.hookFile,
    Buffer.concat([hookRaw.subarray(0, cmdStart), Buffer.from([0xff]), hookRaw.subarray(cmdStart)]),
  );
  refuses(badUtf8Hook, 'invalid UTF-8 in hook file', /not valid UTF-8/);

  // 3. Noncanonical JSON number tokens in receipt and hook file, at any depth.
  const deep = `"extra": ${'['.repeat(10_000)}1.0${']'.repeat(10_000)}, "version": 1`;
  for (const [label, from, to] of [
    ['receipt version 1.0', '"version": 1', '"version": 1.0'],
    ['receipt version 1.0000000000000001', '"version": 1', '"version": 1.0000000000000001'],
    ['receipt timeoutSec 30.0', '"timeoutSec": 30', '"timeoutSec": 30.0'],
    ['receipt deeply nested 1.0', '"version": 1', deep],
  ]) {
    const target = owned(`strict-${label.replace(/[^a-z0-9]+/gi, '-')}`);
    const text = bytesOf(target.receiptFile);
    assert.ok(text.includes(from), label);
    fs.writeFileSync(target.receiptFile, text.replace(from, to));
    refuses(target, label, /number is not written as Peer writes it/, { expectNoUnlinkLock: true });
  }
  for (const [label, from, to] of [
    ['hook version 1.0', '"version": 1', '"version": 1.0'],
    ['hook version 1.0000000000000001', '"version": 1', '"version": 1.0000000000000001'],
    ['hook timeoutSec 30.0', '"timeoutSec": 30', '"timeoutSec": 30.0'],
    ['hook timeoutSec 30.000000000000001', '"timeoutSec": 30', '"timeoutSec": 30.000000000000001'],
    ['hook deeply nested 1.0', '"version": 1', deep],
  ]) {
    const target = owned(`strict-${label.replace(/[^a-z0-9]+/gi, '-')}`);
    const text = bytesOf(target.hookFile);
    assert.ok(text.includes(from), label);
    fs.writeFileSync(target.hookFile, text.replace(from, to));
    refuses(target, label, /number is not written as Peer writes it/);
  }

  // 4. Whitespace and key reordering remain accepted across check, link, and unlink.
  const reordered = owned('strict-whitespace-key-order');
  const rec = JSON.parse(bytesOf(reordered.receiptFile));
  const hk = JSON.parse(bytesOf(reordered.hookFile));
  const reorderedReceipt = {
    ownedHooks: rec.ownedHooks,
    executable: rec.executable,
    sourceRoot: rec.sourceRoot,
    engine: rec.engine,
    version: rec.version,
  };
  const reorderedHook = { hooks: hk.hooks, version: hk.version };
  fs.writeFileSync(reordered.receiptFile, `${JSON.stringify(reorderedReceipt)}\n\n`);
  fs.writeFileSync(reordered.hookFile, `  ${JSON.stringify(reorderedHook)}  \n`);
  assert.equal(reordered.run('check').ok, true, 'reordered whitespace/keys must pass check');
  assert.equal(reordered.run('link').ok, true, 'reordered whitespace/keys must pass link');
  assert.equal(reordered.run('unlink').ok, true, 'reordered whitespace/keys must pass unlink');
  assert.equal(fs.existsSync(reordered.hookFile), false);
  assert.equal(fs.existsSync(reordered.receiptFile), false);
});

test('Copilot keeps a concurrent edit that changes only bytes a lossy decoder would hide', async (t) => {
  // A Node path may contain U+FFFD, the character that invalid UTF-8 also decodes to.
  const executable = path.join(scratch, 'node-\ufffd');
  const damage = (file) => {
    const raw = fs.readFileSync(file);
    const at = raw.indexOf(Buffer.from('\ufffd'));
    assert.ok(at > 0);
    const edited = Buffer.concat([raw.subarray(0, at), Buffer.from([0xff]), raw.subarray(at + 3)]);
    assert.equal(edited.toString('utf8'), raw.toString('utf8'));
    fs.writeFileSync(file, edited);
    return edited;
  };
  // Edit `file` in place right after the installer reads it under its lock.
  const editAfterLockedRead = (t, target, file) => {
    const { readFileSync } = fs;
    let edited = null;
    t.mock.method(fs, 'readFileSync', (from, ...rest) => {
      const result = Reflect.apply(readFileSync, fs, [from, ...rest]);
      if (edited === null && from === file && fs.existsSync(`${target.receiptFile}.lock`)) {
        edited = Buffer.alloc(0); // damage() reads the file again
        edited = damage(file);
      }
      return result;
    });
    return () => edited;
  };

  for (const action of ['link', 'unlink']) {
    for (const kind of ['hookFile', 'receiptFile']) {
      await t.test(`${action}, ${kind}`, (t) => {
        const target = linkedHome(`hidden-bytes-${action}-${kind}`);
        assert.equal(target.run('link', executable).ok, true);
        const otherKind = kind === 'hookFile' ? 'receiptFile' : 'hookFile';
        const otherBefore = fs.readFileSync(target[otherKind]);
        const edited = editAfterLockedRead(t, target, target[kind]);
        // The default Node path differs from the recorded one, so link must rewrite both files.
        const { ok, message } = target.run(action);
        t.mock.restoreAll();
        assert.ok(edited()?.length > 0, 'the edit was made');
        assert.ok(fs.existsSync(target[kind]), `the edited file was deleted: ${message}`);
        assert.ok(fs.readFileSync(target[kind]).equals(edited()), `the edited file was overwritten: ${message}`);
        assert.ok(fs.existsSync(target[otherKind]), `the companion file ${otherKind} was deleted: ${message}`);
        assert.ok(
          fs.readFileSync(target[otherKind]).equals(otherBefore),
          `the companion file ${otherKind} was overwritten: ${message}`,
        );
        assert.equal(ok, false, message);
        assert.match(message, /changed during installation; preserved/);
      });
    }
  }

  for (const action of ['link', 'unlink']) {
    for (const [label, mutateReceipt] of [
      [
        'ownership withdrawn',
        (raw) => {
          const parsed = JSON.parse(raw.toString('utf8'));
          return Buffer.from(`${JSON.stringify({ ...parsed, ownedHooks: {} }, null, 2)}\n`);
        },
      ],
      [
        'noncanonical version 1.0',
        (raw) => Buffer.from(raw.toString('utf8').replace('"version": 1', '"version": 1.0')),
      ],
      ['whitespace edit', (raw) => Buffer.concat([raw, Buffer.from('\n')])],
    ]) {
      await t.test(`${action}, concurrent receipt edit (${label}) preserves both files`, (t) => {
        const target = linkedHome(`concurrent-receipt-${action}-${label.replace(/[^a-z0-9]+/gi, '-')}`);
        assert.equal(target.run('link', executable).ok, true);
        const hookBefore = fs.readFileSync(target.hookFile);
        const { readFileSync } = fs;
        let editedReceipt = null;
        t.mock.method(fs, 'readFileSync', (from, ...rest) => {
          const result = Reflect.apply(readFileSync, fs, [from, ...rest]);
          if (editedReceipt === null && from === target.receiptFile && fs.existsSync(`${target.receiptFile}.lock`)) {
            editedReceipt = mutateReceipt(result);
            fs.writeFileSync(target.receiptFile, editedReceipt);
          }
          return result;
        });
        const { ok, message } = target.run(action);
        t.mock.restoreAll();
        assert.ok(editedReceipt !== null, 'the concurrent receipt edit was made');
        assert.equal(ok, false, message);
        assert.match(message, /changed during installation; preserved/);
        assert.ok(fs.existsSync(target.hookFile), `hook file was deleted: ${message}`);
        assert.ok(fs.readFileSync(target.hookFile).equals(hookBefore), `hook file was overwritten: ${message}`);
        assert.ok(fs.existsSync(target.receiptFile), `receipt file was deleted: ${message}`);
        assert.ok(
          fs.readFileSync(target.receiptFile).equals(editedReceipt),
          `receipt file was overwritten: ${message}`,
        );
      });
    }
  }

  await t.test('rollback after a failed receipt', (t) => {
    const target = linkedHome('hidden-bytes-rollback');
    const { linkSync } = fs;
    let edited;
    t.mock.method(fs, 'linkSync', (from, to) => {
      if (to !== target.receiptFile) return linkSync(from, to);
      edited = damage(target.hookFile);
      throw new Error('injected receipt failure');
    });
    const { ok, message } = target.run('link', executable);
    t.mock.restoreAll();
    assert.equal(ok, false);
    assert.ok(fs.existsSync(target.hookFile), `the edited file was deleted: ${message}`);
    assert.ok(fs.readFileSync(target.hookFile).equals(edited));
    assert.match(message, /<file>.*left in place/s);
  });
});

test('Copilot damaged receipt refusals give safe command-specific recovery and preserve non-content errors and other engines', (t) => {
  const actions = ['check', 'link', 'unlink'];
  const rawOf = (file) => fs.readFileSync(file);
  const owned = (label) => {
    const target = linkedHome(label);
    assert.equal(target.run('link').ok, true, label);
    return target;
  };
  const expectRecovery = (message, target, action, context) => {
    assert.ok(message.includes(target.receiptFile), `${context}: must name receipt file`);
    assert.ok(message.includes('<file>'), `${context}: must name hook file`);
    assert.match(message, /restore a valid receipt/i, `${context}: must offer receipt restoration`);
    assert.match(message, /another checkout/i, `${context}: must check other-checkout ownership`);
    assert.match(message, /remove the damaged receipt/i, `${context}: must name removing damaged receipt`);
    assert.match(message, /unedited/i, `${context}: must limit hook removal to unedited Peer file`);
    assert.match(
      message,
      /keep.*edited|edited.*keep|pre-existing/i,
      `${context}: must protect edited/pre-existing file`,
    );
    if (action === 'unlink') {
      assert.match(
        message,
        /rerun the same `unlink` command/,
        `${context}: must advise rerunning the same unlink command`,
      );
      assert.doesNotMatch(
        message,
        /unlink workflow --engine copilot/,
        `${context}: unlink must not hardcode --engine copilot`,
      );
      assert.doesNotMatch(
        message,
        /node tools\/install\.mjs link workflow --engine copilot/,
        `${context}: unlink must not advise link`,
      );
    } else {
      assert.match(message, /node tools\/install\.mjs link workflow --engine copilot/, `${context}: must name link`);
      assert.doesNotMatch(
        message,
        /node tools\/install\.mjs unlink workflow --engine copilot/,
        `${context}: ${action} must not advise unlink`,
      );
    }
  };

  const cases = [
    [
      'invalid UTF-8',
      (target) => {
        const raw = rawOf(target.receiptFile);
        const at = raw.indexOf(Buffer.from('"engine"'));
        return Buffer.concat([
          raw.subarray(0, at),
          Buffer.from('"x":"'),
          Buffer.from([0xff]),
          Buffer.from('",'),
          raw.subarray(at),
        ]);
      },
    ],
    ['invalid JSON', () => Buffer.from('{not json\n')],
    [
      'repeated member',
      (target) => Buffer.from(bytesOf(target.receiptFile).replace('"version": 1', '"version": 1, "version": 1')),
    ],
    [
      'noncanonical number',
      (target) => Buffer.from(bytesOf(target.receiptFile).replace('"version": 1', '"version": 1.0')),
    ],
    ['non-object JSON', () => Buffer.from('[]\n')],
    [
      'extra member',
      (target) =>
        Buffer.from(`${JSON.stringify({ ...JSON.parse(bytesOf(target.receiptFile)), operatorNote: 'keep' })}\n`),
    ],
    [
      'unsupported version',
      (target) => Buffer.from(`${JSON.stringify({ ...JSON.parse(bytesOf(target.receiptFile)), version: 2 })}\n`),
    ],
    [
      'unexpected hook',
      (target) => {
        const rec = JSON.parse(bytesOf(target.receiptFile));
        return Buffer.from(`${JSON.stringify({ ...rec, ownedHooks: { file: { version: 1, hooks: {} } } })}\n`);
      },
    ],
  ];

  for (const [label, corrupt] of cases) {
    const target = owned(`recovery-${label.replace(/[^a-z0-9]+/gi, '-')}`);
    fs.writeFileSync(target.receiptFile, corrupt(target));
    const beforeHook = rawOf(target.hookFile);
    const beforeReceipt = rawOf(target.receiptFile);
    for (const action of actions) {
      const { ok, message } = target.run(action);
      const context = `${label} ${action}: ${message}`;
      assert.equal(ok, false, context);
      assert.ok(rawOf(target.hookFile).equals(beforeHook), `${context}: hook bytes changed`);
      assert.ok(rawOf(target.receiptFile).equals(beforeReceipt), `${context}: receipt bytes changed`);
      expectRecovery(message, target, action, context);
    }
  }

  // Filesystem errors on the receipt keep the raw filesystem error without recovery wrapper.
  const unreadable = owned('recovery-eacces');
  const { readFileSync } = fs;
  t.mock.method(fs, 'readFileSync', (from, ...rest) => {
    if (from === unreadable.receiptFile) {
      const err = new Error(`EACCES: permission denied, open '${from}'`);
      err.code = 'EACCES';
      throw err;
    }
    return Reflect.apply(readFileSync, fs, [from, ...rest]);
  });
  for (const action of actions) {
    const { ok, message } = unreadable.run(action);
    assert.equal(ok, false, `${action}: ${message}`);
    assert.match(message, /EACCES/, `${action}: ${message}`);
    assert.doesNotMatch(message, /restore a valid receipt/i, `${action}: ${message}`);
  }
  t.mock.restoreAll();

  // Non-regular receipt (symlink) keeps the non-regular refusal without recovery wrapper.
  const symlinked = owned('recovery-symlink-receipt');
  const decoy = path.join(scratch, 'recovery-decoy-receipt.json');
  fs.writeFileSync(decoy, '{not json\n');
  fs.unlinkSync(symlinked.receiptFile);
  fs.symlinkSync(decoy, symlinked.receiptFile);
  for (const action of actions) {
    const { ok, message } = symlinked.run(action);
    assert.equal(ok, false, `${action}: ${message}`);
    assert.match(message, /expected a regular file/, `${action}: ${message}`);
    assert.doesNotMatch(message, /restore a valid receipt/i, `${action}: ${message}`);
  }

  // Other engines (Claude) keep their existing malformed receipt error without Copilot recovery advice.
  const claudeHome = path.join(scratch, 'recovery-claude-home');
  const claudeConfig = path.join(claudeHome, '.claude');
  const claudeSkills = path.join(claudeConfig, 'skills');
  fs.mkdirSync(claudeSkills, { recursive: true });
  fs.symlinkSync(
    path.join(sourceRoot, 'skills', 'successor'),
    path.join(claudeSkills, 'successor'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  fs.writeFileSync(path.join(claudeConfig, HOOK_RECEIPT_NAME), '{not json\n');
  const claudeOut = quietOut();
  const claudeOk = supportHooks({
    action: 'check',
    sourceRoot,
    scopes: [{ engine: 'claude', engines: ['claude'], dir: claudeSkills }],
    sets: ['workflow'],
    host: { platform: process.platform, home: claudeHome, env: { CLAUDE_CONFIG_DIR: claudeConfig } },
    out: claudeOut,
    engines: ['claude'],
  });
  assert.equal(claudeOk, false);
  const claudeMsg = claudeOut.errors.join('\n');
  assert.match(claudeMsg, /invalid JSON/);
  assert.doesNotMatch(claudeMsg, /restore a valid receipt/i);

  // Following the advice after link reinstalls an owned file, reuses a kept one and still refuses an edited one.
  for (const mode of ['owned', 'edited', 'reused']) {
    const target = linkedHome(`recovery-link-${mode}`);
    if (mode === 'reused') fs.writeFileSync(target.hookFile, target.exactBytes);
    assert.equal(target.run('link').ok, true, mode);
    if (mode === 'edited') fs.writeFileSync(target.hookFile, '{"custom":true}\n');
    const kept = rawOf(target.hookFile);
    fs.writeFileSync(target.receiptFile, '{broken\n');
    assert.equal(target.run('link').ok, false, mode);
    fs.unlinkSync(target.receiptFile);
    if (mode === 'owned') fs.unlinkSync(target.hookFile);
    const { ok, message } = target.run('link');
    assert.equal(ok, mode !== 'edited', `${mode}: ${message}`);
    assert.ok(rawOf(target.hookFile).equals(kept), `${mode}: ${message}`);
    if (mode === 'edited') assert.equal(fs.existsSync(target.receiptFile), false);
    else {
      const { ownedHooks } = JSON.parse(bytesOf(target.receiptFile));
      assert.deepEqual(Object.keys(ownedHooks), mode === 'owned' ? ['file'] : [], mode);
    }
  }

  // Follow-through CLI recovery for owned, edited, and reused files removes the successor skill link on rerun unlink.
  const installTool = path.join(sourceRoot, 'tools', 'install.mjs');
  const runCli = (args, home, copilotHome) =>
    spawnSync(process.execPath, [installTool, ...args], {
      cwd: sourceRoot,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
    });

  for (const mode of ['owned', 'edited', 'reused']) {
    const work = path.join(scratch, `recovery-cli-${mode}`);
    const home = path.join(work, 'home');
    const copilotHome = path.join(work, 'copilot-home');
    const hookFile = path.join(copilotHome, 'hooks', 'peer-successor.json');
    const receiptFile = path.join(copilotHome, HOOK_RECEIPT_NAME);
    const skillLink = path.join(copilotHome, 'skills', 'successor');
    fs.mkdirSync(home, { recursive: true });
    if (mode === 'reused') {
      fs.mkdirSync(path.dirname(hookFile), { recursive: true });
      const exact = `${JSON.stringify(hookConfig('copilot', path.join(sourceRoot, 'tools', 'successor.mjs'), process.execPath, process.platform), null, 2)}\n`;
      fs.writeFileSync(hookFile, exact);
    }
    const linked = runCli(['link', 'workflow', '--engine', 'copilot'], home, copilotHome);
    assert.equal(linked.status, 0, `${mode} link: ${linked.stderr}`);
    assert.equal(fs.lstatSync(skillLink).isSymbolicLink(), true, `${mode}: skill link must exist`);

    const editedBytes = Buffer.from('{"version":1,"hooks":{},"custom":true}\n');
    if (mode === 'edited') fs.writeFileSync(hookFile, editedBytes);
    const hookBefore = rawOf(hookFile);
    fs.writeFileSync(receiptFile, '{broken\n');

    // Refused unlink leaves the successor skill link and both files intact.
    const refused = runCli(['unlink', 'workflow', '--engine', 'copilot'], home, copilotHome);
    assert.notEqual(refused.status, 0, `${mode} refused unlink must fail`);
    assert.equal(fs.lstatSync(skillLink).isSymbolicLink(), true, `${mode}: refused unlink must keep skill link`);
    assert.ok(rawOf(hookFile).equals(hookBefore), `${mode}: refused unlink must keep hook file`);

    // Follow recovery: remove damaged receipt; remove hook file only when owned & unedited.
    fs.unlinkSync(receiptFile);
    if (mode === 'owned') fs.unlinkSync(hookFile);

    const recovered = runCli(['unlink', 'workflow', '--engine', 'copilot'], home, copilotHome);
    assert.equal(recovered.status, 0, `${mode} recovered unlink: ${recovered.stderr}`);
    assert.equal(fs.existsSync(skillLink), false, `${mode}: rerun unlink must remove successor skill link`);
    if (mode === 'owned') {
      assert.equal(fs.existsSync(hookFile), false, 'owned hook file removed');
    } else {
      assert.equal(fs.existsSync(hookFile), true, `${mode}: hook file must be preserved`);
      assert.ok(rawOf(hookFile).equals(hookBefore), `${mode}: hook file bytes must match`);
    }
  }
});

test('Copilot damaged receipt refusals say when the hook file is absent, and that advice works for every command', () => {
  for (const action of ['check', 'link', 'unlink']) {
    for (const recovery of ['restore the receipt', 'remove the receipt']) {
      const label = `${action}, ${recovery}`;
      const target = linkedHome(`absent-hook-${action}-${recovery.split(' ')[0]}`);
      assert.equal(target.run('link').ok, true, label);
      const valid = fs.readFileSync(target.receiptFile);
      fs.writeFileSync(target.receiptFile, '{broken\n');
      fs.unlinkSync(target.hookFile);

      const { ok, message } = target.run(action);
      assert.equal(ok, false, label);
      assert.match(message, /invalid JSON/, label);
      assert.match(message, /<file> is absent/, `${label}: ${message}`);
      assert.match(message, /restore a valid receipt/i, label);
      assert.ok(message.includes(`remove the damaged receipt ${target.receiptFile}`), `${label}: ${message}`);
      // Nobody can inspect, keep or remove a file that is not there.
      assert.doesNotMatch(message, /unedited|pre-existing|another checkout|<file> are preserved/i, label);
      if (action === 'unlink') {
        assert.match(message, /rerun the same `unlink` command/, label);
        assert.doesNotMatch(message, LINK_COMMAND, label);
      } else {
        assert.match(message, LINK_COMMAND, label);
      }
      assert.equal(bytesOf(target.receiptFile), '{broken\n', label);
      assert.equal(fs.existsSync(target.hookFile), false, label);

      if (recovery === 'restore the receipt') fs.writeFileSync(target.receiptFile, valid);
      else fs.unlinkSync(target.receiptFile);
      const rerun = target.run(action === 'unlink' ? 'unlink' : 'link');
      assert.equal(rerun.ok, true, `${label}: ${rerun.message}`);
      assert.equal(fs.existsSync(target.hookFile), action !== 'unlink', label);
      assert.equal(fs.existsSync(target.receiptFile), action !== 'unlink', label);
    }
  }

  // A `hooks` entry that is not a directory also establishes that the file is absent.
  for (const action of ['check', 'unlink']) {
    const target = linkedHome(`absent-hook-not-directory-${action}`);
    assert.equal(target.run('link').ok, true, action);
    fs.writeFileSync(target.receiptFile, '{broken\n');
    fs.rmSync(path.dirname(target.hookFile), { recursive: true });
    fs.writeFileSync(path.dirname(target.hookFile), '');
    assert.match(target.run(action).message, /<file> is absent/, action);
  }
});

test('Copilot damaged receipt refusals survive a hook file whose presence cannot be determined', (t) => {
  for (const action of ['check', 'link', 'unlink']) {
    const target = linkedHome(`uncertain-hook-${action}`);
    assert.equal(target.run('link').ok, true, action);
    fs.writeFileSync(target.receiptFile, '{broken\n');
    const { lstatSync } = fs;
    t.mock.method(fs, 'lstatSync', (file, ...rest) => {
      if (file !== target.hookFile) return Reflect.apply(lstatSync, fs, [file, ...rest]);
      throw Object.assign(new Error(`EACCES: permission denied, lstat '${file}'`), { code: 'EACCES' });
    });
    const { ok, message } = target.run(action);
    t.mock.restoreAll();
    assert.equal(ok, false, action);
    assert.match(message, /invalid JSON/, `${action}: ${message}`);
    assert.match(message, /remove <file> only if it is Peer's unedited file/, `${action}: ${message}`);
    assert.doesNotMatch(message, /<file> is absent|EACCES/, `${action}: ${message}`);
  }
});

test('Copilot unlink recovery with default shared ~/.agents/skills and Codex detected works for damaged receipts and edited hooks', () => {
  const installTool = path.join(sourceRoot, 'tools', 'install.mjs');
  const runCli = (args, home) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, PATH: '' };
    delete env.COPILOT_HOME;
    delete env.CODEX_HOME;
    delete env.CLAUDE_CONFIG_DIR;
    delete env.ANTIGRAVITY_HOME;
    return spawnSync(process.execPath, [installTool, ...args], {
      cwd: sourceRoot,
      encoding: 'utf8',
      env,
    });
  };

  for (const [selLabel, unlinkArgs] of [
    ['default', ['unlink', 'workflow']],
    ['explicit', ['unlink', 'workflow', '--engine', 'codex', '--engine', 'copilot']],
  ]) {
    for (const fault of ['damaged-receipt', 'edited-hook']) {
      const work = path.join(scratch, `shared-unlink-${selLabel}-${fault}`);
      const home = path.join(work, 'home');
      const copilotHome = path.join(home, '.copilot');
      const codexHome = path.join(home, '.codex');
      const sharedSkills = path.join(home, '.agents', 'skills');
      const hookFile = path.join(copilotHome, 'hooks', 'peer-successor.json');
      const receiptFile = path.join(copilotHome, HOOK_RECEIPT_NAME);
      const skillLink = path.join(sharedSkills, 'successor');
      fs.mkdirSync(copilotHome, { recursive: true });
      fs.mkdirSync(codexHome, { recursive: true });

      const linked = runCli(['link', 'workflow', '--engine', 'codex', '--engine', 'copilot'], home);
      assert.equal(linked.status, 0, `${selLabel} ${fault} link: ${linked.stderr}`);
      assert.equal(
        fs.lstatSync(skillLink).isSymbolicLink(),
        true,
        `${selLabel} ${fault}: shared skill link must exist`,
      );

      if (fault === 'damaged-receipt') {
        fs.writeFileSync(receiptFile, '{broken\n');
      } else {
        fs.writeFileSync(hookFile, '{"version":1,"hooks":{},"custom":true}\n');
      }

      const refused = runCli(unlinkArgs, home);
      assert.notEqual(refused.status, 0, `${selLabel} ${fault} refused unlink must fail`);
      const refusedOut = `${refused.stdout}\n${refused.stderr}`;
      assert.match(refusedOut, /rerun the same `unlink` command/, `${selLabel} ${fault}: ${refusedOut}`);
      assert.doesNotMatch(refusedOut, /unlink workflow --engine copilot/, `${selLabel} ${fault}: ${refusedOut}`);
      assert.equal(
        fs.lstatSync(skillLink).isSymbolicLink(),
        true,
        `${selLabel} ${fault}: shared skill link kept on refusal`,
      );

      // Guard still refuses a Copilot-only unlink while Codex shares ~/.agents/skills.
      const guardRefused = runCli(['unlink', 'workflow', '--engine', 'copilot'], home);
      assert.notEqual(guardRefused.status, 0, `${selLabel} ${fault}: shared-directory guard must remain active`);
      assert.match(guardRefused.stderr, /refusing unlink: .* is shared with detected engine\(s\) codex/);

      // Follow recovery and repeat the original unlink command.
      if (fault === 'damaged-receipt') {
        fs.unlinkSync(receiptFile);
        fs.unlinkSync(hookFile);
      } else {
        fs.unlinkSync(hookFile);
      }
      const recovered = runCli(unlinkArgs, home);
      assert.equal(recovered.status, 0, `${selLabel} ${fault} recovered unlink: ${recovered.stderr}`);
      assert.equal(fs.existsSync(skillLink), false, `${selLabel} ${fault}: shared skill link removed`);
      assert.equal(fs.existsSync(hookFile), false, `${selLabel} ${fault}: hook file removed`);
      assert.equal(fs.existsSync(receiptFile), false, `${selLabel} ${fault}: receipt removed`);
    }
  }
});

test('Copilot unlink without receipt reports hooks absent only on confirmed absence and completes damaged-receipt recovery', (t) => {
  const setup = (label) => {
    const work = path.join(scratch, `unlink-no-receipt-${label}`);
    const home = path.join(work, 'home');
    const copilotHome = path.join(work, 'copilot-home');
    const skillsDir = path.join(copilotHome, 'skills');
    const hooksDir = path.join(copilotHome, 'hooks');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.symlinkSync(
      path.join(sourceRoot, 'skills', 'successor'),
      path.join(skillsDir, 'successor'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const host = { platform: process.platform, home, env: { COPILOT_HOME: copilotHome } };
    const scopes = [{ engine: 'copilot', engines: ['copilot'], dir: skillsDir }];
    return {
      host,
      scopes,
      hooksDir,
      hookFile: path.join(hooksDir, 'peer-successor.json'),
      receiptFile: path.join(copilotHome, HOOK_RECEIPT_NAME),
    };
  };

  // 1. Confirmed absent hook file and no receipt -> hooks absent.
  {
    const { host, scopes, hookFile } = setup('absent');
    const out = quietOut();
    assert.equal(
      supportHooks({ action: 'unlink', sourceRoot, scopes, sets: ['workflow'], host, out, engines: ['copilot'] }),
      true,
    );
    assert.equal(out.infos.join('\n'), `hooks absent ${hookFile} (no hook file or ownership receipt)`);
    assert.doesNotMatch(out.infos.join('\n'), /hooks kept/);
  }

  // 1b. Confirmed absent hook file via ENOTDIR (`hooks` is a regular file) -> hooks absent.
  {
    const { host, scopes, hooksDir, hookFile } = setup('enotdir');
    fs.writeFileSync(hooksDir, 'not a directory\n');
    const out = quietOut();
    assert.equal(
      supportHooks({ action: 'unlink', sourceRoot, scopes, sets: ['workflow'], host, out, engines: ['copilot'] }),
      true,
    );
    assert.equal(out.infos.join('\n'), `hooks absent ${hookFile} (no hook file or ownership receipt)`);
    assert.doesNotMatch(out.infos.join('\n'), /hooks kept/);
  }

  // 2. Present unowned hook file and no receipt -> hooks kept.
  {
    const { host, scopes, hooksDir, hookFile } = setup('present');
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.writeFileSync(hookFile, '{"version":1,"hooks":{}}\n');
    const out = quietOut();
    assert.equal(
      supportHooks({ action: 'unlink', sourceRoot, scopes, sets: ['workflow'], host, out, engines: ['copilot'] }),
      true,
    );
    assert.equal(out.infos.join('\n'), `hooks kept ${hookFile} (no installer-owned entries)`);
  }

  // 3. Uncertain absence (unreadable hooks directory) -> hooks kept.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const { host, scopes, hooksDir, hookFile } = setup('uncertain');
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.chmodSync(hooksDir, 0o000);
    t.after(() => fs.chmodSync(hooksDir, 0o700));
    const out = quietOut();
    assert.equal(
      supportHooks({ action: 'unlink', sourceRoot, scopes, sets: ['workflow'], host, out, engines: ['copilot'] }),
      true,
    );
    assert.equal(out.infos.join('\n'), `hooks kept ${hookFile} (no installer-owned entries)`);
  }

  // 4. Complete damaged-receipt recovery with absent hook file -> hooks absent on rerun.
  {
    const { host, scopes, hookFile, receiptFile } = setup('recovery');
    assert.equal(
      supportHooks({
        action: 'link',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: quietOut(),
        engines: ['copilot'],
      }),
      true,
    );
    fs.unlinkSync(hookFile);
    fs.writeFileSync(receiptFile, '{damaged\n');
    const refused = quietOut();
    assert.equal(
      supportHooks({
        action: 'unlink',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: refused,
        engines: ['copilot'],
      }),
      false,
    );
    assert.match(refused.errors.join('\n'), /is absent/);
    fs.unlinkSync(receiptFile);
    const recovered = quietOut();
    assert.equal(
      supportHooks({
        action: 'unlink',
        sourceRoot,
        scopes,
        sets: ['workflow'],
        host,
        out: recovered,
        engines: ['copilot'],
      }),
      true,
    );
    assert.equal(recovered.infos.join('\n'), `hooks absent ${hookFile} (no hook file or ownership receipt)`);
  }
});

test('Copilot link and unlink with a held installer lock advise safe recovery, preserve files and retry cleanly', () => {
  const installTool = path.join(sourceRoot, 'tools', 'install.mjs');
  const work = path.join(scratch, 'held-installer-lock-copilot');
  const home = path.join(work, 'home');
  const copilotHome = path.join(work, 'copilot-home');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(copilotHome, { recursive: true });
  const hookFile = path.join(copilotHome, 'hooks', 'peer-successor.json');
  const receiptFile = path.join(copilotHome, HOOK_RECEIPT_NAME);
  const lockFile = `${receiptFile}.lock`;
  const runCli = (args) => {
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      COPILOT_HOME: copilotHome,
      PATH: '',
    };
    delete env.CODEX_HOME;
    delete env.CLAUDE_CONFIG_DIR;
    delete env.ANTIGRAVITY_HOME;
    return spawnSync(process.execPath, [installTool, ...args], { cwd: sourceRoot, encoding: 'utf8', env });
  };

  // Link once so hook file and receipt exist.
  const initial = runCli(['link', 'workflow', '--engine', 'copilot']);
  assert.equal(initial.status, 0, initial.stderr);
  const hookBefore = fs.readFileSync(hookFile, 'utf8');
  const receiptBefore = fs.readFileSync(receiptFile, 'utf8');

  // Hold the lock and verify both link and unlink fail with recovery advice and leave all files untouched.
  fs.writeFileSync(lockFile, 'held-by-other');
  for (const action of ['link', 'unlink']) {
    const blocked = runCli([action, 'workflow', '--engine', 'copilot']);
    assert.equal(blocked.status, 1, `${action} must exit 1 on held lock`);
    assert.ok(blocked.stderr.includes(lockFile), `${action} stderr must name lock path: ${blocked.stderr}`);
    assert.match(blocked.stderr, /EEXIST/, `${action} stderr must preserve EEXIST`);
    assert.match(blocked.stderr, /another installer may be running/i, `${action} stderr must explain contention`);
    assert.match(blocked.stderr, /remove .*lock.*confirm|confirm.*none is running|only .*none is/i, blocked.stderr);
    assert.match(blocked.stderr, /rerun|retry/i, blocked.stderr);
    assert.equal(fs.readFileSync(hookFile, 'utf8'), hookBefore);
    assert.equal(fs.readFileSync(receiptFile, 'utf8'), receiptBefore);
    assert.equal(fs.readFileSync(lockFile, 'utf8'), 'held-by-other');
  }

  // Removing the lock allows a clean retry of both link and unlink.
  fs.unlinkSync(lockFile);
  assert.equal(runCli(['link', 'workflow', '--engine', 'copilot']).status, 0);
  const unlinked = runCli(['unlink', 'workflow', '--engine', 'copilot']);
  assert.equal(unlinked.status, 0, unlinked.stderr);
  assert.equal(fs.existsSync(hookFile), false);
  assert.equal(fs.existsSync(receiptFile), false);
});
