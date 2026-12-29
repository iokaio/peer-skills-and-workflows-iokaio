import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { runCheck } from '../../devops/scripts/check.mjs';
import { registry, runCheckSuite } from '../../devops/scripts/lint.mjs';
import { archiveReleaseUrl, SEMVER, SHA256_HEX } from '../lib/plugin-archive-format.mjs';
import { probeCodexHooks } from '../lib/setup-hooks.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (relative) => {
  const file = path.join(root, relative);
  assert.ok(fs.existsSync(file), `Git package requires ${relative}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};
const copyPackageFixture = (prefix) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    for (const part of ['.antigravity-plugin', '.claude-plugin', '.agents', '.github/plugin', 'plugins']) {
      fs.cpSync(path.join(root, part), path.join(copy, part), {
        recursive: true,
        filter: (source) => path.basename(source) !== 'node_modules',
      });
    }
  } catch (error) {
    fs.rmSync(copy, { recursive: true, force: true });
    throw error;
  }
  return copy;
};

test('root catalogs and payload follow the hybrid release-archive and Git-backed contract', () => {
  const payload = 'plugins/peer';
  const codex = read(`${payload}/.codex-plugin/plugin.json`);
  const claude = read(`${payload}/.claude-plugin/plugin.json`);
  const antigravity = read(`${payload}/.antigravity-plugin/plugin.json`);
  const codexCatalog = read('.agents/plugins/marketplace.json');
  const claudeCatalog = read('.claude-plugin/archive-reference.json');
  const antigravityCatalog = read('.antigravity-plugin/archive-reference.json');
  for (const value of [codex, claude, antigravity, codexCatalog, claudeCatalog, antigravityCatalog]) {
    assert.equal(value.name, 'peer');
  }
  for (const catalog of [codexCatalog, claudeCatalog, antigravityCatalog]) {
    assert.equal(catalog.plugins.length, 1);
    assert.equal(catalog.plugins[0].name, 'peer');
  }
  assert.deepEqual(codexCatalog.plugins[0].source, { source: 'local', path: `./${payload}` });
  assert.equal(claudeCatalog.plugins[0].source.source, 'archive');
  assert.match(antigravity.version, SEMVER);
  assert.equal(claude.version, antigravity.version);
  assert.equal(codex.version, undefined, 'Codex release identity comes from Git');
  assert.equal(claudeCatalog.plugins[0].source.url, antigravityCatalog.plugins[0].source.url);
  assert.equal(claudeCatalog.plugins[0].source.sha256, antigravityCatalog.plugins[0].source.sha256);
  assert.match(claudeCatalog.plugins[0].source.sha256, SHA256_HEX);
  assert.equal(codex.skills, './skills/');
  for (const base of ['', payload]) {
    assert.equal(fs.existsSync(path.join(root, base, 'plugin.json')), false);
    assert.equal(fs.existsSync(path.join(root, base, 'hooks/hooks.json')), false);
  }
  for (const [engine, manifest, variable] of [
    ['codex', codex, 'PLUGIN_ROOT'],
    ['claude', claude, 'CLAUDE_PLUGIN_ROOT'],
  ]) {
    assert.equal(manifest.hooks, `./hooks/${engine}.json`);
    const hooks = read(path.posix.join(payload, manifest.hooks)).hooks;
    assert.deepEqual(Object.keys(hooks).sort(), ['SessionStart', 'Stop', 'UserPromptSubmit']);
    for (const groups of Object.values(hooks)) {
      assert.deepEqual(groups, [
        {
          hooks: [
            {
              type: 'command',
              command: `node "\${${variable}}/tools/successor.mjs" hook --engine ${engine}`,
            },
          ],
        },
      ]);
    }
  }
});

test('packaged Codex commands restore a registered session after plugin root expansion', () => {
  const plugin = path.join(root, 'plugins', 'peer');
  const manifest = read('plugins/peer/.codex-plugin/plugin.json');
  const { hooks } = read(path.join('plugins/peer', manifest.hooks));
  for (const groups of Object.values(hooks)) {
    const handler = groups[0].hooks[0];
    assert.equal(handler.command, 'node "${PLUGIN_ROOT}/tools/successor.mjs" hook --engine codex');
    handler.command = handler.command.replace('${PLUGIN_ROOT}', () => plugin);
  }
  probeCodexHooks(hooks);
});

test('the offline gate validates the native package and rejects drift', async (t) => {
  const validator = path.join(root, 'tools/lib/plugin-package.mjs');
  assert.ok(fs.existsSync(validator), 'the package needs an offline plugin package validator');
  assert.equal(
    runCheckSuite(registry, ['--only=plugin-package']),
    0,
    'the canonical gate runs the native package validator',
  );
  const { checkPluginPackage } = await import(pathToFileURL(validator).href);
  const errors = [];
  const out = {
    info() {},
    error(message) {
      errors.push(message);
    },
  };
  assert.equal(checkPluginPackage({ sourceRoot: root, out }), true, errors.join('\n'));
  const edit = (file, change) => (copy) => {
    const target = path.join(copy, file);
    const value = JSON.parse(fs.readFileSync(target, 'utf8'));
    change(value);
    fs.writeFileSync(target, JSON.stringify(value));
  };
  const mutations = {
    name: edit('plugins/peer/.claude-plugin/plugin.json', (v) => {
      v.name = 'peer2';
    }),
    escapingHooks: edit('plugins/peer/.codex-plugin/plugin.json', (v) => {
      v.hooks = './../hooks/codex.json';
    }),
    catalogSource: edit('.claude-plugin/archive-reference.json', (v) => {
      v.plugins[0].source = './';
    }),
    archiveUrlMismatch: edit('.antigravity-plugin/archive-reference.json', (v) => {
      v.plugins[0].source.url = archiveReleaseUrl('9.9.9');
    }),
    archiveShaMismatch: edit('.antigravity-plugin/archive-reference.json', (v) => {
      v.plugins[0].source.sha256 = 'f'.repeat(64);
    }),
    archiveHttpUrl: edit('.claude-plugin/archive-reference.json', (v) => {
      v.plugins[0].source.url = v.plugins[0].source.url.replace(/^https:/, 'http:');
    }),
    antigravityMissingVersion: edit('plugins/peer/.antigravity-plugin/plugin.json', (v) => {
      delete v.version;
    }),
    antigravityVersionMismatch: edit('plugins/peer/.antigravity-plugin/plugin.json', (v) => {
      v.version = '9.9.9';
    }),
    claudeMissingVersion: edit('plugins/peer/.claude-plugin/plugin.json', (v) => {
      delete v.version;
    }),
    catalogField: edit('.agents/plugins/marketplace.json', (v) => {
      delete v.plugins[0].policy;
    }),
    missingComponent: edit('plugins/peer/.codex-plugin/plugin.json', (v) => {
      v.skills = './missing/';
    }),
    wrongEngine: edit('plugins/peer/hooks/claude.json', (v) => {
      v.hooks.Stop[0].hooks[0].command = v.hooks.Stop[0].hooks[0].command.replace('--engine claude', '--engine codex');
    }),
    version: edit('plugins/peer/.codex-plugin/plugin.json', (v) => {
      v.version = '1.0.0';
    }),
    portableManifest: (copy) => fs.writeFileSync(path.join(copy, 'plugins/peer/plugin.json'), '{"name":"peer"}'),
    defaultHooks: (copy) => fs.writeFileSync(path.join(copy, 'plugins/peer/hooks/hooks.json'), '{}'),
    payloadGit: (copy) => fs.mkdirSync(path.join(copy, 'plugins/peer/.git')),
    linkedHooks: (copy) => {
      fs.renameSync(path.join(copy, 'plugins/peer/hooks'), `${copy}-hooks`);
      fs.symlinkSync(
        `${copy}-hooks`,
        path.join(copy, 'plugins/peer/hooks'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    },
    straySkill: (copy) => {
      fs.mkdirSync(path.join(copy, 'plugins/peer/skills/stray'));
      fs.writeFileSync(path.join(copy, 'plugins/peer/skills/stray/SKILL.md'), '---\nname: stray\n---\n');
    },
    copilotCatalogShadow: (copy) => {
      fs.mkdirSync(path.join(copy, '.plugin'), { recursive: true });
      fs.writeFileSync(path.join(copy, '.plugin/marketplace.json'), '{"name":"peer","plugins":[]}');
    },
    copilotManifestShadow: (copy) => {
      fs.mkdirSync(path.join(copy, 'plugins/peer/.plugin'), { recursive: true });
      fs.writeFileSync(path.join(copy, 'plugins/peer/.plugin/plugin.json'), '{"name":"peer"}');
    },
    copilotMisplacedCatalog: (copy) => {
      fs.copyFileSync(
        path.join(copy, '.github/plugin/marketplace.json'),
        path.join(copy, 'plugins/peer/.github/plugin/marketplace.json'),
      );
    },
    copilotCatalogVersion: edit('.github/plugin/marketplace.json', (v) => {
      v.plugins[0].version = '1.0.0';
    }),
    copilotCatalogSource: edit('.github/plugin/marketplace.json', (v) => {
      v.plugins[0].source = './';
    }),
    copilotManifestVersion: edit('plugins/peer/.github/plugin/plugin.json', (v) => {
      v.version = '1.0.0';
    }),
    copilotMissingHooks: edit('plugins/peer/.github/plugin/plugin.json', (v) => {
      delete v.hooks;
    }),
    copilotRedirectedHooks: edit('plugins/peer/.github/plugin/plugin.json', (v) => {
      v.hooks = './hooks/claude.json';
    }),
    copilotActiveHook: (copy) => {
      fs.writeFileSync(
        path.join(copy, 'plugins/peer/hooks/copilot.json'),
        JSON.stringify({ version: 1, hooks: { sessionStart: [{ type: 'command', bash: 'echo hi' }] } }),
      );
    },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, async () => {
      const copy = copyPackageFixture(`peer-package-${name}-`);
      try {
        errors.length = 0;
        assert.equal(
          checkPluginPackage({ sourceRoot: copy, out }),
          true,
          `unmodified ${name} fixture: ${errors.join('\n')}`,
        );
        mutate(copy);
        errors.length = 0;
        assert.equal(checkPluginPackage({ sourceRoot: copy, out }), false, `${name} must fail package validation`);
        assert.ok(errors.length, `${name} needs an actionable diagnostic`);
        if (name === 'name') {
          errors.length = 0;
          assert.equal(await runCheck(['plugin-package'], { root: copy, out }), 1);
          assert.deepEqual(errors, [
            'FAIL    plugin package (plugins/peer): .claude-plugin/plugin.json: name must be peer',
          ]);
        }
      } finally {
        fs.rmSync(copy, { recursive: true, force: true });
        fs.rmSync(`${copy}-hooks`, { recursive: true, force: true });
      }
    });
  }
});

test('Copilot Git-backed marketplace catalog and payload manifest follow the unversioned contract', async () => {
  const catalogPath = '.github/plugin/marketplace.json';
  const sourceManifestPath = '.github/plugin/plugin.json';
  const payloadManifestPath = 'plugins/peer/.github/plugin/plugin.json';

  const catalog = read(catalogPath);
  assert.deepEqual(Object.keys(catalog).sort(), ['name', 'owner', 'plugins']);
  assert.equal(catalog.name, 'peer');
  assert.deepEqual(Object.keys(catalog.owner), ['name']);
  assert.equal(typeof catalog.owner.name, 'string');
  assert.notEqual(catalog.owner.name.trim(), '');
  assert.equal(catalog.plugins.length, 1);
  assert.deepEqual(Object.keys(catalog.plugins[0]).sort(), ['name', 'source']);
  assert.equal(catalog.plugins[0].name, 'peer');
  assert.equal(catalog.plugins[0].source, './plugins/peer');
  assert.equal(catalog.plugins[0].version, undefined);

  const sourceManifest = read(sourceManifestPath);
  const payloadManifest = read(payloadManifestPath);
  assert.deepEqual(payloadManifest, sourceManifest);
  assert.deepEqual(Object.keys(payloadManifest).sort(), ['description', 'hooks', 'name']);
  assert.equal(payloadManifest.name, 'peer');
  assert.equal(typeof payloadManifest.description, 'string');
  assert.notEqual(payloadManifest.description.trim(), '');
  assert.equal(payloadManifest.version, undefined);
  assert.equal(payloadManifest.hooks, './hooks/copilot.json');

  const sourceHooks = read('hooks/copilot.json');
  const payloadHooks = read('plugins/peer/hooks/copilot.json');
  assert.deepEqual(payloadHooks, sourceHooks);
  assert.equal(payloadHooks.version, 1);
  assert.deepEqual(Object.keys(payloadHooks.hooks).sort(), ['agentStop', 'sessionStart', 'userPromptSubmitted']);

  const { checkPluginPackage } = await import(path.join(root, 'tools/lib/plugin-package.mjs'));
  for (const target of [catalogPath, payloadManifestPath]) {
    const copy = copyPackageFixture('peer-copilot-missing-');
    try {
      fs.rmSync(path.join(copy, target));
      const errors = [];
      const out = { info() {}, error: (line) => errors.push(line) };
      assert.equal(checkPluginPackage({ sourceRoot: copy, out }), false, `removing ${target} must fail validation`);
      assert.ok(
        errors.some((line) => line.includes(target) || line.includes(path.posix.basename(target))),
        `expected diagnostic naming ${target}, got: ${errors.join('\n')}`,
      );
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }
});

test('package validation rejects conflicting duplicate JSON members at any depth with file and member path', async () => {
  const { checkPluginPackage } = await import(path.join(root, 'tools/lib/plugin-package.mjs'));
  const cases = [
    {
      name: 'copilot manifest duplicate hooks',
      file: 'plugins/peer/.github/plugin/plugin.json',
      content:
        '{\n  "name": "peer",\n  "description": "Peer",\n  "hooks": "./hooks/claude.json",\n  "hooks": "./hooks/copilot.json"\n}\n',
      expectedFile: '.github/plugin/plugin.json',
      expectedPath: 'hooks',
    },
    {
      name: 'copilot hook file duplicate hooks',
      file: 'plugins/peer/hooks/copilot.json',
      content:
        '{\n  "version": 1,\n  "hooks": { "sessionStart": [{ "type": "command", "bash": "echo hi" }] },\n  "hooks": {}\n}\n',
      expectedFile: 'hooks/copilot.json',
      expectedPath: 'hooks',
    },
    {
      name: 'nested duplicate member in marketplace owner',
      file: '.github/plugin/marketplace.json',
      content:
        '{\n  "name": "peer",\n  "owner": { "name": "other", "name": "corrabora" },\n  "plugins": [{ "name": "peer", "source": "./plugins/peer" }]\n}\n',
      expectedFile: '.github/plugin/marketplace.json',
      expectedPath: 'owner.name',
    },
  ];
  for (const entry of cases) {
    const copy = copyPackageFixture('peer-dup-json-');
    try {
      fs.writeFileSync(path.join(copy, entry.file), entry.content);
      const errors = [];
      const out = { info() {}, error: (line) => errors.push(line) };
      assert.equal(checkPluginPackage({ sourceRoot: copy, out }), false, `${entry.name} must fail validation`);
      const text = errors.join('\n');
      assert.equal(text.includes(entry.expectedFile), true, `diagnostic must name ${entry.expectedFile}: ${text}`);
      assert.equal(
        text.includes(`duplicate member ${entry.expectedPath}`),
        true,
        `diagnostic must name member ${entry.expectedPath}: ${text}`,
      );
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }
});

test('package validation rejects invalid UTF-8 bytes and BOM while preserving valid Unicode', async () => {
  const { checkPluginPackage } = await import(path.join(root, 'tools/lib/plugin-package.mjs'));
  const target = 'plugins/peer/.github/plugin/plugin.json';
  // 1. Invalid UTF-8 byte inside a Copilot declaration string must be refused naming the file.
  const invalidCopy = copyPackageFixture('peer-invalid-utf8-');
  try {
    const invalidBytes = Buffer.concat([
      Buffer.from('{\n  "name": "peer",\n  "description": "Peer ', 'utf8'),
      Buffer.from([0xff]),
      Buffer.from('",\n  "hooks": "./hooks/copilot.json"\n}\n', 'utf8'),
    ]);
    fs.writeFileSync(path.join(invalidCopy, target), invalidBytes);
    const errors = [];
    const out = { info() {}, error: (line) => errors.push(line) };
    assert.equal(checkPluginPackage({ sourceRoot: invalidCopy, out }), false, 'invalid UTF-8 must fail validation');
    const text = errors.join('\n');
    assert.equal(text.includes('plugin package (plugins/peer)'), true, `diagnostic must name the payload: ${text}`);
    assert.equal(
      text.includes('.github/plugin/plugin.json: invalid UTF-8'),
      true,
      `diagnostic must name the manifest and invalid UTF-8: ${text}`,
    );
  } finally {
    fs.rmSync(invalidCopy, { recursive: true, force: true });
  }

  // 2. UTF-8 BOM must still be rejected, naming the declaration path.
  const bomCopy = copyPackageFixture('peer-bom-utf8-');
  try {
    const original = fs.readFileSync(path.join(bomCopy, target));
    fs.writeFileSync(path.join(bomCopy, target), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), original]));
    const errors = [];
    const out = { info() {}, error: (line) => errors.push(line) };
    assert.equal(checkPluginPackage({ sourceRoot: bomCopy, out }), false, 'UTF-8 BOM must still fail validation');
    const text = errors.join('\n');
    assert.equal(text.includes('plugin package (plugins/peer)'), true, `diagnostic must name the payload: ${text}`);
    assert.equal(
      text.includes('.github/plugin/plugin.json: invalid JSON:'),
      true,
      `diagnostic must name the manifest and invalid JSON: ${text}`,
    );
  } finally {
    fs.rmSync(bomCopy, { recursive: true, force: true });
  }

  // 3. Incomplete JSON in a Copilot declaration must be rejected, naming the declaration path.
  const syntaxCopy = copyPackageFixture('peer-invalid-json-');
  try {
    fs.writeFileSync(path.join(syntaxCopy, target), '{\n', 'utf8');
    const errors = [];
    const out = { info() {}, error: (line) => errors.push(line) };
    assert.equal(checkPluginPackage({ sourceRoot: syntaxCopy, out }), false, 'incomplete JSON must fail validation');
    const text = errors.join('\n');
    assert.equal(text.includes('plugin package (plugins/peer)'), true, `diagnostic must name the payload: ${text}`);
    assert.equal(
      text.includes('.github/plugin/plugin.json: invalid JSON:'),
      true,
      `diagnostic must name the manifest and invalid JSON: ${text}`,
    );
  } finally {
    fs.rmSync(syntaxCopy, { recursive: true, force: true });
  }

  // 4. Valid multibyte Unicode in a declaration string must pass.
  const unicodeCopy = copyPackageFixture('peer-valid-utf8-');
  try {
    const unicodeJson = '{\n  "name": "peer",\n  "description": "Peer · café",\n  "hooks": "./hooks/copilot.json"\n}\n';
    fs.writeFileSync(path.join(unicodeCopy, target), unicodeJson, 'utf8');
    const errors = [];
    const out = { info() {}, error: (line) => errors.push(line) };
    assert.equal(
      checkPluginPackage({ sourceRoot: unicodeCopy, out }),
      true,
      `valid Unicode must pass validation: ${errors.join('\n')}`,
    );
  } finally {
    fs.rmSync(unicodeCopy, { recursive: true, force: true });
  }
});
