import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { supportHookScopes } from './install-engines.mjs';
import { PACKAGE_SKILLS } from './install.mjs';

export function orcaCommand({ env, platform }) {
  return (
    env.ORCA_CLI_COMMAND ||
    (env.ORCA_DEV_REPO_ROOT ? 'orca-dev' : platform === 'linux' && !env.ORCA_TERMINAL_HANDLE ? 'orca-ide' : 'orca')
  );
}

export function runtime(host) {
  return (...args) => {
    const data = JSON.parse(
      execFileSync(orcaCommand(host), [...args, '--json'], {
        encoding: 'utf8',
        timeout: 60000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      }),
    );
    if (data.error) throw new Error(data.error.code);
    // Skills installation returns both an outer plan and a nested result.
    return data.plan ? data : (data.result ?? data);
  };
}

// A missing shared recommendation does not prevent installing unrelated skills.
export function checkCatalog(assignments, call, out) {
  const installed = new Set(call('agent', 'installed', '--environment', 'local').agents.map((a) => a.id));
  const models = new Map();
  const failures = [];
  const warnings = [];
  for (const [key, { agent, model, effort, assignedBy, profileFrom }] of Object.entries(assignments)) {
    const problems = assignedBy === 'shared' && profileFrom === 'shared' ? warnings : failures;
    if (!installed.has(agent)) {
      problems.push(key + ' missing engine ' + agent);
      continue;
    }
    if (!models.has(agent))
      models.set(agent, call('agent', 'models', '--environment', 'local', '--agent', agent).models);
    const item = models.get(agent).find((m) => m.id === model);
    if (!item) problems.push(key + ' unavailable model ' + agent + ' ' + model);
    else if (effort && !item.efforts?.some((e) => e.value === effort))
      problems.push(key + ' unsupported effort ' + model + ' ' + effort);
  }
  if (failures.length) throw new Error(failures.join('\n'));
  for (const warning of warnings)
    out.info('Recommendation unavailable: ' + warning + '. Specify an override before dispatch.');
  if (!warnings.length) out.info('Verified live Orca profiles for ' + [...models.keys()].join(', '));
  return installed;
}

export function prerequisite(call, agents, out, { checkOnly = false } = {}) {
  if (!agents.length) throw new Error('No installed Orca agents selected');
  const args = ['skills', 'install', '--skill', 'orchestration', '--agent', agents.join(',')];
  const readPlan = () => call(...args, '--dry-run').plan.skills.find((s) => s.name === 'orchestration')?.ops;
  const ops = readPlan();
  if (!ops?.length) throw new Error('No Orca orchestration installation plan');
  for (const op of ops) {
    out.info('Orca ' + op.kind + ' ' + op.path);
    if (!['keep', 'write', 'link'].includes(op.kind)) throw new Error('Resolve the Orca skill conflict before setup');
  }
  if (checkOnly && ops.some((op) => op.kind !== 'keep'))
    throw new Error('Missing orchestration installation. Run setup-orca -Preview.');
  return () => {
    if (ops.every((op) => op.kind === 'keep')) return;
    call(...args);
    const after = readPlan();
    if (
      !after?.length ||
      after.some((op) => op.kind !== 'keep') ||
      ops.some((op) => !after.some((entry) => entry.path === op.path))
    ) {
      throw new Error(
        'Orca did not complete orchestration installation. Inspect the remaining operations with --preview.',
      );
    }
  };
}

export function previousSource(scopes, sourceRoot) {
  const roots = new Set();
  for (const { dir } of scopes)
    for (const skill of PACKAGE_SKILLS) {
      const file = path.join(dir, skill);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
      const root = path.dirname(path.dirname(fs.realpathSync.native(file)));
      if (root !== sourceRoot) roots.add(root);
    }
  if (roots.size > 1) throw new Error('Multiple previous checkouts found. Inspect links before migration.');
  return [...roots][0];
}

export function backup(host, engines, scopes, out) {
  const base = path.join(host.home, '.agents', '.iokaio-backups');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const folder = fs.mkdtempSync(path.join(base, 'peer-'));
  const links = {};
  for (const { dir } of scopes)
    for (const skill of PACKAGE_SKILLS) {
      const file = path.join(dir, skill);
      links[file] = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(file) : null;
    }
  const files = {};
  for (const { engine, file, receiptFile } of supportHookScopes(host, engines)) {
    for (const src of [file, receiptFile]) {
      const stat = fs.lstatSync(src, { throwIfNoEntry: false });
      files[src] = null;
      if (!stat) continue;
      if (!stat.isFile()) throw new Error('Expected regular file ' + src);
      const name = engine + '-' + path.basename(src);
      fs.writeFileSync(path.join(folder, name), fs.readFileSync(src), { flag: 'wx', mode: 0o600 });
      files[src] = name;
    }
  }
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ links, files }, null, 2), {
    flag: 'wx',
    mode: 0o600,
  });
  out.info('Backup ' + folder);
}
