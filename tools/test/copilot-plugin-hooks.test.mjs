// The native Copilot plugin registers Peer's successor hooks through its
// explicit hooks/copilot.json declaration, and package validation requires
// exactly that active contract.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPluginPackage } from '../lib/plugin-package.mjs';
import * as hookEvents from '../lib/successor-hook-events.mjs';
import { hookConfig } from '../lib/successor.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

const expectedHooks = {
  version: 1,
  hooks: Object.fromEntries(
    ['sessionStart', 'userPromptSubmitted', 'agentStop'].map((event) => [
      event,
      [
        {
          type: 'command',
          bash: `node "\${COPILOT_PLUGIN_ROOT}/tools/successor.mjs" hook --engine copilot --event ${event}`,
          powershell: `node "$env:COPILOT_PLUGIN_ROOT/tools/successor.mjs" hook --engine copilot --event ${event}`,
          timeoutSec: 30,
        },
      ],
    ]),
  ),
};

function packageCopy() {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-copilot-plugin-hooks-'));
  for (const part of ['.antigravity-plugin', '.claude-plugin', '.agents', '.github/plugin', 'plugins']) {
    fs.cpSync(path.join(root, part), path.join(copy, part), {
      recursive: true,
      filter: (source) => path.basename(source) !== 'node_modules',
    });
  }
  return copy;
}

test('hooks/copilot.json registers the three Copilot successor events through COPILOT_PLUGIN_ROOT', () => {
  assert.deepEqual(read('hooks/copilot.json'), expectedHooks);
  assert.deepEqual(read('plugins/peer/hooks/copilot.json'), expectedHooks);
});

test('package validation refuses a Copilot hook file that drifts from the active contract', () => {
  const drifts = {
    empty: () => ({ version: 1, hooks: {} }),
    missingEvent: (v) => {
      delete v.hooks.agentStop;
      return v;
    },
    wrongEngine: (v) => {
      v.hooks.agentStop[0].bash = v.hooks.agentStop[0].bash.replace('--engine copilot', '--engine claude');
      return v;
    },
    wrongRoot: (v) => {
      v.hooks.sessionStart[0].bash = v.hooks.sessionStart[0].bash.replace('COPILOT_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT');
      return v;
    },
  };
  for (const [name, drift] of Object.entries(drifts)) {
    const copy = packageCopy();
    try {
      const file = path.join(copy, 'plugins/peer/hooks/copilot.json');
      fs.writeFileSync(file, `${JSON.stringify(drift(structuredClone(expectedHooks)), null, 2)}\n`);
      const errors = [];
      const ok = checkPluginPackage({ sourceRoot: copy, out: { info() {}, error: (line) => errors.push(line) } });
      assert.equal(ok, false, `${name} must fail package validation`);
      assert.ok(
        errors.some((line) => line.includes('hooks/copilot.json')),
        `${name} needs a diagnostic naming hooks/copilot.json: ${errors.join('\n')}`,
      );
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }
});

test('package validation refuses numbers that parsing would round or respell, and any other value', () => {
  const copy = packageCopy();
  try {
    // Change the authored and generated copies alike, so comparing them cannot reveal the drift.
    const files = ['hooks/copilot.json', 'plugins/peer/hooks/copilot.json'].map((file) => path.join(copy, file));
    fs.mkdirSync(path.join(copy, 'hooks'));
    const canonical = fs.readFileSync(path.join(root, 'hooks/copilot.json'), 'utf8');
    const validate = (text) => {
      for (const file of files) fs.writeFileSync(file, text);
      const errors = [];
      const ok = checkPluginPackage({ sourceRoot: copy, out: { info() {}, error: (line) => errors.push(line) } });
      return { ok, message: errors.join('\n') };
    };
    assert.deepEqual(validate(canonical), { ok: true, message: '' });

    for (const [member, value, drifted] of [
      ['version', '1', '1.0'],
      ['version', '1', '1.0000000000000001'],
      ['timeoutSec', '30', '30.0'],
      ['timeoutSec', '30', '30.0000000000000001'],
    ]) {
      const text = canonical.replace(`"${member}": ${value}`, `"${member}": ${drifted}`);
      assert.notEqual(text, canonical);
      const { ok, message } = validate(text);
      assert.equal(ok, false, `${member} ${drifted}`);
      assert.match(message, /hooks\/copilot\.json: noncanonical numeric literal/, `${member} ${drifted}`);
      assert.ok(!message.includes(drifted), `${member} ${drifted}: ${message}`);
    }
    for (const [member, value, drifted] of [
      ['version', '1', '2'],
      ['timeoutSec', '30', '31'],
    ]) {
      const { ok, message } = validate(canonical.replace(`"${member}": ${value}`, `"${member}": ${drifted}`));
      assert.equal(ok, false, `${member} ${drifted}`);
      assert.match(message, /hooks\/copilot\.json/, `${member} ${drifted}`);
      assert.doesNotMatch(message, /noncanonical/, `${member} ${drifted}`);
    }

    // Every validated JSON file follows the same rule.
    validate(canonical);
    const catalog = path.join(copy, '.claude-plugin/archive-reference.json');
    fs.writeFileSync(catalog, fs.readFileSync(catalog, 'utf8').replace('{', '{\n  "extra": 1.0,'));
    assert.match(validate(canonical).message, /\.claude-plugin\/archive-reference\.json: noncanonical numeric literal/);
    fs.copyFileSync(path.join(root, '.claude-plugin/archive-reference.json'), catalog);

    // A number at any depth is checked, and before repeated members, whichever repeat holds it.
    const added = (members) => validate(canonical.replace('{', `{${members},`)).message;
    const nested = (value) => `"extra":${'['.repeat(10_000)}${value}${']'.repeat(10_000)}`;
    assert.match(added(nested('1.0')), /hooks\/copilot\.json: noncanonical numeric literal/);
    assert.match(added('"extra":1.0,"extra":1'), /hooks\/copilot\.json: noncanonical numeric literal/);
    assert.match(added('"extra":1,"extra":1'), /hooks\/copilot\.json: duplicate member extra/);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test('COPILOT_HOOK_TIMEOUT_SEC is owned by successor-hook-events.mjs and matched by hooks/copilot.json and hookConfig', () => {
  assert.equal(hookEvents.COPILOT_HOOK_TIMEOUT_SEC, 30);
  const staticHooks = read('hooks/copilot.json');
  const generated = hookConfig('copilot', '/repo/tools/successor.mjs', '/usr/bin/node', 'darwin');
  for (const event of Object.keys(hookEvents.COPILOT_HOOK_EVENTS)) {
    assert.equal(staticHooks.hooks[event][0].timeoutSec, hookEvents.COPILOT_HOOK_TIMEOUT_SEC);
    assert.equal(generated.hooks[event][0].timeoutSec, hookEvents.COPILOT_HOOK_TIMEOUT_SEC);
  }
});
