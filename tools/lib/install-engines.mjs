// Engine descriptors and host detection for the linked checkout installer.
// Detection runs behind injectable command, filesystem and owned-link seams so
// offline tests stay deterministic independently of what exists on the host.

import fs from 'node:fs';
import { isOwnedLink, ownedLinksForUnlink, PACKAGE_SKILLS, selectedSkills } from './install.mjs';
import { canonical, canonicalLocation, pathFor, requireHome } from './paths.mjs';

export const HOOK_RECEIPT_NAME = '.peer-skills-and-workflows-successor-hooks.json';
/** Peer's installer-owned hook file in Copilot's `hooks/` directory. */
export const COPILOT_HOOK_FILE_NAME = 'peer-successor.json';

function claudeConfigDir({ platform, env, home }) {
  const p = pathFor(platform);
  requireHome(home, p);
  return env.CLAUDE_CONFIG_DIR && p.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : p.join(home, '.claude');
}

function codexConfigDir({ platform, env, home }, { strict = false } = {}) {
  const p = pathFor(platform);
  requireHome(home, p);
  if (strict && env.CODEX_HOME && !p.isAbsolute(env.CODEX_HOME)) {
    throw new Error('CODEX_HOME must be absolute to install user hooks independently of the working directory');
  }
  return env.CODEX_HOME && p.isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : p.join(home, '.codex');
}

function agentsSkillDir({ platform, home }) {
  const p = pathFor(platform);
  requireHome(home, p);
  return p.join(home, '.agents', 'skills');
}

function antigravityConfigDir({ platform, home }) {
  const p = pathFor(platform);
  requireHome(home, p);
  return p.join(home, '.gemini', 'config');
}

/**
 * A host environment value the installer refuses to interpret, such as an
 * unusable engine home. The CLI reports it as a failed operation (exit 1),
 * not a usage error.
 */
export class EngineEnvironmentError extends Error {}

/**
 * True when `value` names one location independently of the working
 * directory. On Windows that means drive-qualified (`C:\…`, `C:/…`), a complete
 * UNC share (`\\server\share…`, `//server/share…`) or the extended-length form
 * of either (`\\?\C:\…`, `\\?\UNC\server\share…`). Rooted paths without a drive
 * (`\copilot`), incomplete shares (`\\server`), device paths (`\\.\pipe`) and
 * mixed leading separators are refused even though Node calls some absolute.
 */
function isQualifiedAbsolutePath(value, platform) {
  if (platform !== 'win32') return pathFor(platform).isAbsolute(value);
  return (
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^(?:\\\\|\/\/)(?![?.](?:[\\/]|$))[^\\/]+[\\/][^\\/]+/.test(value) ||
    /^\\\\\?\\(?:[A-Za-z]:\\|UNC\\[^\\]+\\[^\\]+)/i.test(value)
  );
}

/**
 * Copilot's explicit home, or null when `COPILOT_HOME` is unset. An empty,
 * padded or relative value, or on Windows one without a drive or complete UNC
 * share, would depend on the working directory or silently fall back to the
 * default home, so it throws instead.
 */
function explicitCopilotHome({ platform, env }) {
  const value = env.COPILOT_HOME;
  if (value === undefined) return null;
  if (value.trim() === '' || value !== value.trim() || !isQualifiedAbsolutePath(value, platform)) {
    const windows = platform === 'win32' ? ', including a drive letter or \\\\server\\share on Windows' : '';
    throw new EngineEnvironmentError(
      `COPILOT_HOME must be an absolute path without leading or trailing whitespace${windows} (got ${JSON.stringify(value)}); unset it to use ~/.copilot with the shared ~/.agents/skills`,
    );
  }
  return value;
}

/** Copilot's home directory: an explicit absolute `COPILOT_HOME`, else `~/.copilot`; throws for an unusable value. */
export function copilotConfigDir(host) {
  const p = pathFor(host.platform);
  requireHome(host.home, p);
  return explicitCopilotHome(host) ?? p.join(host.home, '.copilot');
}

function copilotSkillDir(host) {
  const p = pathFor(host.platform);
  requireHome(host.home, p);
  const explicit = explicitCopilotHome(host);
  return explicit === null ? agentsSkillDir(host) : p.join(explicit, 'skills');
}

function isSharedSkillScope(engine, host) {
  return typeof engine?.sharedSkillScope === 'function'
    ? Boolean(engine.sharedSkillScope(host))
    : Boolean(engine?.sharedSkillScope);
}

function copilotProviderWarnings(host, { skills, fsOps = fs, canonicalPath }) {
  const p = pathFor(host.platform);
  const explicit = explicitCopilotHome(host);
  const configDir = copilotConfigDir(host);
  const activeSkillDir = copilotSkillDir(host);
  // Without COPILOT_HOME, Copilot also loads ~/.copilot/skills beside the shared links. Copilot CLI
  // 1.0.117 did not read ~/.agents/skills with a separate absolute home; setting the home to
  // ~/.copilot itself was not tested. The installer applies that to every absolute home and checks
  // no alternate skill directory.
  const alternateSkillDir = explicit === null ? p.join(configDir, 'skills') : null;
  const warnings = [];

  if (
    alternateSkillDir !== null &&
    physicalDirectory(alternateSkillDir, host, canonicalPath) !== physicalDirectory(activeSkillDir, host, canonicalPath)
  ) {
    for (const skill of skills) {
      const candidate = p.join(alternateSkillDir, skill);
      try {
        fsOps.lstatSync(candidate);
        warnings.push(
          `warning copilot: another possible skill provider exists at ${candidate} ` +
            '(verify effective loading with `copilot skill list --json` and `copilot plugin list --json`)',
        );
      } catch (error) {
        if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
          warnings.push(
            `warning copilot: cannot inspect possible skill provider at ${candidate} (${error?.code ?? error?.message}) ` +
              '(verify effective loading with `copilot skill list --json` and `copilot plugin list --json`)',
          );
        }
      }
    }
  }

  const installedPluginsDir = p.join(configDir, 'installed-plugins');
  try {
    const marketplaces = fsOps.readdirSync(installedPluginsDir, { withFileTypes: true });
    const names = marketplaces
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const marketplace of names) {
      const pluginPath = p.join(installedPluginsDir, marketplace, 'peer');
      try {
        fsOps.lstatSync(pluginPath);
        warnings.push(
          `warning copilot: local Peer plugin installation detected at ${pluginPath} ` +
            '(verify effective provider with `copilot plugin list --json` and `copilot skill list --json`)',
        );
      } catch (error) {
        if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
          warnings.push(
            `warning copilot: cannot inspect local Peer plugin path ${pluginPath} (${error?.code ?? error?.message}) ` +
              '(verify effective provider with `copilot plugin list --json` and `copilot skill list --json`)',
          );
        }
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
      warnings.push(
        `warning copilot: cannot inspect installed plugins at ${installedPluginsDir} (${error?.code ?? error?.message}) ` +
          '(verify effective provider with `copilot plugin list --json` and `copilot skill list --json`)',
      );
    }
  }

  return warnings;
}

/** Collect non-failing local provider overlap warnings for selected engines. */
export function providerWarnings({ engines, host, sets, descriptors = INSTALL_ENGINES, fsOps = fs, canonicalPath }) {
  const byId = descriptorMap(descriptors);
  const skills = selectedSkills(sets);
  const warnings = [];
  for (const id of engines) {
    const descriptor = byId.get(id);
    if (typeof descriptor?.providerWarnings !== 'function') continue;
    warnings.push(...descriptor.providerWarnings(host, { skills, fsOps, canonicalPath }));
  }
  return warnings;
}

/**
 * Supported linked-installer engine descriptors in canonical reporting order.
 * Tests and callers may substitute descriptors; each one provides:
 *
 * - `id` (string): engine identifier used by `--engine` and in reports.
 * - `cli` (string): command name probed on `PATH` during detection.
 * - `hasSupportHooks` (boolean) with `hookScope(host, { strict })`: when true,
 *   `hookScope` returns `{ engine, file, receiptFile }` for the user hook
 *   settings and ownership receipt, or null when this host's platform has no
 *   managed hooks; `strict` refuses environment values that are unusable for
 *   hook installation. When false, `hookScope` may be null.
 * - `sharedSkillScope` (`boolean | ((host) => boolean)`): whether the skill
 *   directory is shared with other engines on this host.
 * - `skillDir(host)` and `configDirs(host)`: synchronously return the skill
 *   directory and the configuration directories used for detection. They throw
 *   `EngineEnvironmentError` for an unusable environment value, which the CLI
 *   reports as a failed operation (exit 1).
 * - `providerWarnings(host, { skills, fsOps, canonicalPath })` (optional):
 *   synchronous and read-only. `skills` names the selected skills; `fsOps`
 *   supplies only the skill and plugin lookups; optional `canonicalPath`
 *   gives a directory's physical identity, defaulting to the host canonical
 *   location when `host` describes this platform and falling back to the
 *   resolved path when it returns a nullish result or throws. Returns an array
 *   of warning strings, reporting lookup errors as warnings rather than
 *   throwing.
 * - `unsupportedHookNote`
 *   (`string | null | undefined | (({ action, successorLinked } = {}) => string | null | undefined)`):
 *   the notice for an engine without support hooks, or for a hook-bearing
 *   engine whose `hookScope` is null on the given host. Any nullish value, static,
 *   omitted or returned by the function, falls back to the default
 *   unsupported-hook notice rather than suppressing it. The context fields
 *   `action` and `successorLinked` may be absent, because
 *   `unsupportedHookNotes` passes `{}` when its caller supplies no context.
 */
export const INSTALL_ENGINES = Object.freeze([
  Object.freeze({
    id: 'codex',
    cli: 'codex',
    hasSupportHooks: true,
    sharedSkillScope: true,
    skillDir: agentsSkillDir,
    configDirs: (host) => [codexConfigDir(host)],
    hookScope: (host, options) => {
      const dir = codexConfigDir(host, options);
      const p = pathFor(host.platform);
      return {
        engine: 'codex',
        file: p.join(dir, 'hooks.json'),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    unsupportedHookNote: null,
  }),
  Object.freeze({
    id: 'claude',
    cli: 'claude',
    hasSupportHooks: true,
    sharedSkillScope: false,
    skillDir: (host) => pathFor(host.platform).join(claudeConfigDir(host), 'skills'),
    configDirs: (host) => [claudeConfigDir(host)],
    hookScope: (host) => {
      const dir = claudeConfigDir(host);
      const p = pathFor(host.platform);
      return {
        engine: 'claude',
        file: p.join(dir, 'settings.json'),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    unsupportedHookNote: null,
  }),
  Object.freeze({
    id: 'antigravity',
    cli: 'agy',
    hasSupportHooks: true,
    sharedSkillScope: true,
    skillDir: agentsSkillDir,
    configDirs: ({ platform, home }) => {
      const p = pathFor(platform);
      requireHome(home, p);
      return [antigravityConfigDir({ platform, home }), p.join(home, '.gemini', 'antigravity-cli')];
    },
    hookScope: (host) => {
      const dir = antigravityConfigDir(host);
      const p = pathFor(host.platform);
      return {
        engine: 'antigravity',
        file: p.join(dir, 'hooks.json'),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    unsupportedHookNote: null,
  }),
  Object.freeze({
    id: 'copilot',
    cli: 'copilot',
    hasSupportHooks: true,
    sharedSkillScope: (host) => host.env.COPILOT_HOME === undefined,
    skillDir: copilotSkillDir,
    configDirs: (host) => [copilotConfigDir(host)],
    // Copilot loads every JSON file in hooks/, one per owner, so Peer owns a
    // dedicated file there and keeps its receipt in the home, outside hooks/.
    hookScope: (host) => {
      const dir = copilotConfigDir(host);
      const p = pathFor(host.platform);
      return {
        engine: 'copilot',
        file: p.join(dir, 'hooks', COPILOT_HOOK_FILE_NAME),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    providerWarnings: copilotProviderWarnings,
    unsupportedHookNote: null,
  }),
]);

export const INSTALL_ENGINE_IDS = Object.freeze(INSTALL_ENGINES.map((engine) => engine.id));
export const DEFAULT_HOOK_ENGINE_IDS = Object.freeze(
  INSTALL_ENGINES.filter((engine) => engine.hasSupportHooks).map((engine) => engine.id),
);

function descriptorMap(descriptors) {
  return new Map(descriptors.map((engine) => [engine.id, engine]));
}

/** Resolve user hook settings and ownership receipt paths from engine descriptors. */
export function supportHookScopes(host, engines = DEFAULT_HOOK_ENGINE_IDS, descriptors = INSTALL_ENGINES) {
  requireHome(host.home, pathFor(host.platform));
  const selected = new Set(engines);
  const scopes = [];
  for (const descriptor of descriptors) {
    if (!selected.has(descriptor.id) || !descriptor.hasSupportHooks || typeof descriptor.hookScope !== 'function') {
      continue;
    }
    const scope = descriptor.hookScope(host, { strict: true });
    if (scope) scopes.push(scope);
  }
  return scopes;
}

/**
 * Notices for selected engines whose descriptors do not manage successor
 * support hooks, and, when `host` is given, for hook-bearing engines whose
 * `hookScope` is null on that host.
 */
export function unsupportedHookNotes(engines, descriptors = INSTALL_ENGINES, contextFor = null, host = null) {
  const selected = new Set(engines);
  const notes = [];
  for (const descriptor of descriptors) {
    if (!selected.has(descriptor.id)) continue;
    // A hook-bearing engine is unsupported only on a host where it has no
    // hook scope; an unusable environment is reported by hook resolution.
    if (descriptor.hasSupportHooks && !(host && unmanagedOn(descriptor, host))) continue;
    const note =
      typeof descriptor.unsupportedHookNote === 'function'
        ? descriptor.unsupportedHookNote(typeof contextFor === 'function' ? contextFor(descriptor) : (contextFor ?? {}))
        : descriptor.unsupportedHookNote;
    notes.push(note ?? `hooks note ${descriptor.id}: successor support hooks are not managed for ${descriptor.id} yet`);
  }
  return notes;
}

function unmanagedOn(descriptor, host) {
  if (typeof descriptor.hookScope !== 'function') return false;
  try {
    return descriptor.hookScope(host) === null;
  } catch {
    return false;
  }
}

/** True when `command` resolves to an executable file on `host.env.PATH`. */
export function commandOnPath(command, host, fsOps = fs) {
  const p = pathFor(host.platform);
  const rawPath = host.platform === 'win32' ? (host.env.PATH ?? host.env.Path ?? '') : (host.env.PATH ?? '');
  if (!rawPath) return false;
  const directories = rawPath.split(p.delimiter).filter(Boolean);
  const extensions =
    host.platform === 'win32'
      ? (host.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .map((ext) => ext.trim())
          .filter(Boolean)
      : [''];
  for (const dir of directories) {
    for (const ext of extensions) {
      const candidate = p.join(dir, `${command}${ext}`);
      try {
        const stat = fsOps.statSync(candidate);
        if (!stat.isFile()) continue;
        if (host.platform === 'win32') return true;
        fsOps.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

function isDirectory(target, fsOps = fs) {
  try {
    return fsOps.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(target, fsOps = fs) {
  try {
    return fsOps.statSync(target).isFile();
  } catch {
    return false;
  }
}

function hasOwnedSkillLinks(dir, sourceRoot, platform, hasOwnedLink = isOwnedLink) {
  if (!sourceRoot) return false;
  const p = pathFor(platform);
  for (const skill of PACKAGE_SKILLS) {
    if (hasOwnedLink(p.join(dir, skill), p.join(sourceRoot, 'skills', skill), platform)) return true;
  }
  return false;
}

/**
 * Physical identity of a skill directory, used by provider warnings, scope
 * deduplication and orphan detection: its canonical location, links resolved,
 * when `host` describes this process's platform. Simulated hosts and lookup
 * failures keep the resolved spelling, so a failure can only leave an alias
 * uncounted, never merge distinct places.
 */
function physicalDirectory(dir, host, canonicalPath) {
  const resolved = pathFor(host.platform).resolve(dir);
  if (typeof canonicalPath === 'function') {
    try {
      return canonicalPath(resolved) ?? resolved;
    } catch {
      return resolved;
    }
  }
  if (host.platform !== process.platform) return resolved;
  try {
    return canonicalLocation(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Merge already-resolved skill scopes that share one physical directory,
 * preserving canonical descriptor engine order.
 */
export function mergeSkillScopes(scopes, host, { canonicalPath, descriptors = INSTALL_ENGINES } = {}) {
  const rank = new Map(descriptors.map((descriptor, index) => [descriptor.id, index]));
  const orderOf = (id) => rank.get(id) ?? Number.MAX_SAFE_INTEGER;
  const byDir = new Map();
  for (const scope of scopes) {
    const key = physicalDirectory(scope.dir, host, canonicalPath);
    const existing = byDir.get(key);
    const ids = scope.engines?.length ? scope.engines : scope.engine ? [scope.engine] : [];
    if (existing) {
      for (const id of ids) {
        if (!existing.engines.includes(id)) existing.engines.push(id);
      }
      existing.engines.sort((a, b) => orderOf(a) - orderOf(b));
      existing.engine = existing.engines[0] ?? existing.engine;
    } else {
      const sorted = [...new Set(ids)].sort((a, b) => orderOf(a) - orderOf(b));
      byDir.set(key, {
        ...scope,
        engine: sorted[0] ?? scope.engine ?? null,
        engines: sorted,
      });
    }
  }
  return [...byDir.values()];
}

/**
 * Deduplicate personal skill directories by physical location, including
 * link aliases shared between engines, while preserving canonical engine order.
 */
export function deduplicateSkillScopes(engineIds, host, descriptors = INSTALL_ENGINES) {
  const byId = descriptorMap(descriptors);
  const records = [];
  for (const id of engineIds) {
    const descriptor = byId.get(id);
    if (!descriptor) continue;
    records.push({ engine: id, engines: [id], dir: descriptor.skillDir(host) });
  }
  return mergeSkillScopes(records, host, { descriptors });
}

/**
 * Detect installed engines on `host` from CLI availability, config directories,
 * existing hook ownership receipts and existing checkout-owned skill links.
 * Orphaned shared `~/.agents/skills` links are included only when requested
 * (`includeOrphanShared`, used by `check` and `unlink` — never `link`).
 */
export function detectEngines({
  host,
  sourceRoot = null,
  hasCommand = commandOnPath,
  fsOps = fs,
  hasOwnedLink = isOwnedLink,
  includeOrphanShared = false,
  descriptors = INSTALL_ENGINES,
}) {
  const byId = descriptorMap(descriptors);
  const detected = [];
  const skipped = [];
  for (const engine of descriptors) {
    const reasons = [];
    if (hasCommand(engine.cli, host, fsOps)) reasons.push(`cli '${engine.cli}' on PATH`);
    if (engine.configDirs(host).some((dir) => isDirectory(dir, fsOps))) reasons.push('config directory');
    if (engine.hasSupportHooks && typeof engine.hookScope === 'function') {
      const hook = engine.hookScope(host, { strict: false });
      if (hook?.receiptFile && isRegularFile(hook.receiptFile, fsOps)) {
        reasons.push('existing ownership receipt');
      }
    }
    if (
      !isSharedSkillScope(engine, host) &&
      hasOwnedSkillLinks(engine.skillDir(host), sourceRoot, host.platform, hasOwnedLink)
    ) {
      reasons.push('existing skill links');
    }
    if (reasons.length > 0) detected.push({ id: engine.id, reasons });
    else skipped.push({ id: engine.id, reason: 'not detected' });
  }

  const engineIds = detected.map((entry) => entry.id);
  const skillScopes = deduplicateSkillScopes(engineIds, host, descriptors);

  // Preserve check/unlink continuity when checkout-owned links remain in the
  // shared ~/.agents/skills scope after Codex/Antigravity/Copilot CLIs are
  // removed, without inventing Codex hook management or supplying a scope to
  // `link`.
  const sharedPresent = engineIds.some((id) => isSharedSkillScope(byId.get(id), host));
  let orphanedSharedLinks = false;
  if (includeOrphanShared && !sharedPresent) {
    const sharedDir = agentsSkillDir(host);
    const sharedKey = physicalDirectory(sharedDir, host);
    const alreadySelected = skillScopes.some((scope) => physicalDirectory(scope.dir, host) === sharedKey);
    if (!alreadySelected && hasOwnedSkillLinks(sharedDir, sourceRoot, host.platform, hasOwnedLink)) {
      orphanedSharedLinks = true;
      skillScopes.unshift({ engine: 'shared', engines: [], dir: sharedDir, reasons: ['existing skill links'] });
    }
  }

  const hookEngines = engineIds.filter((id) => byId.get(id)?.hasSupportHooks);
  return {
    mode: 'auto',
    engines: detected,
    skipped,
    skillScopes,
    hookEngines,
    orphanedSharedLinks,
  };
}

/**
 * Resolve explicit `--engine` selections or auto-detect engines when omitted.
 * Duplicate explicit engine names deduplicate into canonical order.
 */
export function resolveEngines({
  requested = [],
  host,
  sourceRoot = null,
  hasCommand = commandOnPath,
  fsOps = fs,
  hasOwnedLink = isOwnedLink,
  includeOrphanShared = false,
  descriptors = INSTALL_ENGINES,
}) {
  if (requested.length === 0) {
    return detectEngines({ host, sourceRoot, hasCommand, fsOps, hasOwnedLink, includeOrphanShared, descriptors });
  }
  const byId = descriptorMap(descriptors);
  const ids = descriptors.map((engine) => engine.id);
  const chosen = new Set();
  for (const raw of requested) {
    if (raw === 'all') {
      for (const id of ids) chosen.add(id);
      continue;
    }
    if (!byId.has(raw)) {
      throw new Error(`unknown engine '${raw}'; supported: ${[...ids, 'all'].join(', ')}`);
    }
    chosen.add(raw);
  }
  const ordered = ids.filter((id) => chosen.has(id));
  const engines = ordered.map((id) => ({ id, reasons: ['explicit --engine'] }));
  const skipped = ids.filter((id) => !chosen.has(id)).map((id) => ({ id, reason: 'not selected' }));
  const skillScopes = deduplicateSkillScopes(ordered, host, descriptors);
  const hookEngines = ordered.filter((id) => byId.get(id)?.hasSupportHooks);
  return {
    mode: 'explicit',
    engines,
    skipped,
    skillScopes,
    hookEngines,
    orphanedSharedLinks: false,
  };
}

function lookupDirectoryIdentity(resolvedDir, cache, canonicalPath) {
  if (cache.has(resolvedDir)) return cache.get(resolvedDir);
  let entry;
  try {
    const real = canonicalPath(resolvedDir);
    // Confirmed absent (ENOENT/ENOTDIR -> null) keeps its resolved spelling.
    entry = { ok: true, id: real ?? resolvedDir };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      entry = { ok: true, id: resolvedDir };
    } else {
      entry = { ok: false, path: resolvedDir, code: error?.code ?? error?.message ?? 'UNKNOWN' };
    }
  }
  cache.set(resolvedDir, entry);
  return entry;
}

function compareDirectories(targetDir, peerDir, cache, canonicalPath) {
  if (targetDir === peerDir) return { status: 'match' };
  const targetId = lookupDirectoryIdentity(targetDir, cache, canonicalPath);
  if (!targetId.ok) return { status: 'indeterminate', path: targetId.path, code: targetId.code };
  const peerId = lookupDirectoryIdentity(peerDir, cache, canonicalPath);
  if (!peerId.ok) return { status: 'indeterminate', path: peerId.path, code: peerId.code };
  return targetId.id === peerId.id ? { status: 'match' } : { status: 'distinct' };
}

/**
 * Read-only preflight conflict decision for `unlink`: checks owned removals
 * first and returns immediately when nothing owned would be removed. Otherwise
 * matches equal resolved strings directly and compares unequal spellings via
 * native `canonical()` directory identity against every detected unselected
 * supported engine. Confirmed absent directories (`ENOENT`/`ENOTDIR`) keep
 * their resolved spelling; any other lookup failure yields an indeterminate
 * conflict entry `{ dir, peerIds, indeterminate: { path, code } }`.
 */
export function sharedUnlinkConflicts({
  selectedIds,
  scopes,
  sets,
  host,
  sourceRoot,
  hasCommand = commandOnPath,
  fsOps = fs,
  hasOwnedLink = isOwnedLink,
  canonicalPath = canonical,
  descriptors = INSTALL_ENGINES,
}) {
  const wouldRemove = ownedLinksForUnlink({
    sourceRoot,
    scopes,
    sets,
    platform: host.platform,
    hasOwnedLink,
  });
  if (wouldRemove.length === 0) return [];

  const p = pathFor(host.platform);
  const removalDirs = [...new Set(wouldRemove.map((entry) => p.resolve(entry.dir)))];
  const byId = descriptorMap(descriptors);
  const selectedSet = new Set(selectedIds);
  const detected = detectEngines({
    host,
    sourceRoot,
    hasCommand,
    fsOps,
    hasOwnedLink,
    includeOrphanShared: false,
    descriptors,
  }).engines.map((entry) => entry.id);

  const candidatePeers = detected
    .filter((id) => !selectedSet.has(id))
    .map((id) => byId.get(id))
    .filter(Boolean);
  if (candidatePeers.length === 0) return [];

  const canonicalCache = new Map();
  const knownByDir = new Map();
  const indeterminateByKey = new Map();

  for (const removalDir of removalDirs) {
    for (const peer of candidatePeers) {
      const peerDir = p.resolve(peer.skillDir(host));
      const relation = compareDirectories(removalDir, peerDir, canonicalCache, canonicalPath);
      if (relation.status === 'match') {
        const list = knownByDir.get(removalDir) ?? [];
        list.push(peer.id);
        knownByDir.set(removalDir, list);
      } else if (relation.status === 'indeterminate') {
        const key = `${removalDir}\0${relation.path}\0${relation.code}`;
        const existing = indeterminateByKey.get(key);
        if (existing) {
          existing.peerIds.push(peer.id);
        } else {
          indeterminateByKey.set(key, {
            dir: removalDir,
            peerIds: [peer.id],
            indeterminate: { path: relation.path, code: relation.code },
          });
        }
      }
    }
  }

  return [...[...knownByDir.entries()].map(([dir, peerIds]) => ({ dir, peerIds })), ...indeterminateByKey.values()];
}
