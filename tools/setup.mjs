#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { backup, checkCatalog, orcaCommand, prerequisite, previousSource, runtime } from './lib/setup-orca.mjs';
import { agy, claudeCache, packagePlan, reviewerLinks, reviewerScopes } from './lib/setup-profiles.mjs';
import { runInstall } from './install.mjs';
import { sourceRoot, terminal } from './lib/cli.mjs';
import { ignoreCoverage, trackedLocalPaths } from './lib/bind.mjs';
import { git } from './lib/git.mjs';
import { checkLinks, checkReferences, isOwnedLink, link, PACKAGE_SKILLS } from './lib/install.mjs';
import { commandOnPath, INSTALL_ENGINES, resolveEngines } from './lib/install-engines.mjs';
import { supportHooks } from './lib/install-support.mjs';
import { hostContext } from './lib/paths.mjs';
import { checkPluginPayload } from './lib/plugin-payload.mjs';
import { probeCodexHooks } from './lib/setup-hooks.mjs';
import { hookConfig } from './lib/successor.mjs';

export function cloneOrigin(root) {
  return git(['config', '--file', path.join(root, '.git', 'config'), '--get-all', 'remote.origin.url']).trim();
}

function requireOrigin(root, owner, readOrigin) {
  const url = readOrigin(root);
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)(iokaio|corrabora|corrobora-io)\/peer-skills-and-workflows(-iokaio)?(?:\.git)?\/?$/i.exec(
      url,
    );
  const actual = match?.[1].toLowerCase();
  if (owner === 'iokaio' ? actual !== owner || !match[2] : !['corrabora', 'corrobora-io'].includes(actual) || match[2])
    throw new Error(
      root +
        ': expected a persistent clone of ' +
        owner +
        '/peer-skills-and-workflows' +
        (owner === 'iokaio' ? '-iokaio' : ''),
    );
}

function exists(file) {
  return Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
}

function pluginConflicts(host, engines, out) {
  let clean = true;
  for (const engine of INSTALL_ENGINES.filter((e) => engines.includes(e.id))) {
    const [dir] = engine.configDirs(host);
    const plugin =
      engine.id === 'copilot'
        ? path.join(dir, 'installed-plugins', 'peer', 'peer')
        : path.join(dir, 'plugins', engine.id === 'antigravity' ? 'peer' : 'cache/peer/peer');
    if (engine.id === 'claude' ? claudeCache(dir, out) : exists(plugin) && fs.readdirSync(plugin).length) {
      out.error('Review possible duplicate ' + engine.id + ' plugin at ' + plugin + ' before linking. See INSTALL.md.');
      clean = false;
    }
  }
  return !clean;
}

function reportWorkers(repo, out, values) {
  const overrides = ['profile', 'assign'].flatMap((key) => (values[key] ?? []).flatMap((value) => ['--' + key, value]));
  const resolved = JSON.parse(
    execFileSync(process.execPath, [path.join(sourceRoot, 'tools', 'resolve.mjs'), '--repo', repo, ...overrides], {
      encoding: 'utf8',
    }),
  );
  out.info('Recommended workers for ' + resolved.checkout + ' (explicit task instructions take precedence)');
  for (const [role, worker] of Object.entries(resolved.assignments))
    out.info(
      [
        role,
        worker.agent,
        worker.model,
        worker.effort ?? 'default effort',
        '(assignment ' + worker.assignedBy + ', profile ' + worker.profileFrom + ')',
      ].join(' '),
    );
  return resolved.assignments;
}

function checkOrca(host, scopes, out) {
  const command = orcaCommand(host);
  const cli = path.isAbsolute(command)
    ? fs.statSync(command, { throwIfNoEntry: false })?.isFile()
    : commandOnPath(command, host);
  out.info('Orca CLI ' + command + (cli ? ' found' : ' missing'));
  let ready = Boolean(cli);
  for (const { dir } of scopes) {
    const skill = path.join(dir, 'orchestration', 'SKILL.md');
    const found = fs.statSync(skill, { throwIfNoEntry: false })?.isFile();
    out.info('Orchestration ' + (found ? 'found ' : 'missing ') + skill);
    if (!found) ready = false;
  }
  if (!ready) out.error('Orca prerequisites incomplete. See INSTALL.md before starting peer work.');
  return ready;
}

// Only the fork entry point authorizes migration. Never run code from the old checkout.
export function runSetup(
  argv,
  { host = hostContext(), out = terminal, readOrigin = cloneOrigin, call = runtime(host), plugin = agy } = {},
) {
  const [action, ...args] = argv;
  const { values } = parseArgs({
    args,
    options: {
      live: { type: 'boolean' },
      'check-hooks': { type: 'boolean' },
      from: { type: 'string' },
      repo: { type: 'string' },
      preview: { type: 'boolean' },
      engine: { type: 'string' },
      antigravity: { type: 'string' },
      profile: { type: 'string', multiple: true },
      assign: { type: 'string', multiple: true },
    },
  });
  if (
    !['install', 'doctor', 'migrate', 'update', 'setup-orca', 'unlink-hooks'].includes(action) ||
    (action === 'unlink-hooks') !== (values.engine !== undefined) ||
    (values['check-hooks'] && !['doctor', 'setup-orca'].includes(action)) ||
    (values.antigravity !== undefined && !['linked', 'packaged'].includes(values.antigravity)) ||
    (action !== 'setup-orca' && (action === 'migrate') !== (values.from !== undefined))
  )
    throw new Error(
      'Usage: node tools/setup.mjs install|update|doctor|migrate|setup-orca|unlink-hooks [--engine <id>] [--antigravity linked|packaged] [--live] [--check-hooks (doctor or setup-orca)] [--from <Corrabora clone>] [--repo <target>] [--preview]',
    );
  const version = git(['--version']).trim();
  out.info('Source ' + sourceRoot + ' | Node ' + process.version + ' | ' + version);
  const [, major, minor] = /git version (\d+)\.(\d+)/.exec(version) ?? [];
  if (!(+major > 2 || (+major === 2 && +minor >= 31))) throw new Error('Git 2.31 or later required');
  requireOrigin(sourceRoot, 'iokaio', readOrigin);
  if (action === 'unlink-hooks') {
    if (!INSTALL_ENGINES.some((engine) => engine.id === values.engine)) throw new Error('Specify one hook engine');
    const context = { action: 'unlink', engines: [values.engine], scopes: [], host, sourceRoot, out };
    if (!supportHooks({ ...context, preview: true })) return 1;
    if (values.preview) return 0;
    backup(host, context.engines, [], out);
    return supportHooks(context) ? 0 : 1;
  }
  const selection = resolveEngines({ host, sourceRoot });
  const engines = selection.engines.map((e) => e.id);
  if (!engines.length) throw new Error('No supported engines detected');
  out.info('Detected engines ' + engines.join(', '));
  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  if (nodeMajor < 22 || (engines.includes('antigravity') && nodeMajor === 22 && nodeMinor < 13))
    throw new Error('Use Node 22 or newer (22.13+ for Antigravity)');
  const scopes = selection.skillScopes;
  const packaged =
    engines.includes('antigravity') &&
    (values.antigravity ?? (host.platform === 'win32' ? 'packaged' : 'linked')) === 'packaged';
  const linked = engines.filter((id) => !packaged || id !== 'antigravity');
  const allScopes = [...scopes, ...reviewerScopes(host)];
  const plan = packaged ? packagePlan({ host, sourceRoot, plugin, out }) : null;
  if (packaged && !plan) return 1;
  const ready = checkOrca(host, scopes, out);
  const duplicate = pluginConflicts(host, linked, out);
  const current = checkPluginPayload({ sourceRoot, out });
  const assignments = reportWorkers(path.resolve(values.repo ?? sourceRoot), out, values);
  if (values.repo !== undefined) {
    const checkout = fs.realpathSync.native(values.repo);
    if (trackedLocalPaths(checkout).length)
      throw new Error('Tracked local workflow records in ' + checkout + '. Resolve before succession.');
    if (!ignoreCoverage(checkout).ignored)
      out.info(
        'Before local run storage or succession, run node tools/bind.mjs exclude --repo "' +
          checkout +
          '" with project authorization.',
      );
  }
  const setup = action === 'setup-orca';
  let installOrca;
  if (setup || values.live) {
    const installed = checkCatalog(assignments, call, out);
    if (setup || action === 'doctor') {
      const targets = [...new Set([...engines, ...Object.values(assignments).map((a) => a.agent)])].filter((id) =>
        installed.has(id),
      );
      installOrca = prerequisite(call, targets, out, { checkOnly: !setup });
    }
  }
  const flags = linked.flatMap((id) => ['--engine', id]);
  const sharedOnly =
    packaged && !linked.includes('codex') ? scopes.filter((scope) => scope.engines.includes('antigravity')) : [];
  const runLinked = (command, replaceFrom) => {
    if (linked.length && runInstall([command, ...flags], { host, out, replaceFrom })) return 1;
    if (!sharedOnly.length) return 0;
    const operation = command === 'link' ? link : checkLinks;
    return operation({ sourceRoot, scopes: sharedOnly, platform: host.platform, out, replaceFrom }) ? 0 : 1;
  };
  if (values['check-hooks']) {
    if (!linked.includes('codex')) {
      out.error('Cannot check Codex hooks without a detected Codex engine.');
      return 1;
    }
    try {
      // Exercise only our generated commands. Never execute entries read from user settings.
      probeCodexHooks(hookConfig('codex', path.join(sourceRoot, 'tools', 'successor.mjs')).hooks);
      out.info(
        'Codex synthetic hooks passed (SessionStart, UserPromptSubmit, Stop). Live delivery and trust unverified.',
      );
    } catch (error) {
      out.error('Codex synthetic hooks failed: ' + error.message);
      return 1;
    }
  }
  if (action === 'doctor') {
    for (const engine of new Set([...engines, 'copilot', 'grok']))
      out.info(engine + ': skill loading not verified in a fresh session.');
    const status = runLinked('check');
    const reviewers = reviewerLinks(host, null, out);
    if (packaged && !plan.ready)
      out.error(
        'Antigravity package or hook configuration needs updating. Review setup-orca --preview before applying.',
      );
    return status || !current || duplicate || !ready || !reviewers || (packaged && !plan.ready) ? 1 : 0;
  }
  if (duplicate || !current || !checkReferences({ sourceRoot, out })) return 1;
  let replaceFrom;
  if (setup && values.from === undefined) values.from = previousSource(allScopes, sourceRoot);
  if (values.from !== undefined) {
    if (!values.from.trim()) throw new Error('Specify the previous checkout');
    replaceFrom = fs.realpathSync.native(values.from);
    requireOrigin(replaceFrom, 'corrabora', readOrigin);
    out.info('Previous source ' + replaceFrom);
  }
  for (const skill of PACKAGE_SKILLS) {
    const target = path.join(sourceRoot, 'skills', skill);
    if (!fs.statSync(path.join(target, 'SKILL.md')).isFile()) throw new Error('Invalid skill ' + target);
    for (const { dir } of scopes) {
      const dest = path.join(dir, skill);
      if (isOwnedLink(dest, target)) continue;
      const present = exists(dest);
      if (present && !(replaceFrom && isOwnedLink(dest, path.join(replaceFrom, 'skills', skill))))
        throw new Error('Preserved conflicting entry ' + dest + '. Run doctor and see INSTALL.md for migration.');
      if (values.preview) out.info((present ? 'Replace ' : 'Create ') + dest + ' -> ' + target);
    }
  }
  const shared = scopes.some((scope) => scope.engines.includes('codex') || scope.engines.includes('antigravity'));
  const cleanup = reviewerLinks(host, shared ? replaceFrom : null, out);
  if (!cleanup) return 1;
  const detach = (preview) =>
    supportHooks({
      action: 'unlink',
      switchingPackage: true,
      preview,
      host,
      sourceRoot,
      engines: ['antigravity'],
      scopes,
      out,
      replaceFrom,
    });
  if (packaged && !detach(true)) return 1;
  if (!supportHooks({ action: 'link', preview: true, host, sourceRoot, engines: linked, scopes, out, replaceFrom }))
    return 1;
  if (values.preview) {
    out.info('Link and hook preview passed. No changes made.');
    return 0;
  }
  if (setup || replaceFrom || packaged) backup(host, engines, allScopes, out);
  if (setup) {
    installOrca();
    if (!checkOrca(host, scopes, out)) return 1;
  }
  if (runLinked('link', replaceFrom) || runLinked('check')) return 1;
  if (packaged) {
    if (!detach(false)) return 1;
    plan.apply();
  }
  cleanup();
  return 0;
}

if (
  process.argv[1] &&
  fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))
) {
  try {
    process.exitCode = runSetup(process.argv.slice(2));
  } catch (error) {
    terminal.error(error.message);
    process.exitCode = 1;
  }
}
