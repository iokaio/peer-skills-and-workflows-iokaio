// The lock that serializes updates to one succession chain. Only exclusive
// creation of the lock file grants ownership, and a lock held by another process
// is never removed: how long it has been held does not show that it is abandoned.
import fs from 'node:fs';
import path from 'node:path';
import { COPILOT_HOOK_TIMEOUT_SEC } from './successor-hook-events.mjs';

/**
 * How much of the Copilot hook's time limit is kept free of waiting, for the last
 * attempt, the log observation and the reminder or report that follows.
 */
export const COPILOT_HOOK_LOCK_RESERVE_MS = 10_000;

const lockFile = (root) => path.join(root, '.lock');

/** Create the lock file exclusively and return its descriptor, or throw at once. */
export function acquireLockSync(lock) {
  return fs.openSync(lock, 'wx', 0o600);
}

function refusalDetail(error) {
  const code = typeof error?.code === 'string' ? error.code.trim() : '';
  const message = typeof error?.message === 'string' ? error.message.trim() : '';
  if (code) {
    if (!message || message === code) return code;
    return message.startsWith(`${code}:`) ? message : `${code}: ${message}`;
  }
  return message || 'unknown error';
}

function refusal(lock, error) {
  if (error?.code === 'EEXIST') {
    return new Error(`${lock}: EEXIST; another state update may be active; inspect before removing a stale lock`, {
      cause: error,
    });
  }
  return new Error(
    `${lock}: could not create chain lock (${refusalDetail(error)}); resolve the error before retrying`,
    {
      cause: error,
    },
  );
}

function holding(lock, fd, action) {
  try {
    fs.writeFileSync(fd, String(process.pid));
    return action();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

/** Run synchronous `action` under the chain lock of `root`, refusing a held lock at once. */
export function withChainLock(root, action) {
  const lock = lockFile(root);
  let fd;
  try {
    fd = acquireLockSync(lock);
  } catch (error) {
    throw refusal(lock, error);
  }
  return holding(lock, fd, action);
}

// Resolve to the lock's descriptor once this process creates it. Every change in
// the directory prompts an attempt, whatever file it names: macOS often names the
// directory instead of the lock. A notification can be missed, even just after
// the watch starts, so the wait always ends with one last attempt.
function acquireAfterRelease(lock, waitEndMs, { watch, setTimer, clearTimer, elapsedMs }) {
  return new Promise((resolve, reject) => {
    let watcher;
    let timer;
    let settled = false;
    const settle = (report, value) => {
      settled = true;
      if (timer !== undefined) clearTimer(timer);
      watcher?.close();
      report(value);
    };
    const attempt = ({ last = false } = {}) => {
      if (settled) return;
      let fd;
      try {
        fd = acquireLockSync(lock);
      } catch (error) {
        if (last || error.code !== 'EEXIST') settle(reject, error);
        return;
      }
      settle(resolve, fd);
    };
    const attemptLast = () => attempt({ last: true });

    if (elapsedMs() >= waitEndMs) {
      attemptLast();
      return;
    }
    try {
      watcher = watch(path.dirname(lock), () => attempt());
    } catch {
      attemptLast();
      return;
    }
    watcher.on('error', attemptLast);
    // Starting the watch takes time of its own, which must not extend the wait.
    const remainingMs = waitEndMs - elapsedMs();
    if (remainingMs <= 0) {
      attemptLast();
      return;
    }
    timer = setTimer(attemptLast, remainingMs);
    attempt(); // the lock may have been released before the watch started
  });
}

/**
 * Run synchronous `action` under the chain lock of `root` for a session hook,
 * waiting for another holder to release it. Copilot runs every loaded source's
 * hooks for one event, so two of Peer's own hooks can contend. The wait follows
 * directory changes and ends in time to report within the hook's time limit,
 * counted from process start. Only `EEXIST` is waited for.
 *
 * The options replace the file watcher, the timer and the elapsed time in tests.
 */
export async function withHookLock(
  root,
  action,
  {
    engine = 'copilot',
    watch = fs.watch,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    elapsedMs = () => performance.now(), // since this process started
  } = {},
) {
  const lock = lockFile(root);
  let fd;
  try {
    try {
      fd = acquireLockSync(lock);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Give Codex and Claude a short grace period for a simultaneous manual observation.
      const waitEndMs =
        engine === 'copilot' ? COPILOT_HOOK_TIMEOUT_SEC * 1000 - COPILOT_HOOK_LOCK_RESERVE_MS : elapsedMs() + 300;
      fd = await acquireAfterRelease(lock, waitEndMs, { watch, setTimer, clearTimer, elapsedMs });
    }
  } catch (error) {
    throw refusal(lock, error);
  }
  return holding(lock, fd, action);
}
