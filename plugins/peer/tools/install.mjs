#!/usr/bin/env node
// Link, check or unlink the package's skills for detected or explicitly
// selected engines: Codex and Antigravity share ~/.agents/skills; Claude uses
// ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills when that is an absolute path;
// a relative value is ignored in favor of the default). Copilot shares
// ~/.agents/skills while COPILOT_HOME is unset and uses $COPILOT_HOME/skills for
// an absolute COPILOT_HOME; any other COPILOT_HOME is refused before changes.
//
//   node tools/install.mjs link [<set>] [--engine <codex|claude|antigravity|copilot|all>]...
//   node tools/install.mjs check [<set>] [--engine <codex|claude|antigravity|copilot|all>]...
//   node tools/install.mjs unlink [<set>] [--engine <codex|claude|antigravity|copilot|all>]...
//
// Without --engine, engines are auto-detected from CLIs on PATH, config
// directories, and existing ownership receipts or checkout-owned skill links.
// link/check workflow includes its writing dependency and user-level successor
// hooks for selected hook-bearing engines. unlink removes only the named set
// and its owned support hooks; without a set every skill is installed, checked
// or removed. Hook trust stays human-owned.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkLinks, checkReferences, link, scopeDirectoryBlocker, SKILL_SETS, unlink } from './lib/install.mjs';
import { terminal as defaultOut, sourceRoot as defaultSourceRoot } from './lib/cli.mjs';
import {
  EngineEnvironmentError,
  INSTALL_ENGINES,
  mergeSkillScopes,
  providerWarnings,
  resolveEngines,
  sharedUnlinkConflicts,
  supportHookScopes,
} from './lib/install-engines.mjs';
import { hostContext } from './lib/paths.mjs';
import { supportHooks } from './lib/install-support.mjs';

function reportScopeRefusal(out, scope, cause, rerunCommand) {
  const engines = scope.engines.length ? scope.engines.join(', ') : 'shared';
  out.error(
    `error   cannot create ${engines} skill directory ${scope.dir}: ${cause}; no skill links or hook settings changed`,
  );
  out.error(
    `help    replace or move that path, fix its permissions, or choose another home for that engine, then rerun ${rerunCommand}`,
  );
}

function formatUsage(descriptors) {
  const validEngines = [...descriptors.map((engine) => engine.id), 'all'].join('|');
  return {
    validEngines,
    usageLine: `node tools/install.mjs link|check|unlink [${Object.keys(SKILL_SETS).join('|')}] [--engine <${validEngines}>]...`,
  };
}

/** Run the installer CLI pipeline with injectable host/descriptor seams; returns exit status. */
export function runInstall(
  argv,
  {
    host = hostContext(),
    sourceRoot = defaultSourceRoot,
    descriptors = INSTALL_ENGINES,
    out = defaultOut,
    hasCommand,
    fsOps,
    hasOwnedLink,
    canonicalPath,
    executable = process.execPath,
    replaceFrom,
  } = {},
) {
  const { validEngines, usageLine } = formatUsage(descriptors);
  const usageError = () => {
    out.error(`usage: ${usageLine}`);
    return 2;
  };

  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') return usageError();

  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: rest,
      options: {
        engine: { type: 'string', multiple: true },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    out.error(`error   ${error.message}`);
    return usageError();
  }

  if (values.help || positionals.length > 1) return usageError();
  const set = positionals[0];
  if (set !== undefined && !Object.hasOwn(SKILL_SETS, set)) return usageError();
  if (!['link', 'check', 'unlink'].includes(command)) return usageError();

  const includeOrphanShared = command === 'check' || command === 'unlink';
  let selection;
  try {
    selection = resolveEngines({
      requested: values.engine ?? [],
      host,
      sourceRoot,
      hasCommand,
      fsOps,
      hasOwnedLink,
      includeOrphanShared,
      descriptors,
    });
  } catch (error) {
    out.error(`error   ${error.message}`);
    return error instanceof EngineEnvironmentError ? 1 : usageError();
  }

  const selectedIds = selection.engines.map((entry) => entry.id);
  if (selection.engines.length === 0 && selection.skillScopes.length === 0) {
    out.error('error   no supported engines detected on this host');
    for (const skipped of selection.skipped) out.error(`skipped ${skipped.id}: ${skipped.reason}`);
    out.error(`help    specify one or more engines explicitly with --engine <${validEngines}>`);
    return 1;
  }

  const needsHooks = set === undefined || set === 'workflow';
  let hookScopes = [];
  if (needsHooks) {
    try {
      hookScopes = supportHookScopes(host, selectedIds, descriptors);
    } catch (error) {
      out.error(`error   ${error.message}`);
      return 1;
    }
  }

  const codexSelected = selectedIds.includes('codex');
  let instructionPath = null;
  let instructions = null;
  if (command === 'link' && codexSelected) {
    instructionPath = path.join(sourceRoot, 'docs', 'guidance', 'codex-session-instructions.txt');
    instructions = fs.readFileSync(instructionPath, 'utf8').trim();
    if (instructions === '') throw new Error(`empty Codex session instruction: ${instructionPath}`);
  }

  let effectiveScopes = selection.skillScopes;
  if (command === 'link') {
    const rerunParts = ['node tools/install.mjs link'];
    if (set !== undefined) rerunParts.push(set);
    if (selection.mode === 'explicit') {
      if ((values.engine ?? []).includes('all')) {
        rerunParts.push('--engine all');
      } else {
        for (const id of selectedIds) rerunParts.push(`--engine ${id}`);
      }
    }
    const rerunCommand = rerunParts.join(' ');
    // Refuse before creating any scope directory when a selected destination
    // or its ancestor is not a directory, is a broken symbolic link or cannot
    // be inspected. A later creation failure also names the first directory
    // that each earlier scope's creation added; a scope that already existed
    // adds none.
    for (const scope of effectiveScopes) {
      const blocker = scopeDirectoryBlocker(scope.dir);
      if (blocker === null) continue;
      const cause = blocker.code
        ? `cannot inspect ${blocker.path} (${blocker.code})`
        : blocker.brokenLink
          ? `${blocker.path} is a broken symbolic link (${blocker.brokenLink})`
          : `${blocker.path} is not a directory`;
      reportScopeRefusal(out, scope, cause, rerunCommand);
      return 1;
    }
    // Create selected scope directories after all non-mutating refusals so
    // fresh case-alias spellings resolve to one physical directory before
    // reporting destinations or linking.
    const created = [];
    for (const scope of effectiveScopes) {
      try {
        const firstCreated = fs.mkdirSync(scope.dir, { recursive: true });
        if (firstCreated !== undefined) created.push(firstCreated);
      } catch (error) {
        const code = error?.code ?? error?.message ?? 'unknown error';
        const partial = created.length > 0 ? `; created ${created.join(', ')}` : '';
        reportScopeRefusal(out, scope, `${code}${partial}`, rerunCommand);
        return 1;
      }
    }
    effectiveScopes = mergeSkillScopes(effectiveScopes, host, { canonicalPath, descriptors });
  }

  if (selection.engines.length > 0) {
    const summary = selection.engines.map((entry) => `${entry.id} (${entry.reasons.join(', ')})`).join('; ');
    out.info(`engines ${selection.mode === 'auto' ? 'detected' : 'selected'}: ${summary}`);
  } else if (selection.orphanedSharedLinks) {
    out.info('engines detected: shared ~/.agents/skills (existing skill links)');
  }
  if (selection.skipped.length > 0) {
    out.info(`engines skipped: ${selection.skipped.map((entry) => `${entry.id} (${entry.reason})`).join('; ')}`);
  }
  // Effective skill destinations, one per physical directory, so an engine
  // home taken from the environment is visible before skill links or hook
  // settings change. On link, this follows scope directory creation.
  for (const scope of effectiveScopes) {
    out.info(`scopes  ${scope.engines.length ? scope.engines.join(', ') : 'shared'}: ${scope.dir}`);
  }

  const context = {
    sourceRoot,
    scopes: effectiveScopes,
    sets: set === undefined ? undefined : [set],
    platform: host.platform,
    host,
    engines: selectedIds,
    hookScopes,
    descriptors,
    executable,
    replaceFrom,
    out,
  };

  let ok;
  switch (command) {
    case 'link': {
      ok = link(context);
      ok = supportHooks({ ...context, action: 'link' }) && ok;
      if (ok && codexSelected) {
        out.info(`Codex environment from ${instructionPath}`);
        out.info(
          "Add this top-level setting to ~/.codex/config.toml or a trusted project's .codex/config.toml; preserve any existing developer_instructions. See docs/installation.md#codex-environment. Codex session instructions were not changed.",
        );
        out.info(`developer_instructions = ${JSON.stringify(instructions)}`);
      }
      // The same advisory overlap warnings as check, also after a partial
      // link: links already made can be shadowed. They never change the exit.
      for (const warning of providerWarnings({
        engines: selectedIds,
        host,
        sets: context.sets,
        descriptors,
        fsOps,
        canonicalPath,
      })) {
        out.info(warning);
      }
      break;
    }
    case 'unlink': {
      // Preflight shared-scope protection: refuse before modifying any links or
      // hook settings if this unlink would remove an owned skill link used by a
      // detected engine outside the selection (single-engine or mixed), or if an
      // unexpected lookup error leaves directory overlap indeterminate.
      let conflicts;
      try {
        conflicts = sharedUnlinkConflicts({
          selectedIds,
          scopes: context.scopes,
          sets: context.sets,
          host,
          sourceRoot,
          hasCommand,
          fsOps,
          hasOwnedLink,
          canonicalPath,
          descriptors,
        });
      } catch (error) {
        if (!(error instanceof EngineEnvironmentError)) throw error;
        out.error(
          `error   refusing unlink: cannot determine which detected engines share the skill directories (${error.message}); no skill links or hook settings were changed`,
        );
        return 1;
      }
      if (conflicts.length > 0) {
        for (const { dir, peerIds, indeterminate } of conflicts) {
          const label = peerIds.join(', ');
          if (indeterminate) {
            out.error(
              `error   refusing unlink: cannot verify whether ${dir} overlaps detected engine(s) ${label} ` +
                `(failed to resolve ${indeterminate.path}: ${indeterminate.code}); ` +
                'no skill links or hook settings were changed',
            );
            out.error(
              `help    resolve the filesystem error at ${indeterminate.path}, or include ${label} with --engine (or omit --engine / use --engine all) to unlink shared skills intentionally`,
            );
            continue;
          }
          out.error(
            `error   refusing unlink: ${dir} is shared with detected engine(s) ${label} outside the selection; ` +
              'no skill links or hook settings were changed',
          );
          out.error(
            `help    include ${label} with --engine (or omit --engine / use --engine all) to unlink shared skills intentionally`,
          );
        }
        return 1;
      }
      ok = supportHooks({ ...context, action: 'unlink' });
      if (ok) {
        ok = unlink(context);
      }
      break;
    }
    case 'check': {
      const references = checkReferences(context);
      const links = checkLinks(context);
      ok = supportHooks({ ...context, action: 'check' }) && links && references;
      for (const warning of providerWarnings({
        engines: selectedIds,
        host,
        sets: context.sets,
        descriptors,
        fsOps,
        canonicalPath,
      })) {
        out.info(warning);
      }
      break;
    }
  }
  return ok ? 0 : 1;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  fs.realpathSync.native(path.resolve(process.argv[1])) === fs.realpathSync.native(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  process.exitCode = runInstall(process.argv.slice(2));
}
