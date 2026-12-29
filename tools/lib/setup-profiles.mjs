import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isOwnedLink, PACKAGE_SKILLS, removeLink } from './install.mjs';

export function agy(...args) {
  return execFileSync('agy', ['plugin', ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
}

const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

// Fingerprint the entire installed copy. An extra file, symlink or user edit
// must prevent a later update from overwriting a different installation.
function fingerprint(root) {
  const hash = createHash('sha256');
  function visit(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const entry = fs.lstatSync(file);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile())
        hash.update(JSON.stringify([path.relative(root, file), entry.size])).update(fs.readFileSync(file));
      else throw new Error('Unexpected plugin entry ' + file);
    }
  }
  visit(root);
  return hash.digest('hex');
}

export function packagePlan({ host, sourceRoot, plugin, out }) {
  const source = path.join(sourceRoot, 'plugins', 'peer');
  const config = path.join(host.home, '.gemini', 'config');
  const dest = path.join(config, 'plugins', 'peer');
  const receipt = path.join(config, '.iokaio-peer-package.json');
  const wanted = fingerprint(source);
  const read = () => {
    if (!stat(dest)) return null;
    if (!stat(dest).isDirectory()) throw new Error('Unexpected plugin path ' + dest);
    return fingerprint(dest);
  };
  const current = read();
  if (stat(receipt) && !stat(receipt).isFile()) throw new Error('Unexpected receipt ' + receipt);
  const prior = stat(receipt) && JSON.parse(fs.readFileSync(receipt, 'utf8'));
  if (current && current !== wanted && !(prior?.digest === current && prior.sourceRoot === sourceRoot)) {
    out.error(
      'Unrecognized or edited duplicate antigravity plugin at ' +
        dest +
        '. Verify its source before replacing it. See INSTALL.md.',
    );
    return null;
  }
  // A stale copy cannot list skills added since it was installed, so before a
  // refresh only its registration is checked; contents are checked once the
  // package matches this checkout.
  const verify = (contents = true) => {
    const item = JSON.parse(plugin('list', '--json')).find((entry) => entry.name === 'peer');
    if (
      !item?.enabled ||
      path.resolve(item.path) !== dest ||
      (contents &&
        (!item.hooks?.includes('peer-successor') || !PACKAGE_SKILLS.every((skill) => item.skills?.includes(skill))))
    )
      throw new Error(
        'Check agy plugin list --json. Expected the enabled local peer package with all skills and peer-successor.',
      );
  };
  if (current) verify(current === wanted);
  else if (JSON.parse(plugin('list', '--json')).some((entry) => entry.name === 'peer'))
    throw new Error('An Antigravity peer plugin is registered at a different location.');
  const hooks = path.join(config, 'hooks.json');
  const linked = stat(hooks) && Object.hasOwn(JSON.parse(fs.readFileSync(hooks, 'utf8')), 'peer-successor');
  out.info((current === wanted ? 'Keep ' : current ? 'Refresh ' : 'Install ') + 'Antigravity package ' + dest);
  if (linked) out.info('Linked Antigravity successor hook must be removed before using the package.');
  return {
    ready: current === wanted && !linked,
    apply() {
      if (read() !== current) throw new Error('Antigravity package changed during setup');
      if (current !== wanted) plugin('install', source);
      if (read() !== wanted) throw new Error('Antigravity installation differs from this checkout');
      verify();
      if (prior?.digest !== wanted || prior.sourceRoot !== sourceRoot)
        fs.writeFileSync(receipt, JSON.stringify({ sourceRoot, digest: wanted }) + '\n', { mode: 0o600 });
    },
  };
}

export function claudeCache(dir, out) {
  const cache = path.join(dir, 'plugins', 'cache', 'peer', 'peer');
  const registry = path.join(dir, 'plugins', 'installed_plugins.json');
  if (stat(registry)) {
    const { plugins } = JSON.parse(fs.readFileSync(registry, 'utf8'));
    if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins))
      throw new Error('Unknown Claude plugin registry format');
    if (
      Object.entries(plugins).some(
        ([key, entries]) => key.startsWith('peer@') && (!Array.isArray(entries) || entries.length),
      )
    )
      return true;
  }
  const versions = stat(cache) ? fs.readdirSync(cache) : [];
  if (!versions.length) return false;
  if (!stat(registry) || versions.some((v) => !stat(path.join(cache, v, '.orphaned_at'))?.isFile())) return true;
  out.info('Warning: unregistered orphaned Claude cache left untouched. Restart old sessions. ' + cache);
  return false;
}

export function reviewerScopes(host) {
  return (host.env.COPILOT_HOME ? ['grok'] : ['copilot', 'grok']).map((engine) => ({
    engine,
    dir: path.join(host.home, '.' + engine, 'skills'),
  }));
}

export function reviewerLinks(host, replaceFrom, out) {
  const entries = [];
  let conflict = false;
  for (const { dir } of reviewerScopes(host)) {
    for (const skill of PACKAGE_SKILLS) {
      const file = path.join(dir, skill);
      if (!stat(file)) continue;
      const old = replaceFrom && path.join(replaceFrom, 'skills', skill);
      if (!old || !isOwnedLink(file, old)) {
        out.error('Review duplicate reviewer skill, preserved ' + file);
        conflict = true;
        continue;
      }
      out.info('Remove old reviewer link ' + file + ' after checking shared skills');
      entries.push({ file, old });
    }
  }
  if (conflict) return null;
  return () => {
    for (const { file, old } of entries) {
      if (!isOwnedLink(file, old)) throw new Error('Reviewer link changed during setup: ' + file);
      removeLink(file, host.platform);
    }
  };
}
