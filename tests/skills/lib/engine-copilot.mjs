// GitHub Copilot CLI (`copilot`) engine adapter for behavioral skill suites.
// Launches `copilot` in headless prompt mode with pinned model, optional
// reasoning effort, isolated attempt-owned COPILOT_HOME and explicit
// permission rules, and normalizes its `--output-format json` JSONL trace
// for deterministic inspection.

import fs from 'node:fs';
import path from 'node:path';
import { repeatedMember } from '../../../tools/lib/json-members.mjs';
import { canonical, isWithin } from '../../../tools/lib/paths.mjs';
import { asciiLower, createSourceLister } from './materialize.mjs';
import { decodeJsonLines, memberPath } from './trace-lines.mjs';

/** GitHub token variables Copilot reads; each present one is named in `--secret-env-vars`. */
export const COPILOT_TOKEN_VARIABLES = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];

/** Allow-listed inherited environment variables for Copilot trial subprocesses. */
export const COPILOT_ENV_ALLOWLIST = {
  mode: 'allowlist',
  allow: ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', ...COPILOT_TOKEN_VARIABLES],
  allowPrefixes: ['LC_'],
};

const BUILTIN_CLI_SKILLS = new Set(['customize-cloud-agent', 'github-pr-media', 'pr-stack']);

/** The attempt-owned Copilot home under `attemptDir`. */
export function copilotHomeFor(attemptDir) {
  return path.join(attemptDir, 'copilot-home');
}

// The retained permission profile in Copilot's rule syntax: reads and writes
// inside the granted directories, the same shell commands the other adapters
// allow, and no nested engine CLIs or commands that print the environment.
// Deny rules override allow rules.
const ALLOW_TOOLS = [
  'read',
  'write',
  'shell(cat:*)',
  'shell(ls:*)',
  'shell(pwd:*)',
  'shell(readlink:*)',
  'shell(realpath:*)',
  'shell(sed:*)',
  'shell(mkdir:*)',
  'shell(node:*)',
  'shell(git status:*)',
  'shell(git show:*)',
  'shell(git diff:*)',
  'shell(git rev-parse:*)',
  'shell(git ls-tree:*)',
];
const DENY_TOOLS = [
  'shell(codex:*)',
  'shell(claude:*)',
  'shell(agy:*)',
  'shell(copilot:*)',
  'shell(env)',
  'shell(env:*)',
  'shell(printenv)',
  'shell(printenv:*)',
];

// `--add-dir` also loads a directory's `.github/skills/` and `.github/agents/`
// as trusted configuration. Any granted directory carrying either is narrowed
// recursively to its other child directories, so trusted configuration never loads.
// Both lookups match ASCII case-insensitively on every host (see
// `createSourceLister`), so a `.GitHub` or `.GIT` variant is never granted.
const TRUSTED_CONFIG = ['.github/skills', '.github/agents'];
const NEVER_GRANTED = new Set(['.git', '.github']);

/** The directories granted with `--add-dir` for `sourceRoot`, and how they were chosen. */
export function sourceGrants(sourceRoot, sourceLister = null) {
  const lister = sourceLister ?? createSourceLister({ kind: 'directory', dir: sourceRoot });
  const hasTrusted = (relative) => TRUSTED_CONFIG.some((sub) => lister.exists(relative ? `${relative}/${sub}` : sub));
  if (!hasTrusted('')) return { dirs: [sourceRoot], mode: 'source-root', trustedConfigPresent: false };
  const dirs = [];
  const visit = (relative) => {
    for (const name of lister.listDirs(relative)) {
      if (NEVER_GRANTED.has(asciiLower(name))) continue;
      const child = relative ? `${relative}/${name}` : name;
      if (hasTrusted(child)) visit(child);
      else dirs.push(path.join(sourceRoot, ...child.split('/')));
    }
  };
  visit('');
  return { dirs: dirs.sort(), mode: 'narrowed', trustedConfigPresent: true };
}

export const copilot = {
  name: 'copilot',
  exampleModel: 'claude-sonnet-5.5',
  effortlessModels: [],
  effortOptional: true,
  promptOnStdin: false,
  writesFinalReplyFile: false,
  acceptsTraceBytes: true,
  efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  effortsSource: '`copilot --help`, option --reasoning-effort',
  verbosities: [],
  verbositiesSource: 'GitHub Copilot CLI (`copilot --help`) documents no verbosity override',
  acceptsCustomVerbosity: false,
  verbosityMechanism: 'unsupported',
  verbosityArgv(value) {
    throw new Error(`verbosity '${value}' is not supported for copilot`);
  },
  /**
   * `copilot -p` with the verified isolation recipe: JSONL trace on stdout, no
   * auto-update, user questions, custom instructions, built-in MCP servers,
   * temporary-directory access or session sync, the retained permission
   * profile, and file access to the source tree (narrowed when it carries
   * trusted configuration). The child environment redirects `COPILOT_HOME`
   * into the attempt; its `settings.json` disables hooks. Present token
   * variables are named, never valued, in `--secret-env-vars`.
   */
  command({ model, effort, workspace, sourceRoot, attemptDir, prompt, baseEnv = process.env, sourceLister = null }) {
    const copilotHome = copilotHomeFor(attemptDir);
    const protectedVars = COPILOT_TOKEN_VARIABLES.filter((name) => Boolean(baseEnv?.[name])).sort();
    const grants = sourceGrants(sourceRoot, sourceLister);
    return {
      argv: [
        'copilot',
        '-p',
        Buffer.isBuffer(prompt) ? prompt.toString('utf8') : String(prompt ?? ''),
        '--output-format',
        'json',
        '--model',
        model,
        ...(effort === null || effort === undefined ? [] : ['--reasoning-effort', effort]),
        ...(protectedVars.length ? ['--secret-env-vars', protectedVars.join(',')] : []),
        '--no-auto-update',
        '--no-ask-user',
        '--no-custom-instructions',
        '--disable-builtin-mcps',
        '--disallow-temp-dir',
        '--sync-session=off',
        ...grants.dirs.flatMap((dir) => ['--add-dir', dir]),
        ...ALLOW_TOOLS.map((rule) => `--allow-tool=${rule}`),
        ...DENY_TOOLS.map((rule) => `--deny-tool=${rule}`),
      ],
      cwd: workspace,
      env: {
        COPILOT_HOME: copilotHome,
        COPILOT_PLUGIN_DIR_ONLY: 'true',
        COPILOT_AUTO_UPDATE: 'false',
        COPILOT_DISABLE_LOGIN_SHELL_ENV: '1',
      },
      envPolicy: COPILOT_ENV_ALLOWLIST,
      sourcePlan: { addDirGrants: grants.dirs },
      isolation: {
        homeRedirected: true,
        copilotHome,
        pluginDirOnly: true,
        loginShellEnvDisabled: true,
        hooksDisabled: true,
        hookDisableMechanism: 'settings.json disableAllHooks',
        fallbackApplied: false,
        fallbackReason: null,
        protectedCredentialVars: protectedVars,
        sourceTrustedConfigPresent: grants.trustedConfigPresent,
        addDirMode: grants.mode,
        addDirGrants: grants.dirs,
      },
    };
  },
  prepareAttempt({ attemptDir }) {
    const copilotHome = copilotHomeFor(attemptDir);
    fs.mkdirSync(copilotHome, { recursive: true });
    fs.writeFileSync(
      path.join(copilotHome, 'settings.json'),
      `${JSON.stringify({ disableAllHooks: true }, null, 2)}\n`,
    );
  },
  /**
   * Observe post-run isolation inside the attempt boundary, failing closed:
   * require a complete `command.isolation` object (`homeRedirected: true`,
   * `pluginDirOnly: true`, `fallbackApplied: false`) and a `command.argv`
   * array whose `--add-dir` grants are non-empty strings (matching any
   * supplied `isolation.addDirGrants`), derive `copilot-home` from
   * `attemptDir` (never from `command.json`) and trust it only while it
   * resolves inside the attempt directory, verify `copilot-home/settings.json`
   * resolves inside it, repeats no member name and still disables hooks,
   * verify every granted `--add-dir` path is, following links, an existing
   * directory that can be listed (an empty grant list stays valid) and then
   * that it carries no `.github/skills` or
   * `.github/agents`, present or possible (see `createSourceLister`), verify `copilot-home/session-state/` holds readable,
   * confined, well-formed session logs (see `observeSessionState`), and verify
   * every `skill.invoked` event in them resolves within the attempt boundary
   * or is an allow-listed built-in CLI skill with source `builtin` and an
   * absent or `null` path; a non-string or empty `name`, `source` or `path` is
   * malformed, is named in the reasons and earns no exemption. Returns derived
   * `certificationEligible` with explicit `ineligibleReasons`.
   */
  observeIsolation({ attemptDir, command, workspace, sourceRoot, events = [] }) {
    const configured = isObject(command?.isolation) ? command.isolation : null;
    // The attempt's own copilot-home, never the serialized command.json path,
    // and trusted only while it resolves inside the attempt directory.
    const copilotHome = copilotHomeFor(attemptDir);
    const reasons = [];
    const safeReal = (target) => {
      if (!target) return null;
      try {
        return canonical(target);
      } catch {
        return null;
      }
    };
    const realAttemptDir = safeReal(attemptDir);
    const realHome = safeReal(copilotHome);
    const homeAnchored = realAttemptDir !== null && realHome !== null && isWithin(realAttemptDir, realHome);
    if (realHome === null) reasons.push('copilot-home is missing from the attempt directory');
    else if (!homeAnchored) reasons.push('copilot-home resolves outside the attempt directory');
    if (configured === null) {
      reasons.push('command.json isolation record is missing or not an object');
    } else {
      if (configured.homeRedirected !== true) reasons.push('COPILOT_HOME was not redirected into the attempt');
      if (configured.pluginDirOnly !== true) reasons.push('COPILOT_PLUGIN_DIR_ONLY was not enabled');
      if (configured.fallbackApplied === true)
        reasons.push(`isolation fallback applied${configured.fallbackReason ? `: ${configured.fallbackReason}` : ''}`);
      else if (configured.fallbackApplied !== false)
        reasons.push('command.json isolation.fallbackApplied is missing or not false');
    }
    const argvGrants = extractAddDirGrants(command?.argv);
    reasons.push(...argvGrants.reasons);
    if (configured !== null && configured.addDirGrants !== undefined) {
      const validSummary =
        Array.isArray(configured.addDirGrants) &&
        configured.addDirGrants.every((entry) => typeof entry === 'string' && entry !== '');
      if (!validSummary) {
        reasons.push('command.json isolation.addDirGrants must be an array of non-empty strings');
      } else if (
        argvGrants.ok &&
        (configured.addDirGrants.length !== argvGrants.grants.length ||
          configured.addDirGrants.some((entry, index) => entry !== argvGrants.grants[index]))
      ) {
        reasons.push('command.json isolation.addDirGrants disagrees with --add-dir grants in argv');
      }
    }
    const rootLister = sourceRoot ? createSourceLister({ kind: 'directory', dir: sourceRoot }) : null;
    for (const granted of argvGrants.grants) {
      // A grant must be a listable directory, following links as Copilot does;
      // anything else cannot be shown free of trusted configuration.
      let grantStat;
      try {
        grantStat = fs.statSync(granted);
      } catch (error) {
        reasons.push(
          `granted directory does not exist or cannot be inspected (${error.code ?? error.message}): ${granted}`,
        );
        continue;
      }
      if (!grantStat.isDirectory()) {
        reasons.push(`granted path is not a directory: ${granted}`);
        continue;
      }
      try {
        fs.readdirSync(granted);
      } catch (error) {
        reasons.push(`granted directory cannot be read (${error.code ?? error.message}): ${granted}`);
        continue;
      }
      const rel = sourceRoot ? path.relative(sourceRoot, granted).split(path.sep).join('/') : null;
      const underSource =
        rootLister !== null && rel !== null && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel);
      const hasConfig = underSource
        ? TRUSTED_CONFIG.some((sub) => rootLister.exists(rel ? `${rel}/${sub}` : sub))
        : TRUSTED_CONFIG.some((sub) => createSourceLister({ kind: 'directory', dir: granted }).exists(sub));
      if (hasConfig) {
        // `exists` is conservative: true also when an escaping relative link or
        // the lookup limit leaves configuration possible, so the reason says so.
        reasons.push(
          `granted directory carries or may carry trusted .github configuration (ASCII case-insensitive presence, escaping relative link, or lookup limit): ${granted}`,
        );
      }
    }

    const settingsPath = path.join(copilotHome, 'settings.json');
    let settingsPresent = false;
    let hooksDisabledObserved = false;
    // Settings are observed only inside an anchored copilot-home, and only when
    // settings.json itself resolves inside it.
    const realSettings = homeAnchored ? safeReal(settingsPath) : null;
    const settingsConfined = realSettings !== null && isWithin(realHome, realSettings);
    if (realSettings !== null) {
      settingsPresent = true;
      if (!settingsConfined) reasons.push('copilot-home/settings.json resolves outside copilot-home');
    }
    if (settingsConfined) {
      let repeated = null;
      try {
        const text = fs.readFileSync(realSettings, 'utf8');
        const parsed = JSON.parse(text);
        // A repeated member makes the effective value parser-dependent, so it is never trusted.
        repeated = repeatedMember(text);
        hooksDisabledObserved =
          repeated === null && parsed !== null && typeof parsed === 'object' && parsed.disableAllHooks === true;
      } catch {
        hooksDisabledObserved = false;
      }
      if (repeated)
        reasons.push(
          `copilot-home/settings.json has repeated member '${repeated.name}' at ${memberPath(repeated.path)}, so disableAllHooks cannot be trusted`,
        );
      else if (!hooksDisabledObserved) reasons.push('copilot-home/settings.json does not set disableAllHooks: true');
    } else if (homeAnchored && !settingsPresent) reasons.push('copilot-home/settings.json is missing');

    const trustedHome = homeAnchored ? copilotHome : null;
    const allowedRoots = [safeReal(workspace), safeReal(sourceRoot), homeAnchored ? realHome : null].filter(Boolean);
    const lexicalAllowedRoots = [workspace, sourceRoot, trustedHome].filter(Boolean).map((p) => path.resolve(p));
    // The canonical location decides whenever the path resolves; the lexical
    // check applies only to a path that no longer exists (such as one deleted
    // before reinspection), so a link can never carry a path out of bounds.
    const withinAttempt = (targetPath) => {
      const realTarget = safeReal(targetPath);
      if (realTarget !== null) return allowedRoots.some((root) => isWithin(root, realTarget));
      const resolvedTarget = path.resolve(targetPath);
      return lexicalAllowedRoots.some((root) => isWithin(root, resolvedTarget));
    };

    const session = homeAnchored
      ? observeSessionState(copilotHome, safeReal, events)
      : { reasons: [], invocations: [], sessionStateConfined: false, sessionEventsObserved: false };
    reasons.push(...session.reasons);
    const loadedSkills = [];
    for (const data of session.invocations) {
      // A name must be a non-empty string; a source or path, when present and
      // not null, must be one too. A malformed field is never read as absent,
      // so it can neither earn the built-in exemption nor pass as pathless.
      const absent = (value) => value === undefined || value === null;
      const wellFormed = (value) => typeof value === 'string' && value !== '';
      const malformed = [
        !wellFormed(data.name) && 'name',
        !absent(data.source) && !wellFormed(data.source) && 'source',
        !absent(data.path) && !wellFormed(data.path) && 'path',
      ].filter(Boolean);
      const name = wellFormed(data.name) ? data.name : null;
      const skillPath = wellFormed(data.path) ? data.path : null;
      const source = wellFormed(data.source) ? data.source : null;
      const isBuiltin =
        malformed.length === 0 && BUILTIN_CLI_SKILLS.has(name) && source === 'builtin' && absent(data.path);
      loadedSkills.push({ name, path: skillPath, source, builtinExempt: isBuiltin });
      if (isBuiltin) continue;
      for (const field of malformed)
        reasons.push(`loaded skill '${name ?? 'unknown'}' has a malformed skill.invoked ${field}`);
      if (malformed.includes('path')) continue;
      if (!skillPath || !withinAttempt(skillPath)) {
        reasons.push(
          `loaded skill '${name ?? 'unknown'}' originated outside attempt boundary${skillPath ? ` (${skillPath})` : ''}`,
        );
      }
    }
    const { sessionStateConfined, sessionEventsObserved } = session;

    return {
      certificationEligible: reasons.length === 0,
      ineligibleReasons: reasons,
      settingsPresent,
      hooksDisabledObserved,
      sessionStateConfined,
      sessionEventsObserved,
      loadedSkills,
    };
  },
  /**
   * Normalized events from `--output-format json` JSONL (observed with
   * Copilot CLI 1.0.117). `tool.execution_start` opens a tool call that the
   * `tool.execution_complete` with the same `toolCallId` answers: only
   * recognized Copilot tools map to shared roles (`view`, `edit`, `create`,
   * `glob`, `grep`, `rg` and `skill` map to `Read`, `Edit`, `Write`, `Glob`,
   * `Grep` and `Skill`, and `bash` to a `command` whose output drops
   * Copilot's `<shellId: …>` trailer); every other valid tool name is
   * preserved as `copilot:<name>` so it cannot collide with shared roles, and
   * `file_path` is synthesized from `path` only for recognized file tools
   * (`view`, `edit`, `create`). A denied call is a `denial`, `fileEdits` a
   * `file_change`, and `session.error` an `error`. Ephemeral streaming deltas,
   * events of unknown non-empty string `type` and unknown fields are ignored.
   * A damaged trace is recorded as an `error` with `integrity: true`, which
   * withholds the final reply: a line that is not a JSON object or that repeats
   * a member name in any of its objects (named with its path); an event whose
   * `type` is missing, `null`, empty or not a string; a mistyped known field (`data` that is not
   * an object on an event that carries it, `toolRequests` that is not an
   * array, `arguments` that is not an object, a `toolCallId` that is not a
   * string, a completion `success` that is not a boolean, a `result`
   * `exitCode` that is not a number, or a consumed field present with the
   * wrong type: `session.start` `selectedModel`, `reasoningEffort`,
   * `copilotVersion` and `sessionId`, `result` `sessionId`,
   * `assistant.message` `content` and `model`, `session.error` `message` and
   * `errorType` that are not strings, a tool call's consumed arguments—see
   * `CONSUMED_ARGUMENTS` and `mistypedArguments`, including `file_path` on
   * every tool—or a completion `result`, `shellExecution` or `error` that is
   * not an object, `result.content` or `error.code` that is not a string,
   * `shellExecution.exitCode` that is not a number, or `fileEdits` that is not
   * an array of objects whose `path` is a non-empty string; absent or `null`
   * optional fields stay valid); a malformed `toolRequests` entry (not a plain object,
   * missing or empty `toolCallId` or `name`, or a repeated requested
   * `toolCallId`); a `tool.execution_start` without a non-empty string
   * `toolName` (which skips argument dispatch and event creation) or whose
   * `toolName` disagrees with its requested `name`, whichever arrives first; a
   * recognized event after the closing `result`; a `toolCallId` started twice;
   * a completion answering no open call; a call never answered; or a call an
   * assistant message requested that never ran. `Skill` events carry
   * `completion` and `Read` and command events `readMeta`, as the adapter
   * contract in engines.mjs defines. Accepts raw `trace.jsonl` bytes (decoded
   * strictly as UTF-8 with `ignoreBOM: true`; invalid bytes emit one integrity
   * error and return without partial parsing) or a string from direct callers.
   */
  events(trace) {
    let traceText;
    if (typeof trace === 'string') {
      traceText = trace;
    } else {
      try {
        traceText = strictTraceUtf8.decode(trace);
      } catch {
        return [{ kind: 'error', message: 'trace is not valid UTF-8', integrity: true }];
      }
    }
    const events = [];
    const open = new Map();
    const started = new Map();
    const completed = new Set();
    const requested = new Map();
    let closed = false;
    const integrity = (message) => events.push({ kind: 'error', message, integrity: true });
    // A consumed field that is present (neither absent nor null) with the wrong type damages the trace.
    const expectType = (label, value, valid, kind) => {
      if (value !== undefined && value !== null && !valid(value)) integrity(`${label} is not ${kind}`);
    };
    const expectString = (label, value) => expectType(label, value, (entry) => typeof entry === 'string', 'a string');
    const expectObject = (label, value) => expectType(label, value, isObject, 'an object');
    for (const line of decodeJsonLines(traceText, { rejectRepeatedMembers: true })) {
      if (line.repeated) {
        integrity(`trace line has repeated member '${line.repeated.name}' at ${memberPath(line.repeated.path)}`);
        continue;
      }
      if (!line.ok) {
        integrity(`trace line is not a JSON object: ${line.raw.slice(0, 120)}`);
        continue;
      }
      const raw = line.value;
      // The discriminator itself must be a non-empty string; only such a type can be a compatible new event.
      if (typeof raw.type !== 'string' || raw.type === '') {
        integrity(`trace event type is missing, null, empty or not a string: ${JSON.stringify(raw.type ?? null)}`);
        continue;
      }
      if (!RECOGNIZED.has(raw.type)) continue;
      if (closed) {
        integrity(`${raw.type} follows the closing result`);
        continue;
      }
      if (raw.type === 'result') {
        closed = true;
        if (typeof raw.exitCode !== 'number') integrity('result exitCode is not a number');
        expectString('result sessionId', raw.sessionId);
        events.push({
          kind: 'result',
          exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
          sessionId: typeof raw.sessionId === 'string' && raw.sessionId !== '' ? raw.sessionId : null,
        });
        continue;
      }
      if (!isObject(raw.data)) {
        integrity(`${raw.type} data is not an object`);
        continue;
      }
      const data = raw.data;
      if (raw.type === 'session.start') {
        for (const field of ['selectedModel', 'reasoningEffort', 'copilotVersion', 'sessionId'])
          expectString(`session.start ${field}`, data[field]);
        events.push({
          kind: 'init',
          model: typeof data.selectedModel === 'string' ? data.selectedModel : null,
          effort: typeof data.reasoningEffort === 'string' ? data.reasoningEffort : null,
          copilotVersion: typeof data.copilotVersion === 'string' ? data.copilotVersion : null,
          sessionId: typeof data.sessionId === 'string' && data.sessionId !== '' ? data.sessionId : null,
        });
      } else if (raw.type === 'assistant.message') {
        expectString('assistant.message content', data.content);
        expectString('assistant.message model', data.model);
        if (data.toolRequests !== undefined && !Array.isArray(data.toolRequests))
          integrity('assistant.message toolRequests is not an array');
        const requests = Array.isArray(data.toolRequests) ? data.toolRequests : [];
        for (const request of requests) {
          if (!isObject(request)) {
            integrity('assistant.message toolRequests entry is not an object');
            continue;
          }
          if (typeof request.toolCallId !== 'string' || !request.toolCallId) {
            integrity('assistant.message toolRequests entry has no non-empty string toolCallId');
            continue;
          }
          if (typeof request.name !== 'string' || !request.name) {
            integrity(`assistant.message toolRequest ${request.toolCallId} has no non-empty string name`);
            continue;
          }
          if (requested.has(request.toolCallId)) {
            integrity(`assistant.message toolRequest ${request.toolCallId} repeated`);
            continue;
          }
          requested.set(request.toolCallId, request.name);
          const startedName = started.get(request.toolCallId);
          if (typeof startedName === 'string' && startedName !== request.name)
            integrity(
              `tool call ${request.toolCallId} started '${startedName}' but was requested as '${request.name}'`,
            );
        }
        events.push({
          kind: 'message',
          text: typeof data.content === 'string' ? data.content : '',
          model: typeof data.model === 'string' ? data.model : null,
          toolRequests: requests.length,
        });
      } else if (raw.type === 'tool.execution_start') {
        // An invalid name is never used as a table key or coerced to a string:
        // its call records integrity errors but dispatches no arguments and
        // opens no event.
        const validName = isString(data.toolName) && data.toolName !== '';
        const toolLabel = validName ? data.toolName : '?';
        const callLabel = isString(data.toolCallId) ? data.toolCallId : '?';
        if (data.arguments !== undefined && data.arguments !== null && !isObject(data.arguments))
          integrity(`tool call ${toolLabel} arguments are not an object`);
        if (!validName) integrity(`tool call ${callLabel} started without a non-empty string toolName`);
        else if (isObject(data.arguments))
          for (const key of mistypedArguments(data.toolName, data.arguments))
            integrity(`tool call ${callLabel} argument ${key} has the wrong type`);
        const event = validName ? toolEvent(data) : null;
        if (event) events.push(event);
        if (typeof data.toolCallId !== 'string' || !data.toolCallId) {
          integrity(`tool call ${toolLabel} started without a non-empty string toolCallId`);
          continue;
        }
        if (
          requested.has(data.toolCallId) &&
          typeof data.toolName === 'string' &&
          requested.get(data.toolCallId) !== data.toolName
        ) {
          integrity(
            `tool call ${data.toolCallId} requested '${requested.get(data.toolCallId)}' but started '${data.toolName}'`,
          );
        }
        if (started.has(data.toolCallId)) integrity(`tool call ${data.toolCallId} started more than once`);
        started.set(data.toolCallId, validName ? data.toolName : null);
        if (event) open.set(data.toolCallId, { event, toolName: data.toolName });
      } else if (raw.type === 'tool.execution_complete') {
        if (typeof data.toolCallId !== 'string') {
          integrity('tool completion has no string toolCallId');
          continue;
        }
        if (typeof data.success !== 'boolean') integrity(`tool completion ${data.toolCallId} success is not a boolean`);
        const where = `tool completion ${data.toolCallId}`;
        expectObject(`${where} result`, data.result);
        if (isObject(data.result)) expectString(`${where} result.content`, data.result.content);
        expectObject(`${where} shellExecution`, data.shellExecution);
        if (isObject(data.shellExecution))
          expectType(
            `${where} shellExecution.exitCode`,
            data.shellExecution.exitCode,
            (entry) => typeof entry === 'number',
            'a number',
          );
        expectObject(`${where} error`, data.error);
        if (isObject(data.error)) expectString(`${where} error.code`, data.error.code);
        expectType(`${where} fileEdits`, data.fileEdits, Array.isArray, 'an array');
        if (Array.isArray(data.fileEdits))
          data.fileEdits.forEach((edit, index) => {
            expectObject(`${where} fileEdits[${index}]`, edit);
            if (!isObject(edit)) {
              if (edit === null) integrity(`${where} fileEdits[${index}] is not an object`);
              return;
            }
            if (typeof edit.path !== 'string' || edit.path === '')
              integrity(`${where} fileEdits[${index}].path is not a non-empty string`);
          });
        const call = open.get(data.toolCallId);
        if (!call) {
          integrity(`tool completion ${data.toolCallId} answers no open tool call`);
          continue;
        }
        open.delete(data.toolCallId);
        completed.add(data.toolCallId);
        completeTool(call, data, events);
      } else if (raw.type === 'session.error') {
        expectString('session.error message', data.message);
        expectString('session.error errorType', data.errorType);
        const message = isString(data.message)
          ? data.message
          : isString(data.errorType)
            ? data.errorType
            : 'session error';
        events.push({ kind: 'error', message });
      }
    }
    for (const [id, call] of open) integrity(`tool call ${id} (${call.toolName ?? '?'}) never completed`);
    for (const id of requested.keys())
      if (!completed.has(id) && !open.has(id)) integrity(`requested tool call ${id} never ran`);
    return events;
  },
  /**
   * The final reply: the last assistant message, when it requests no further
   * tools and has text, the trace ends in a `result` with exit code 0, and no
   * integrity error compromised the trace; otherwise null.
   */
  finalReply(attemptDir, events) {
    if (events.some((event) => event.kind === 'error' && event.integrity)) return null;
    const result = events.filter((event) => event.kind === 'result').at(-1);
    if (!result || result.exitCode !== 0) return null;
    const last = events.filter((event) => event.kind === 'message').at(-1);
    if (!last || last.toolRequests > 0 || !last.text.trim()) return null;
    return last.text;
  },
  /**
   * `session.start` repeats the requested model even when the model is
   * unavailable, so the model is attested only by an assistant message that
   * names it. The effort is the one `session.start` reports, including the
   * engine's default when none was requested.
   */
  effectiveSettings(events) {
    const model = events.filter((event) => event.kind === 'message' && event.model).at(-1)?.model ?? null;
    const effort = events.find((event) => event.kind === 'init')?.effort ?? null;
    return {
      model,
      modelAttestedBy: model ? 'assistant.message' : null,
      effort,
      effortAttestedBy: effort ? 'session.start' : null,
      verbosity: null,
      verbosityAttestedBy: null,
    };
  },
};

/** Strict UTF-8 decoder for raw Copilot trace bytes; BOM is not silently stripped. */
const strictTraceUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The events `events` reads; every other event type is additive and ignored. */
const RECOGNIZED = new Set([
  'session.start',
  'session.error',
  'assistant.message',
  'tool.execution_start',
  'tool.execution_complete',
  'result',
]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Extract every `--add-dir` directory grant from a launch `argv` array,
 * supporting both `--add-dir <dir>` and `--add-dir=<dir>` in option positions
 * while treating the operand after `-p` as opaque (including legacy serialized
 * Buffer prompts). When a bare `--add-dir` is followed by another `--add-dir`
 * or `--add-dir=...` token, record a missing-operand reason without consuming
 * that next token so the following grant is inspected independently.
 */
function extractAddDirGrants(argv) {
  if (!Array.isArray(argv)) {
    return { ok: false, grants: [], reasons: ['command.json argv is missing or not an array'] };
  }
  const grants = [];
  const reasons = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '-p') {
      // Only the prompt admits arbitrary text; skip its opaque operand so a
      // flag-shaped prompt is never mistaken for a directory grant.
      index += 1;
      continue;
    }
    if (token === '--add-dir') {
      if (index + 1 >= argv.length) {
        reasons.push('command.json argv has a dangling --add-dir flag without a directory value');
        continue;
      }
      const value = argv[index + 1];
      if (value === '--add-dir' || (typeof value === 'string' && value.startsWith('--add-dir='))) {
        reasons.push('command.json argv has an --add-dir flag missing its directory operand before another --add-dir');
        continue;
      }
      index += 1;
      if (typeof value !== 'string' || value === '') {
        reasons.push('command.json argv has an empty or non-string --add-dir value');
        continue;
      }
      grants.push(value);
    } else if (typeof token === 'string' && token.startsWith('--add-dir=')) {
      const value = token.slice('--add-dir='.length);
      if (value === '') {
        reasons.push('command.json argv has an empty --add-dir= value');
        continue;
      }
      grants.push(value);
    }
  }
  return { ok: reasons.length === 0, grants, reasons };
}

function isSafeSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' && !/[/\\\0]/.test(value);
}

/** The directory Copilot CLI keeps its per-session operation lock files in, beside the session directories. */
const SESSION_LOCKS_DIR = '.session-operation-locks';

/**
 * True only for Copilot's own lock directory: the `session-state/` entry named
 * `.session-operation-locks` that is a real directory (not a link), resolves
 * inside `session-state/`, is not the traced session and holds no
 * `events.jsonl` entry of any kind (a dangling link included). Anything else
 * with that name is checked as a session.
 */
function isSessionLocksDirectory(entry, sessionDir, eventsFile, realSessionState, tracedSessionId, safeReal) {
  if (entry.name !== SESSION_LOCKS_DIR || entry.name === tracedSessionId) return false;
  if (!entry.isDirectory() || entry.isSymbolicLink()) return false;
  const realLocks = safeReal(sessionDir);
  if (realLocks === null || !isWithin(realSessionState, realLocks)) return false;
  try {
    fs.lstatSync(eventsFile);
    return false;
  } catch (error) {
    return error.code === 'ENOENT';
  }
}

/**
 * Read the attempt's session logs, failing closed: `copilot-home/session-state/`
 * must exist, be readable and resolve inside `copilot-home/`, and hold a real,
 * unlinked, confined, readable `events.jsonl` for the traced `sessionId`
 * (matching on `session.start` and `result` and a single safe path component)
 * containing a `session.start` whose `data.sessionId` equals that traced ID —
 * while also checking every other real, unlinked, confined session directory
 * carries a real, unlinked, confined, readable `events.jsonl` with at least one
 * record, only JSON-object lines repeating no member name (each reason names
 * the repeated member and its path), a non-empty string `type` on every record
 * (allowing unknown non-empty string types), no `session.start` naming a different
 * `sessionId` than its directory, and object `data` on every `skill.invoked`.
 * Copilot's own lock directory is skipped only under the guards
 * `isSessionLocksDirectory` names. A valid log with no `skill.invoked` record
 * is compliant evidence. Every failure becomes a reason rather than an
 * exception. Returns the `skill.invoked` data records found.
 */
function observeSessionState(copilotHome, safeReal, events = []) {
  const reasons = [];
  const invocations = [];
  const initEvent = events.find((event) => event.kind === 'init');
  const resultEvent = events.filter((event) => event.kind === 'result').at(-1);
  const initSessionId =
    typeof initEvent?.sessionId === 'string' && initEvent.sessionId !== '' ? initEvent.sessionId : null;
  const resultSessionId =
    typeof resultEvent?.sessionId === 'string' && resultEvent.sessionId !== '' ? resultEvent.sessionId : null;
  let tracedSessionId = null;
  if (!initSessionId || !resultSessionId) {
    reasons.push('trace does not carry a non-empty sessionId on both session.start and result');
  } else if (initSessionId !== resultSessionId) {
    reasons.push(`trace sessionId '${initSessionId}' on session.start disagrees with '${resultSessionId}' on result`);
  } else if (!isSafeSessionId(initSessionId)) {
    reasons.push(`trace sessionId '${initSessionId}' is not a safe single path component`);
  } else {
    tracedSessionId = initSessionId;
  }

  const sessionStateDir = path.join(copilotHome, 'session-state');
  const realHome = safeReal(copilotHome);
  const realSessionState = safeReal(sessionStateDir);
  const result = (confined, observed) => ({
    reasons,
    invocations,
    sessionStateConfined: confined,
    sessionEventsObserved: observed,
  });
  if (realSessionState === null) {
    reasons.push('copilot-home/session-state is missing, so no session log shows which skills loaded');
    return result(false, false);
  }
  if (!realHome || !isWithin(realHome, realSessionState)) {
    reasons.push('copilot-home/session-state resolves outside attempt copilot-home');
    return result(false, false);
  }
  let entries;
  try {
    entries = fs.readdirSync(sessionStateDir, { withFileTypes: true });
  } catch (error) {
    reasons.push(`copilot-home/session-state cannot be read: ${error.code ?? error.message}`);
    return result(true, false);
  }
  let confined = true;
  const observedSessions = new Set();
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const sessionDir = path.join(sessionStateDir, entry.name);
    const eventsFile = path.join(sessionDir, 'events.jsonl');
    if (isSessionLocksDirectory(entry, sessionDir, eventsFile, realSessionState, tracedSessionId, safeReal)) continue;
    if (entry.isSymbolicLink()) {
      confined = false;
      reasons.push(`copilot-home/session-state/${entry.name} is a symbolic link`);
      continue;
    }
    const realSessionDir = safeReal(sessionDir);
    if (realSessionDir === null || !isWithin(realSessionState, realSessionDir)) {
      confined = false;
      reasons.push(`copilot-home/session-state/${entry.name} resolves outside copilot-home/session-state`);
      continue;
    }
    let sessionStat;
    try {
      sessionStat = fs.statSync(realSessionDir);
    } catch (error) {
      reasons.push(`copilot-home/session-state/${entry.name} cannot be inspected: ${error.code ?? error.message}`);
      continue;
    }
    if (!sessionStat.isDirectory()) continue;
    let eventsLinkStat;
    try {
      eventsLinkStat = fs.lstatSync(eventsFile);
    } catch {
      reasons.push(`copilot-home/session-state/${entry.name}/events.jsonl is missing or unresolvable`);
      continue;
    }
    if (eventsLinkStat.isSymbolicLink()) {
      confined = false;
      reasons.push(`copilot-home/session-state/${entry.name}/events.jsonl is a symbolic link`);
      continue;
    }
    const realEvents = safeReal(eventsFile);
    if (realEvents === null) {
      reasons.push(`copilot-home/session-state/${entry.name}/events.jsonl is missing or unresolvable`);
      continue;
    }
    if (!isWithin(realSessionState, realEvents)) {
      confined = false;
      reasons.push(`copilot-home/session-state/${entry.name}/events.jsonl resolves outside copilot-home/session-state`);
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(eventsFile, 'utf8');
    } catch (error) {
      reasons.push(
        `copilot-home/session-state/${entry.name}/events.jsonl cannot be read: ${error.code ?? error.message}`,
      );
      continue;
    }
    const records = decodeJsonLines(text, { rejectRepeatedMembers: true });
    if (records.length === 0) {
      reasons.push(`copilot-home/session-state/${entry.name}/events.jsonl holds no records`);
      continue;
    }
    let sawMatchingStart = false;
    records.forEach((record, index) => {
      const where = `copilot-home/session-state/${entry.name}/events.jsonl record ${index + 1}`;
      const raw = record.ok ? record.value : null;
      if (record.repeated)
        reasons.push(`${where} has repeated member '${record.repeated.name}' at ${memberPath(record.repeated.path)}`);
      else if (!record.ok) reasons.push(`${where} is not a JSON object`);
      else if (typeof raw.type !== 'string' || raw.type === '')
        reasons.push(
          `${where} event type is missing, null, empty or not a string: ${JSON.stringify(raw.type ?? null)}`,
        );
      else if (raw.type === 'session.start') {
        if (!isObject(raw.data) || typeof raw.data.sessionId !== 'string' || raw.data.sessionId === '') {
          reasons.push(`${where} is a session.start event without a non-empty string sessionId`);
        } else if (raw.data.sessionId !== entry.name) {
          reasons.push(`${where} names sessionId '${raw.data.sessionId}' instead of '${entry.name}'`);
        } else {
          sawMatchingStart = true;
        }
      } else if (raw.type === 'skill.invoked') {
        if (isObject(raw.data)) invocations.push(raw.data);
        else reasons.push(`${where} is a skill.invoked event whose data is not an object`);
      }
    });
    if (entry.name === tracedSessionId && !sawMatchingStart) {
      reasons.push(
        `copilot-home/session-state/${entry.name}/events.jsonl carries no session.start matching '${tracedSessionId}'`,
      );
    } else {
      observedSessions.add(entry.name);
    }
  }
  const tracedObserved = tracedSessionId !== null && observedSessions.has(tracedSessionId);
  if (observedSessions.size === 0) {
    reasons.push('copilot-home/session-state holds no readable <session>/events.jsonl');
  } else if (tracedSessionId !== null && !tracedObserved) {
    reasons.push(`traced session log copilot-home/session-state/${tracedSessionId}/events.jsonl was not observed`);
  }
  return result(confined, tracedObserved);
}

const TOOL_NAMES = {
  view: 'Read',
  edit: 'Edit',
  create: 'Write',
  glob: 'Glob',
  grep: 'Grep',
  rg: 'Grep',
  skill: 'Skill',
};
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write']);
const SHELL_TRAILER = /\n?<shellId: [^>]*>\s*$/;

const isString = (value) => typeof value === 'string';
const isStringList = (value) => isString(value) || (Array.isArray(value) && value.every(isString));
const isLineRange = (value) => Array.isArray(value) && value.every((entry) => Number.isInteger(entry));
/**
 * The tool arguments the adapter or inspection consumes, by Copilot tool
 * name, with the type each must have when present (neither absent nor
 * `null`). `file_path` is consumed for every tool, because inspection reads
 * it from the normalized input.
 */
const CONSUMED_ARGUMENTS = {
  bash: { command: isString },
  view: { path: isString, view_range: isLineRange },
  edit: { path: isString },
  create: { path: isString },
  glob: { path: isString, pattern: isString },
  grep: { path: isString, paths: isStringList, glob: isString, pattern: isString },
  rg: { path: isString, paths: isStringList, glob: isString, pattern: isString },
  skill: { skill: isString },
};

/** Names of the consumed arguments in `input` that are present with the wrong type for `toolName`. */
function mistypedArguments(toolName, input) {
  const rules = {
    file_path: isString,
    ...(Object.hasOwn(CONSUMED_ARGUMENTS, toolName) ? CONSUMED_ARGUMENTS[toolName] : {}),
  };
  return Object.entries(rules)
    .filter(([key, valid]) => input[key] !== undefined && input[key] !== null && !valid(input[key]))
    .map(([key]) => key);
}

/**
 * The normalized event a `tool.execution_start` opens; its output is filled
 * on completion. A `Read`'s `bounded` comes from the raw `view_range` before
 * any filtering, so a mistyped range still withholds whole-file credit; then
 * every mistyped consumed argument (see `mistypedArguments`) is left out of
 * the normalized input, while valid and unknown fields are kept.
 */
function toolEvent(data) {
  const raw = isObject(data.arguments) ? data.arguments : {};
  const mistyped = new Set(mistypedArguments(data.toolName, raw));
  const input = Object.fromEntries(Object.entries(raw).filter(([key]) => !mistyped.has(key)));
  if (data.toolName === 'bash')
    return {
      kind: 'command',
      text: isString(input.command) ? input.command : '',
      exitCode: null,
      output: null,
      readMeta: { kind: 'raw-content', provenanceCheck: 'candidate-path', provider: 'copilot', failed: false },
    };
  const recognized = Object.hasOwn(TOOL_NAMES, data.toolName);
  const tool = recognized ? TOOL_NAMES[data.toolName] : `copilot:${data.toolName}`;
  const normalized = {};
  if (recognized && FILE_TOOLS.has(tool) && isString(input.path)) normalized.file_path = input.path;
  if (tool === 'Grep' && input.path === undefined && input.paths !== undefined) {
    if (isString(input.paths)) normalized.path = input.paths;
    else if (Array.isArray(input.paths)) normalized.path = input.paths.join(' ');
  }
  const readMeta =
    tool === 'Read'
      ? {
          kind: 'raw-content',
          provenanceCheck: 'candidate-path',
          provider: 'copilot',
          failed: false,
          bounded: raw.view_range !== undefined && raw.view_range !== null,
        }
      : undefined;
  return {
    kind: 'tool',
    tool,
    input: { ...input, ...normalized },
    output: null,
    ...(readMeta ? { readMeta } : {}),
    ...(tool === 'Skill' ? { completion: 'pending' } : {}),
  };
}

/** Fill a tool event from its `tool.execution_complete` and add any denial or file change. */
function completeTool(call, data, events) {
  const content = typeof data.result?.content === 'string' ? data.result.content : null;
  if (call.event.readMeta) call.event.readMeta.failed = data.success === false;
  if (call.event.completion !== undefined)
    call.event.completion = data.success === true ? 'succeeded' : data.error?.code === 'denied' ? 'denied' : 'failed';
  if (data.success === false && data.error?.code === 'denied') {
    events.push({ kind: 'denial', tool: call.toolName });
    return;
  }
  if (call.event.kind === 'command') {
    call.event.output = content === null ? null : content.replace(SHELL_TRAILER, '');
    const exitCode = data.shellExecution?.exitCode;
    call.event.exitCode = typeof exitCode === 'number' ? exitCode : data.success === false ? 1 : null;
  } else call.event.output = content;
  const paths = Array.isArray(data.fileEdits)
    ? data.fileEdits.map((edit) => edit?.path).filter((entry) => typeof entry === 'string')
    : [];
  if (paths.length) events.push({ kind: 'file_change', paths });
}
