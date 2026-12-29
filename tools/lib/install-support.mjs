// User-level support hooks travel with the workflow install set. Receipts own
// only the exact entries added by this installer, never pre-existing matches.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hookConfig } from './successor.mjs';
import { hasCanonicalNumbers, repeatedMember } from './json-members.mjs';
import { ANTIGRAVITY_HOOK_EVENTS, COPILOT_HOOK_EVENTS } from './successor-hook-events.mjs';
import { isOwnedLink } from './install.mjs';
import {
  DEFAULT_HOOK_ENGINE_IDS,
  INSTALL_ENGINES,
  supportHookScopes,
  unsupportedHookNotes,
} from './install-engines.mjs';

const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const encode = (v) => `${JSON.stringify(v, null, 2)}\n`;
const selected = (sets) => sets === undefined || sets.includes('workflow');

// `strict` is for files Peer owns whole: it also refuses content whose edits
// parsing would conceal, which could otherwise be overwritten or deleted.
function read(file, { strict = false } = {}) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return { file, bytes: null, value: {} };
    throw error;
  }
  if (!stat.isFile()) throw new Error(`${file}: expected a regular file; links and other entries are left alone`);
  const raw = fs.readFileSync(file);
  const bytes = raw.toString('utf8');
  if (strict && !Buffer.from(bytes).equals(raw)) throw new Error(`${file}: not valid UTF-8; left unchanged`);
  let value;
  try {
    value = JSON.parse(bytes);
  } catch (error) {
    throw new Error(`${file}: invalid JSON (${error.message}); left unchanged`, { cause: error });
  }
  if (strict) {
    const repeated = repeatedMember(bytes);
    if (repeated) throw new Error(`${file}: repeats the JSON member ${repeated.path.join('.')}; left unchanged`);
    if (!hasCanonicalNumbers(bytes))
      throw new Error(`${file}: a number is not written as Peer writes it; left unchanged`);
  }
  if (!object(value)) throw new Error(`${file}: expected a JSON object`);
  return { file, bytes, raw, strict, value, mode: stat.mode & 0o777, dev: stat.dev, ino: stat.ino };
}

function unchanged(snapshot) {
  const current = read(snapshot.file);
  // Invalid UTF-8 can decode to the text already read, so a strict file compares its raw bytes.
  const sameBytes = snapshot.strict
    ? current.bytes !== null && current.raw.equals(snapshot.raw)
    : current.bytes === snapshot.bytes;
  if (!sameBytes || current.dev !== snapshot.dev || current.ino !== snapshot.ino) {
    throw new Error(`${snapshot.file}: changed during installation; preserved, rerun after reconciling the edit`);
  }
}

// One error for everything that went wrong, in the given order.
function combined(errors) {
  return errors.length === 1 ? errors[0] : new AggregateError(errors, errors.map((e) => e.message).join('; '));
}

// Atomic publication, plus a before-state check for outside settings writers.
// The adjacent lock serializes installers, not editors that ignore that lock.
// `onPublished` receives the published file's identity and raw bytes as soon as it
// is in place, and is not called when nothing changes. An error thrown after
// that call means only that the temporary file could not be removed.
function write(snapshot, value, { onPublished } = {}) {
  if (isDeepStrictEqual(snapshot.value, value) && snapshot.bytes !== null) return;
  const temp = `${snapshot.file}.${crypto.randomUUID()}.tmp`;
  const removeTemp = () => {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  };
  const raw = Buffer.from(encode(value));
  let identity;
  try {
    fs.writeFileSync(temp, raw, { flag: 'wx', mode: snapshot.mode ?? 0o600 });
    const { dev, ino } = fs.lstatSync(temp);
    identity = { dev, ino, raw };
    for (let attempt = 0; ; attempt++) {
      unchanged(snapshot);
      if (snapshot.bytes === null) {
        fs.linkSync(temp, snapshot.file); // refuses a concurrent creation
        break;
      }
      try {
        fs.renameSync(temp, snapshot.file);
        break;
      } catch (error) {
        // A Windows reader can temporarily prevent replacement. Recheck
        // the original snapshot after each wait so outside edits survive.
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * 2 ** attempt);
      }
    }
  } catch (error) {
    try {
      removeTemp();
    } catch (cleanupError) {
      throw combined([error, cleanupError]);
    }
    throw error;
  }
  onPublished?.(identity);
  removeTemp();
}

// After a receipt failure, remove the whole hook file this operation created,
// but only while it is still exactly the published file. Returns null when the
// file is gone, or an error naming the file left behind. A hard kill (SIGKILL)
// between the two writes skips this; the next link then reuses the file as
// pre-existing instead of claiming ownership.
function rollBackCreated(file, published) {
  const leftover = (why, cause) => new Error(`${why}, so ${file} was left in place`, { cause });
  try {
    const stat = fs.lstatSync(file);
    const same =
      stat.isFile() &&
      stat.dev === published.dev &&
      stat.ino === published.ino &&
      fs.readFileSync(file).equals(published.raw);
    if (!same) return leftover('the hook file changed concurrently');
    fs.unlinkSync(file);
    return null;
  } catch (error) {
    if (error.code === 'ENOENT') return null; // already gone
    return leftover(`rollback failed (${error.message})`, error);
  }
}

/**
 * Run `work` under the installer lock. A lock already held is refused at once
 * and never removed: it may belong to a running installer. A lock that cannot
 * be removed afterwards is reported after whatever `work` reported, never
 * instead of it.
 */
export function withLock(lock, work) {
  let fd;
  try {
    fd = fs.openSync(lock, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(
      `${lock}: EEXIST; another installer may be running. Remove this lock only after confirming that none is running, then rerun the same command`,
      { cause: error },
    );
  }
  const errors = [];
  try {
    work();
  } catch (error) {
    errors.push(error);
  }
  try {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  } catch (error) {
    errors.push(error);
  }
  if (errors.length > 0) throw combined(errors);
}

function validateConfig(snapshot) {
  const { value, file } = snapshot;
  if (value.hooks !== undefined && !object(value.hooks)) throw new Error(`${file}: hooks must be an object`);
  for (const [event, groups] of Object.entries(value.hooks ?? {})) {
    if (
      !Array.isArray(groups) ||
      groups.some(
        (group) => !object(group) || !Array.isArray(group.hooks) || group.hooks.some((handler) => !object(handler)),
      )
    ) {
      throw new Error(`${file}: malformed ${event} hook groups; settings left alone`);
    }
  }
}

const RECEIPT_MEMBERS = ['version', 'engine', 'sourceRoot', 'executable', 'ownedHooks'];

function readReceipt(snapshot, engine, platform, format) {
  if (snapshot.bytes === null) return null;
  const r = snapshot.value;
  if (
    r.version !== 1 ||
    r.engine !== engine ||
    typeof r.sourceRoot !== 'string' ||
    !path.isAbsolute(r.sourceRoot) ||
    typeof r.executable !== 'string' ||
    !path.isAbsolute(r.executable) ||
    !object(r.ownedHooks) ||
    (format.ownsWholeFile && Object.keys(r).some((member) => !RECEIPT_MEMBERS.includes(member)))
  ) {
    throw new Error(`${snapshot.file}: unsupported or malformed ownership receipt; preserved`);
  }
  format.validate?.({ file: snapshot.file, value: { hooks: r.ownedHooks } });
  const helper = path.join(r.sourceRoot, 'tools', 'successor.mjs');
  const allowed = format.definitions(hookConfig(engine, helper, r.executable, platform));
  // Older Windows Codex receipts used the same cmd quoting as Claude.
  const legacyCommand =
    engine === 'codex' && platform === 'win32' ? `"${r.executable}" "${helper}" hook --engine codex` : null;
  for (const [entryKey, definition] of Object.entries(r.ownedHooks)) {
    const current = Object.hasOwn(allowed, entryKey) && isDeepStrictEqual(definition, allowed[entryKey]);
    const legacy =
      legacyCommand &&
      Object.hasOwn(allowed, entryKey) &&
      isDeepStrictEqual(definition, [{ hooks: [{ type: 'command', command: legacyCommand }] }]);
    if (!current && !legacy) {
      throw new Error(`${snapshot.file}: ownership includes an unexpected hook; preserved`);
    }
  }
  return r;
}

function groupsFor(config, event) {
  return config.hooks?.[event] ?? [];
}

function matches(config, event, group) {
  return groupsFor(config, event).filter((entry) => isDeepStrictEqual(entry, group)).length;
}

// A changed matcher/handler must not be silently replaced. If the operator
// changed the command itself, it is no longer an exact owned entry: retain it.
function altered(config, event, owned) {
  const commands = new Set(owned.hooks.map((h) => h.command).filter(Boolean));
  return groupsFor(config, event).some((g) => g.hooks.some((h) => commands.has(h.command)));
}

function removeOwned(config, ownedHooks) {
  for (const [event, groups] of Object.entries(ownedHooks)) {
    for (const group of groups) {
      const count = matches(config, event, group);
      if (count > 1)
        throw new Error(`${event}: duplicate owned hook definitions; reconcile before updating or removing`);
      if (count === 0) {
        if (altered(config, event, group))
          throw new Error(`${event}: owned hook definition was modified; preserved for review`);
        continue; // deleted by the operator, or replaced with a different command
      }
      config.hooks[event].splice(
        config.hooks[event].findIndex((g) => isDeepStrictEqual(g, group)),
        1,
      );
      if (!config.hooks[event].length) delete config.hooks[event];
    }
  }
  if (config.hooks && Object.keys(config.hooks).length === 0) delete config.hooks;
}

const groupedHooks = {
  events: ['SessionStart', 'UserPromptSubmit', 'Stop'],
  validate: validateConfig,
  definitions: (config) => config.hooks,
  matches: (config, event, [group]) => matches(config, event, group),
  conflicts: (config, event, [group]) => altered(config, event, group),
  add(config, event, [group]) {
    config.hooks ??= {};
    config.hooks[event] ??= [];
    config.hooks[event].push(group);
  },
  removeOwned,
};

function namedConflict(config, name, definition) {
  return Object.hasOwn(config, name) && !isDeepStrictEqual(config[name], definition);
}

function namedMatches(config, name, definition) {
  if (namedConflict(config, name, definition)) return 0;
  return Object.values(config).filter((entry) => isDeepStrictEqual(entry, definition)).length;
}

const antigravityHooks = {
  events: ANTIGRAVITY_HOOK_EVENTS,
  definitions: (config) => config,
  matches: namedMatches,
  conflicts: namedConflict,
  add(config, name, definition) {
    config[name] = definition;
  },
  removeOwned(config, owned) {
    for (const [name, definition] of Object.entries(owned)) {
      if (!Object.hasOwn(config, name)) continue;
      if (namedConflict(config, name, definition)) {
        throw new Error(`${name}: owned hook definition was modified; preserved for review`);
      }
      if (namedMatches(config, name, definition) > 1) {
        throw new Error(`${name}: duplicate owned hook definitions; reconcile before updating or removing`);
      }
      delete config[name];
    }
  },
};

// Copilot reads one hook file per owner, so Peer's file is owned whole: it is
// either absent, exactly the expected definition, or foreign and preserved.
// Presence comes from the file itself (`file.exists`), never from its content,
// so an existing `{}` is a foreign or modified file, not an absent one.
const COPILOT_FILE_KEY = 'file';
const REPAIR = 'run `node tools/install.mjs link workflow --engine copilot` from this checkout';
const RESTORE_OR_REMOVE = `Restore the previously installed definition, if available, or remove the file, then ${REPAIR}`;
const UNLINK_REPAIR = "Restore Peer's definition or remove the file yourself, then rerun the same `unlink` command";

function otherOwnerState(receipt, sourceRoot) {
  if (!receipt || receipt.sourceRoot === sourceRoot) return 'none';
  try {
    fs.statSync(path.join(receipt.sourceRoot, 'skills', 'successor'));
    return 'exists';
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return 'missing';
    return 'uncertain';
  }
}

function isConfirmedAbsent(file) {
  try {
    fs.lstatSync(file);
    return false;
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR';
  }
}

const copilotHooks = {
  events: Object.keys(COPILOT_HOOK_EVENTS),
  definitions: (config) => ({ [COPILOT_FILE_KEY]: config }),
  matches: (config, key, definition, file) => (file.exists && isDeepStrictEqual(config, definition) ? 1 : 0),
  conflicts: (config, key, definition, file) => file.exists && !isDeepStrictEqual(config, definition),
  add(config, key, definition, file) {
    Object.assign(config, structuredClone(definition));
    file.exists = true;
  },
  removeOwned(config, owned, file, action) {
    for (const definition of Object.values(owned)) {
      if (!file.exists) continue; // deleted by the operator
      if (!isDeepStrictEqual(config, definition)) {
        if (action === 'link') {
          throw new Error(
            `${file.path} already exists and differs from Peer's successor hook definition; it and its existing ownership receipt are preserved unchanged. ${RESTORE_OR_REMOVE}`,
          );
        }
        throw new Error(
          `${file.path} differs from the recorded owned definition; the file and its receipt are preserved for review. ${UNLINK_REPAIR}`,
        );
      }
      for (const key of Object.keys(config)) delete config[key];
      file.exists = false;
    }
  },
  ownsWholeFile: true,
  repair: REPAIR,
  // A damaged receipt cannot show who owns the hook file, so the advice never
  // assumes that Peer does. When the hook file is confirmed absent, skip the
  // steps that only apply to an existing file.
  receiptError: (receiptFile, hookFile, error, action) => {
    const follow =
      action === 'unlink'
        ? 'rerun the same `unlink` command'
        : 'run `node tools/install.mjs link workflow --engine copilot`';
    if (isConfirmedAbsent(hookFile)) {
      return new Error(
        `${error.message}. This receipt is preserved and ${hookFile} is absent. Restore a valid receipt, if available, and rerun this command. Otherwise remove the damaged receipt ${receiptFile}, then ${follow}`,
        { cause: error },
      );
    }
    return new Error(
      `${error.message}. This receipt and ${hookFile} are preserved. Restore a valid receipt, if available, and rerun this command. Otherwise check which checkout the commands in ${hookFile} name; if it is another checkout, resolve the hooks there first. Then remove the damaged receipt ${receiptFile}, and remove ${hookFile} only if it is Peer's unedited file and you did not place it there yourself; keep an edited or pre-existing file. Then ${follow}`,
      { cause: error },
    );
  },
  malformedError: (filePath, error, receipt, action) =>
    action === 'unlink'
      ? new Error(
          `${filePath} ${
            Object.keys(receipt?.ownedHooks ?? {}).length === 0
              ? 'is malformed and was not installed or owned by Peer'
              : 'was changed since the installer wrote it'
          } (${error.message}); the file and its receipt are preserved for review. ${UNLINK_REPAIR}`,
          { cause: error },
        )
      : new Error(
          `${filePath} is malformed (${error.message}); ${receipt ? 'it and its existing ownership receipt are preserved unchanged' : 'it is preserved and no ownership receipt was written'}. ${RESTORE_OR_REMOVE}`,
          { cause: error },
        ),
  checkError: (key, file, config, receipt, ownerState) => {
    if (file.exists && receipt && isDeepStrictEqual(config.value, receipt.ownedHooks[key])) {
      return ownerState === 'missing'
        ? `${file.path} is out of date (owned by missing former checkout ${receipt.sourceRoot}); ${REPAIR}`
        : `${file.path} is out of date; ${REPAIR}`;
    }
    if (!file.exists) return `${file.path} is missing; ${REPAIR} to restore it`;
    return `${file.path} differs from Peer's successor hook definition; ${receipt ? 'it and its existing ownership receipt are preserved unchanged' : 'it is preserved'}. ${RESTORE_OR_REMOVE}`;
  },
  conflictError: (key, file, hasReceipt) =>
    hasReceipt
      ? `${file.path} already exists and differs from Peer's successor hook definition; it and its existing ownership receipt are preserved unchanged. ${RESTORE_OR_REMOVE}`
      : `${file.path} already exists and differs from Peer's successor hook definition; it is preserved and no ownership receipt was written. ${RESTORE_OR_REMOVE}`,
};

const FORMATS = { antigravity: antigravityHooks, copilot: copilotHooks };

function one({
  action,
  sourceRoot,
  scope,
  skillScope,
  executable,
  platform,
  out,
  replaceFrom,
  preview,
  switchingPackage,
}) {
  const format = FORMATS[scope.engine] ?? groupedHooks;
  const receiptFile = scope.receiptFile;
  if (typeof receiptFile !== 'string' || receiptFile === '') {
    throw new Error(`${scope.file}: resolved hook scope is missing receiptFile`);
  }
  const adviseOnReceipt = (inspectIt) => {
    try {
      return inspectIt();
    } catch (error) {
      // As for the hook file, only a refusal of the content gets recovery advice.
      const refusesContent =
        error.code === undefined && fs.lstatSync(receiptFile, { throwIfNoEntry: false })?.isFile() === true;
      if (!format.receiptError || !refusesContent) throw error;
      throw format.receiptError(receiptFile, scope.file, error, action);
    }
  };
  const readReceiptFile = () => read(receiptFile, { strict: format.ownsWholeFile });
  const inspectReceipt = () =>
    adviseOnReceipt(() => {
      const receiptSnapshot = readReceiptFile();
      const receipt = readReceipt(receiptSnapshot, scope.engine, platform, format);
      return { receiptSnapshot, receipt };
    });
  const inspectConfig = (receipt, ownerState) => {
    try {
      const config = read(scope.file, { strict: format.ownsWholeFile });
      format.validate?.(config);
      return config;
    } catch (error) {
      // A filesystem error carries a code and says nothing about the content.
      if (!format.malformedError || error.code !== undefined || !fs.lstatSync(scope.file).isFile()) throw error;
      if (action === 'unlink' && ownerState !== 'none')
        throw new Error(`${error.message}; hooks belong to ${receipt.sourceRoot}`, { cause: error });
      throw format.malformedError(scope.file, error, receipt, action);
    }
  };
  const inspect = () => {
    if (format.ownsWholeFile) {
      const { receiptSnapshot, receipt } = inspectReceipt();
      const ownerState = otherOwnerState(receipt, sourceRoot);
      if (action !== 'unlink' && (ownerState === 'exists' || ownerState === 'uncertain')) {
        throw new Error(`hooks belong to ${receipt.sourceRoot}; unlink there before switching checkouts`);
      }
      const config = inspectConfig(receipt, ownerState);
      return { config, receiptSnapshot, receipt, ownerState };
    }
    const config = inspectConfig(null, 'none');
    const { receiptSnapshot, receipt } = inspectReceipt();
    return { config, receiptSnapshot, receipt, ownerState: 'none' };
  };
  const expected = format.definitions(
    hookConfig(scope.engine, path.join(sourceRoot, 'tools', 'successor.mjs'), executable, platform),
  );
  if (action === 'check') {
    const { config, receipt, ownerState } = inspect();
    const file = { path: scope.file, exists: config.bytes !== null };
    for (const [entryKey, definition] of Object.entries(expected)) {
      if (format.matches(config.value, entryKey, definition, file) !== 1)
        throw new Error(
          format.checkError?.(entryKey, file, config, receipt, ownerState) ??
            `${entryKey}: missing, changed or duplicate required hook in ${scope.file}`,
        );
    }
    if (receipt && receipt.sourceRoot !== sourceRoot)
      throw new Error(
        ownerState === 'missing'
          ? `${receiptFile}: hooks belong to missing former checkout ${receipt.sourceRoot}; ${format.repair}`
          : `${receiptFile}: hooks belong to ${receipt.sourceRoot}`,
      );
    out.info(`hooks ok ${scope.file} (definitions only; host trust and delivery require verification)`);
    return;
  }

  // An uninstall with nothing registered must neither create directories nor
  // adopt pre-existing configuration as its own.
  if (action === 'unlink' && adviseOnReceipt(readReceiptFile).bytes === null) {
    if (switchingPackage && Object.hasOwn(read(scope.file).value, 'peer-successor'))
      throw new Error(`${scope.file}: unowned peer-successor hook preserved for review`);
    out.info(
      format.ownsWholeFile && isConfirmedAbsent(scope.file)
        ? `hooks absent ${scope.file} (no hook file or ownership receipt)`
        : `hooks kept ${scope.file} (no installer-owned entries)`,
    );
    return;
  }
  if (
    action === 'link' &&
    !preview &&
    !isOwnedLink(path.join(skillScope.dir, 'successor'), path.join(sourceRoot, 'skills', 'successor'), platform)
  ) {
    throw new Error(`successor is not this checkout's installed link in ${skillScope.dir}; hooks left alone`);
  }
  const apply = () => {
    const { config, receiptSnapshot, receipt } = inspect();
    if (receipt && receipt.sourceRoot !== sourceRoot && receipt.sourceRoot !== replaceFrom) {
      if (action === 'unlink') {
        if (switchingPackage) throw new Error(`hooks belong to ${receipt.sourceRoot}`);
        out.info(`hooks kept ${scope.file} (owned by ${receipt.sourceRoot})`);
        return;
      }
      // Match the skill installer's repair rule: a missing former checkout,
      // not merely a different preferred source, permits relocation.
      if (!format.ownsWholeFile) {
        try {
          fs.statSync(path.join(receipt.sourceRoot, 'skills', 'successor'));
          throw new Error(`hooks belong to ${receipt.sourceRoot}; unlink there before switching checkouts`);
        } catch (error) {
          if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
        }
      }
    }
    const updated = structuredClone(config.value);
    const file = { path: scope.file, exists: config.bytes !== null };
    const retainedOwned = {};
    const obsolete = {};
    for (const [entryKey, definition] of Object.entries(receipt?.ownedHooks ?? {})) {
      if (action === 'link' && isDeepStrictEqual(definition, expected[entryKey])) retainedOwned[entryKey] = definition;
      else obsolete[entryKey] = definition;
    }
    // A whole file that already holds the expected definition is reused even
    // when the receipt records an older one. Nothing shows that Peer wrote these
    // bytes, so the new receipt does not claim them.
    const reusesWholeFile =
      action === 'link' &&
      format.ownsWholeFile &&
      Object.entries(expected).every(([key, definition]) => format.matches(updated, key, definition, file) === 1);
    if (!reusesWholeFile) format.removeOwned(updated, obsolete, file, action);
    if (replaceFrom) {
      const oldHelper = path.join(replaceFrom, 'tools', 'successor.mjs');
      const unowned = Object.values(updated.hooks ?? {}).some(
        (groups) =>
          Array.isArray(groups) &&
          groups.some((group) => group.hooks?.some((hook) => hook.command?.includes(oldHelper))),
      );
      if (unowned) throw new Error(`${scope.file}: unowned hooks still reference ${oldHelper}; preserved for review`);
    }
    if (action === 'unlink') {
      if (switchingPackage && Object.hasOwn(updated, 'peer-successor'))
        throw new Error(`${scope.file}: unowned peer-successor hook preserved for review`);
      if (preview) {
        out.info(`Would remove owned hooks from ${scope.file}`);
        return;
      }
      let deletedWholeFile = false;
      if (format.ownsWholeFile) {
        // Delete only an exact owned file; a reused or absent file stays as it is.
        if (config.bytes !== null && !file.exists) {
          unchanged(config);
          unchanged(receiptSnapshot); // a changed receipt may no longer show that Peer owns the file
          fs.unlinkSync(config.file);
          deletedWholeFile = true;
        }
      } else if (config.bytes !== null) write(config, updated);
      unchanged(receiptSnapshot);
      fs.unlinkSync(receiptFile);
      if (format.ownsWholeFile) {
        if (deletedWholeFile) out.info(`hooks removed ${scope.file} (unrelated hook files preserved)`);
        else if (config.bytes === null) out.info(`hooks receipt removed (${scope.file} was already absent)`);
        else out.info(`hooks kept ${scope.file} (pre-existing, not owned; receipt removed)`);
      } else {
        out.info(`hooks removed ${scope.file} (unrelated entries and settings preserved)`);
      }
      return;
    }
    const ownedHooks = {};
    for (const [entryKey, definition] of Object.entries(expected)) {
      const count = format.matches(updated, entryKey, definition, file);
      if (count > 1) throw new Error(`${entryKey}: duplicate required hooks in ${scope.file}; preserved for review`);
      if (count === 1) {
        if (retainedOwned[entryKey]) ownedHooks[entryKey] = definition;
        continue; // pre-existing matching hook: use, but do not own or remove
      }
      if (format.conflicts(updated, entryKey, definition, file))
        throw new Error(
          format.conflictError?.(entryKey, file, Boolean(receipt)) ??
            `${entryKey}: conflicting definition of the successor command in ${scope.file}; preserved`,
        );
      format.add(updated, entryKey, definition, file);
      ownedHooks[entryKey] = definition;
    }
    if (preview) return;
    // Whatever fails, report failure. A shared settings file keeps its new
    // entries, which a retry preserves as pre-existing rather than claiming
    // their ownership. A whole file created here is either recorded by the
    // receipt or rolled back, so a failed cleanup after publishing it must not
    // stop the receipt: what blocked the cleanup may also block a rollback.
    const created = format.ownsWholeFile && config.bytes === null;
    let hook = null;
    let hookCleanupError = null;
    if (format.ownsWholeFile) unchanged(receiptSnapshot); // as before deleting the file on unlink
    try {
      write(config, updated, { onPublished: (identity) => (hook = identity) });
    } catch (error) {
      if (!created || hook === null) throw error;
      hookCleanupError = error;
    }
    const errors = [];
    let receiptPublished = false;
    let unrecorded = false;
    const newReceipt = { version: 1, engine: scope.engine, sourceRoot, executable, ownedHooks };
    try {
      write(receiptSnapshot, newReceipt, { onPublished: () => (receiptPublished = true) });
    } catch (error) {
      unrecorded = created && !receiptPublished;
      errors.push(
        unrecorded
          ? new Error(
              `${error.message}; the ownership receipt ${receiptFile} was not written. If a conflicting file is there, inspect it and repair or remove it, then ${format.repair}`,
              { cause: error },
            )
          : error,
      );
    }
    if (hookCleanupError) errors.push(hookCleanupError);
    const leftover = unrecorded ? rollBackCreated(config.file, hook) : null;
    if (leftover) errors.push(leftover);
    if (errors.length > 0) throw combined(errors);
    if (format.ownsWholeFile && Object.keys(ownedHooks).length === 0) {
      out.info(`hooks kept ${scope.file} (pre-existing, not owned)`);
    } else {
      out.info(`hooks installed ${scope.file} (${format.events.join(', ')})`);
    }
    if (scope.engine === 'codex')
      out.info(
        'hooks review: open /hooks in Codex and trust each new or changed definition; the installer never changes trust records.',
      );
  };
  if (preview) return apply();
  fs.mkdirSync(path.dirname(scope.file), { recursive: true });
  fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
  withLock(`${receiptFile}.lock`, apply);
}

/** Manage support needed by the selected skills, without touching project files. */
export function supportHooks({
  action,
  sourceRoot,
  scopes,
  sets,
  host,
  out,
  engines = DEFAULT_HOOK_ENGINE_IDS,
  hookScopes = null,
  descriptors = INSTALL_ENGINES,
  executable = process.execPath,
  replaceFrom,
  preview = false,
  switchingPackage = false,
}) {
  if ((preview || replaceFrom) && action === 'check') throw new Error('migration and preview require link or unlink');
  if (!['link', 'check', 'unlink'].includes(action)) throw new Error(`unknown support hook action '${action}'`);
  if (!selected(sets)) return true;
  if (action === 'link' || action === 'check') {
    const contextFor = (descriptor) => {
      const skillScope = scopes.find(
        (candidate) => candidate.engine === descriptor.id || candidate.engines?.includes(descriptor.id),
      );
      const successorLinked = Boolean(
        skillScope &&
        isOwnedLink(
          path.join(skillScope.dir, 'successor'),
          path.join(sourceRoot, 'skills', 'successor'),
          host.platform,
        ),
      );
      return { action, successorLinked };
    };
    for (const note of unsupportedHookNotes(engines, descriptors, contextFor, host)) out.info(note);
  }
  const resolvedHookScopes = hookScopes ?? supportHookScopes(host, engines, descriptors);
  let ok = true;
  for (const scope of resolvedHookScopes) {
    try {
      const skillScope = scopes.find(
        (candidate) => candidate.engine === scope.engine || candidate.engines?.includes(scope.engine),
      );
      one({
        action,
        sourceRoot,
        scope,
        skillScope,
        executable,
        platform: host.platform,
        out,
        replaceFrom,
        preview,
        switchingPackage,
      });
    } catch (error) {
      out.error(`hooks FAIL ${scope.file}: ${error.message}`);
      ok = false;
    }
  }
  return ok;
}
