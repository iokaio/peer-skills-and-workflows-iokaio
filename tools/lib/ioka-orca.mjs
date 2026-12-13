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
    return data.result ?? data;
  };
}

// Discovery reads each provider once. Refuse a missing capability before editing any links.
export function checkCatalog(assignments, call, out) {
  const installed = new Set(call('agent', 'installed', '--environment', 'local').agents.map((a) => a.id));
  const models = new Map();
  const failures = [];
  for (const [key, { agent, model, effort }] of Object.entries(assignments)) {
    if (!installed.has(agent)) {
      failures.push(key + ' missing engine ' + agent);
      continue;
    }
    if (!models.has(agent))
      models.set(agent, call('agent', 'models', '--environment', 'local', '--agent', agent).models);
    const item = models.get(agent).find((m) => m.id === model);
    if (!item) failures.push(key + ' unavailable model ' + agent + ' ' + model);
    else if (effort && !item.efforts?.some((e) => e.value === effort))
      failures.push(key + ' unsupported effort ' + model + ' ' + effort);
  }
  if (failures.length) throw new Error(failures.join('\n'));
  out.info('Verified live Orca profiles for ' + [...models.keys()].join(', '));
  return installed;
}

export function prerequisite(call, agents, out) {
  const args = ['skills', 'install', '--skill', 'orchestration', '--agent', agents.join(',')];
  const plan = call(...args, '--dry-run');
  const ops = plan.plan.skills.find((s) => s.name === 'orchestration')?.ops;
  if (!ops?.length) throw new Error('No Orca orchestration installation plan');
  for (const op of ops) {
    out.info('Orca ' + op.kind + ' ' + op.path);
    if (!['keep', 'write', 'link'].includes(op.kind)) throw new Error('Resolve the Orca skill conflict before setup');
  }
  return () => {
    if (ops.every((op) => op.kind === 'keep')) return;
    if (!call(...args).executed) throw new Error('Orca did not install orchestration');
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
