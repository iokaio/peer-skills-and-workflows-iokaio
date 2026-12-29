// Controlled-event tests for event-driven Copilot hook chain-lock acquisition.

import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { acquireLockSync, COPILOT_HOOK_LOCK_RESERVE_MS, withChainLock, withHookLock } from '../lib/successor-lock.mjs';

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-successor-lock-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function fakeWatcher() {
  const emitter = new EventEmitter();
  emitter.closed = false;
  emitter.close = () => {
    emitter.closed = true;
  };
  return emitter;
}

function fakeTimers() {
  const pending = [];
  const cleared = [];
  return {
    pending,
    cleared,
    setTimer(fn, ms) {
      const handle = { fn, ms, cleared: false };
      pending.push(handle);
      return handle;
    },
    clearTimer(handle) {
      if (handle) {
        handle.cleared = true;
        cleared.push(handle);
      }
    },
  };
}

test('acquireLockSync acquires immediately and fails fast on EEXIST without watching', () => {
  const dir = path.join(scratch, 'sync-lock');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');
  const fd = acquireLockSync(lock);
  try {
    assert.throws(
      () => acquireLockSync(lock),
      (error) => error.code === 'EEXIST',
    );
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
});

test('Codex and Claude allow 300 ms for a competing update and preserve a held lock', async () => {
  for (const engine of ['codex', 'claude']) {
    const dir = fs.mkdtempSync(path.join(scratch, 'brief-'));
    const lock = path.join(dir, '.lock');
    fs.writeFileSync(lock, 'holder');
    const timers = fakeTimers();
    const watcher = fakeWatcher();
    const pending = withHookLock(dir, () => assert.fail('still held'), {
      engine,
      watch: () => watcher,
      elapsedMs: () => 500,
      ...timers,
    });
    assert.equal(timers.pending[0].ms, 300);
    timers.pending[0].fn();
    await assert.rejects(pending, /EEXIST/);
    assert.equal(watcher.closed, true);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'holder');
  }
});

test('withHookLock closes the setup race via immediate recheck and closes the watcher', async () => {
  const dir = path.join(scratch, 'setup-race');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');
  fs.writeFileSync(lock, 'holder');

  let watchedDir = null;
  const watcher = fakeWatcher();
  const timers = fakeTimers();
  const result = await withHookLock(dir, () => 'acquired-on-recheck', {
    watch(targetDir) {
      watchedDir = targetDir;
      // Release happens during watch setup, before any event fires.
      fs.unlinkSync(lock);
      return watcher;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    elapsedMs: () => 0,
  });
  assert.equal(result, 'acquired-on-recheck');
  assert.equal(watchedDir, dir);
  assert.equal(watcher.closed, true);
  assert.equal(fs.existsSync(lock), false);
});

test('withHookLock rechecks on any directory event, keeps watching when a competing waiter wins, ignores repeated events and cleans up', async () => {
  const dir = path.join(scratch, 'events-and-competing');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');
  fs.writeFileSync(lock, 'holder-1');

  const watcher = fakeWatcher();
  const timers = fakeTimers();
  let listener;
  const promise = withHookLock(dir, () => 'acquired-after-competitor', {
    watch(_targetDir, onEvent) {
      listener = onEvent;
      return watcher;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    elapsedMs: () => 1000,
  });

  // First event: macOS delivers the directory name (not '.lock'), but another waiter still holds .lock.
  listener('rename', path.basename(dir));
  assert.equal(watcher.closed, false, 'must keep watching when another waiter holds .lock');

  // Second event: lock is released; event omits filename (null).
  fs.unlinkSync(lock);
  listener('rename', null);
  // Repeated event right after release must be harmless.
  listener('rename', null);

  assert.equal(await promise, 'acquired-after-competitor');
  assert.equal(watcher.closed, true);
  assert.ok(timers.pending.every((h) => h.cleared));
  assert.equal(fs.existsSync(lock), false);
});

test('withHookLock makes one final exclusive attempt on missed notification or wait exhaustion, preserving held lock and EEXIST cause', async () => {
  const dir = path.join(scratch, 'exhaustion');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');

  // (a) Missed notification: lock freed silently; timer fires -> final exclusive attempt succeeds.
  {
    fs.writeFileSync(lock, 'silent-holder');
    const watcher = fakeWatcher();
    const timers = fakeTimers();
    const promise = withHookLock(dir, () => 'acquired-on-final', {
      watch: () => watcher,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      elapsedMs: () => 0,
    });
    assert.equal(timers.pending.length, 1);
    assert.equal(timers.pending[0].ms, 30_000 - COPILOT_HOOK_LOCK_RESERVE_MS);
    fs.unlinkSync(lock);
    timers.pending[0].fn();
    assert.equal(await promise, 'acquired-on-final');
    assert.equal(watcher.closed, true);
    assert.equal(fs.existsSync(lock), false);
  }

  // (b) Still held at wait exhaustion: preserves .lock and throws with EEXIST cause.
  {
    fs.writeFileSync(lock, 'still-held');
    const watcher = fakeWatcher();
    const timers = fakeTimers();
    const promise = withHookLock(dir, () => 'unreachable', {
      watch: () => watcher,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      elapsedMs: () => 0,
    });
    timers.pending[0].fn();
    await assert.rejects(promise, (error) => {
      assert.match(error.message, /EEXIST/);
      assert.equal(error.cause?.code, 'EEXIST');
      return true;
    });
    assert.equal(watcher.closed, true);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'still-held');
    fs.unlinkSync(lock);
  }
});

test('withHookLock handles late resume, unavailable watches, watcher errors and non-EEXIST errors cleanly', async () => {
  const dir = path.join(scratch, 'edge-exits');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');

  // (a) Late resume (process already past wait budget): no watcher or timer, preserves held lock and EEXIST cause.
  {
    fs.writeFileSync(lock, 'late-held');
    let watchCalled = false;
    const timers = fakeTimers();
    await assert.rejects(
      () =>
        withHookLock(dir, () => 'unreachable', {
          watch() {
            watchCalled = true;
            return fakeWatcher();
          },
          setTimer: timers.setTimer,
          clearTimer: timers.clearTimer,
          elapsedMs: () => 25_000,
        }),
      (error) => error.cause?.code === 'EEXIST',
    );
    assert.equal(watchCalled, false);
    assert.equal(timers.pending.length, 0);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'late-held');
    fs.unlinkSync(lock);
  }

  // (b) Unavailable watch (fs.watch throws): makes one final exclusive attempt.
  {
    fs.writeFileSync(lock, 'watch-throw');
    const result = await withHookLock(dir, () => 'acquired-after-watch-throw', {
      watch() {
        fs.unlinkSync(lock);
        throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' });
      },
      elapsedMs: () => 0,
    });
    assert.equal(result, 'acquired-after-watch-throw');
  }

  // (c) Watcher emits error event: closes watcher, makes one final attempt, preserves held lock on EEXIST.
  {
    fs.writeFileSync(lock, 'watch-error-held');
    const watcher = fakeWatcher();
    const timers = fakeTimers();
    const promise = withHookLock(dir, () => 'unreachable', {
      watch: () => watcher,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      elapsedMs: () => 0,
    });
    watcher.emit('error', new Error('watcher closed unexpectedly'));
    await assert.rejects(promise, (error) => error.cause?.code === 'EEXIST');
    assert.equal(watcher.closed, true);
    assert.ok(timers.pending.every((h) => h.cleared));
    assert.equal(fs.readFileSync(lock, 'utf8'), 'watch-error-held');
    fs.unlinkSync(lock);
  }

  // (d) Non-EEXIST open error fails immediately without opening a watcher.
  {
    let watchCalled = false;
    await assert.rejects(
      () =>
        withHookLock(path.join(scratch, 'missing-dir'), () => 'unreachable', {
          watch() {
            watchCalled = true;
            return fakeWatcher();
          },
        }),
      (error) => error.cause?.code === 'ENOENT',
    );
    assert.equal(watchCalled, false);
  }
});

test('withHookLock stops waiting at once when a recheck fails for a reason other than a held lock', async () => {
  const dir = path.join(scratch, 'error-while-waiting');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');
  fs.writeFileSync(lock, 'holder');

  const watcher = fakeWatcher();
  const timers = fakeTimers();
  let listener;
  const outcome = withHookLock(dir, () => assert.fail('the action ran without the lock'), {
    watch(_targetDir, onEvent) {
      listener = onEvent;
      return watcher;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    elapsedMs: () => 0,
  }).catch((error) => error);
  assert.equal(timers.pending.length, 1, 'the timer is armed');
  assert.equal(timers.pending[0].cleared, false);
  assert.equal(watcher.closed, false, 'the watch is open');

  // The chain directory disappears, so the recheck this event prompts fails with ENOENT.
  fs.rmSync(dir, { recursive: true });
  listener('rename', null);

  // Checked before awaiting: a wait that continued would leave the promise pending.
  assert.equal(watcher.closed, true, 'the event ends the wait');
  assert.deepEqual(timers.cleared, timers.pending, 'the timer is cleared without firing');
  const error = await outcome;
  assert.equal(error.cause?.code, 'ENOENT');
  assert.equal(
    error.message,
    `${lock}: could not create chain lock (${error.cause.message}); resolve the error before retrying`,
  );
});

test('withHookLock recomputes remaining wait after watcher setup against the fixed process deadline', async () => {
  const dir = path.join(scratch, 'watch-setup-deadline');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');

  // (a) Partial setup consumption: 5,000 ms before watch, 8,000 ms after -> timer armed for 12,000 ms, not 15,000 ms.
  {
    fs.writeFileSync(lock, 'partial-setup');
    let now = 5_000;
    const watcher = fakeWatcher();
    const timers = fakeTimers();
    const promise = withHookLock(dir, () => 'acquired-partial', {
      watch() {
        now = 8_000;
        return watcher;
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      elapsedMs: () => now,
    });
    assert.equal(timers.pending.length, 1);
    assert.equal(timers.pending[0].ms, 12_000);
    fs.unlinkSync(lock);
    timers.pending[0].fn();
    assert.equal(await promise, 'acquired-partial');
    assert.equal(watcher.closed, true);
    assert.equal(fs.existsSync(lock), false);
  }

  // (b) Setup exhausts (20,000 ms) or crosses (23,000 ms) the fixed deadline: no timer armed, watcher closed,
  // final exclusive attempt runs (succeeding when released during setup, rejecting with EEXIST when still held).
  for (const [label, afterWatchMs] of [
    ['exact-boundary', 20_000],
    ['past-boundary', 23_000],
  ]) {
    // Free during setup -> final attempt acquires and cleans up.
    {
      fs.writeFileSync(lock, `${label}-free`);
      let now = 15_000;
      const watcher = fakeWatcher();
      const timers = fakeTimers();
      const result = await withHookLock(dir, () => `acquired-${label}`, {
        watch() {
          now = afterWatchMs;
          fs.unlinkSync(lock);
          return watcher;
        },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
        elapsedMs: () => now,
      });
      assert.equal(result, `acquired-${label}`);
      assert.equal(timers.pending.length, 0, `${label}: no timer armed when setup exhausts budget`);
      assert.equal(watcher.closed, true);
      assert.equal(fs.existsSync(lock), false);
    }

    // Still held after setup -> final attempt rejects with EEXIST cause, preserves .lock, closes watcher, no timer.
    {
      fs.writeFileSync(lock, `${label}-held`);
      let now = 15_000;
      const watcher = fakeWatcher();
      const timers = fakeTimers();
      await assert.rejects(
        () =>
          withHookLock(dir, () => 'unreachable', {
            watch() {
              now = afterWatchMs;
              return watcher;
            },
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
            elapsedMs: () => now,
          }),
        (error) => error.cause?.code === 'EEXIST',
      );
      assert.equal(timers.pending.length, 0, `${label}: no timer armed when setup exhausts budget`);
      assert.equal(watcher.closed, true);
      assert.equal(fs.readFileSync(lock, 'utf8'), `${label}-held`);
      fs.unlinkSync(lock);
    }
  }
});

// What each lock function throws for `root`. No watch may start for these errors.
async function lockErrors(root) {
  const watch = () => assert.fail('only a held lock is watched');
  const errors = {};
  for (const [name, run] of [
    ['withChainLock', () => withChainLock(root, () => assert.fail('the action ran without the lock'))],
    ['withHookLock', () => withHookLock(root, () => assert.fail('the action ran without the lock'), { watch })],
  ])
    await assert.rejects(
      async () => run(),
      (error) => {
        errors[name] = error;
        return true;
      },
    );
  return errors;
}

for (const [label, code, message, detail] of [
  [
    'a message that starts with its code',
    'EACCES',
    ' EACCES: permission denied, open ',
    'EACCES: permission denied, open',
  ],
  ['a message without its code', ' EACCES ', 'permission denied', 'EACCES: permission denied'],
  ['a message that names its code later', 'EACCES', 'open failed: EACCES', 'EACCES: open failed: EACCES'],
  ['a message equal to its code', 'EACCES', 'EACCES', 'EACCES'],
  ['a code with a blank message', 'EACCES', '  ', 'EACCES'],
  ['a message without a code', undefined, ' permission denied ', 'permission denied'],
  ['neither a code nor a message', ' ', '\n', 'unknown error'],
]) {
  test(`both lock functions explain an error other than a held lock: ${label}`, async (t) => {
    const root = fs.mkdtempSync(path.join(scratch, 'detail-'));
    const lock = path.join(root, '.lock');
    const cause = Object.assign(new Error(message), { code });
    const open = fs.openSync;
    t.mock.method(fs, 'openSync', (file, ...rest) => {
      if (file === lock) throw cause;
      return open(file, ...rest);
    });
    for (const [name, error] of Object.entries(await lockErrors(root))) {
      assert.equal(
        error.message,
        `${lock}: could not create chain lock (${detail}); resolve the error before retrying`,
        name,
      );
      assert.equal(error.cause, cause, name);
    }
  });
}

test('both lock functions report a missing chain directory as itself, not as a stale lock', async () => {
  const lock = path.join(scratch, 'no-such-chain', '.lock');
  for (const [name, error] of Object.entries(await lockErrors(path.dirname(lock)))) {
    assert.equal(error.cause.code, 'ENOENT', name);
    assert.equal(
      error.message,
      `${lock}: could not create chain lock (${error.cause.message}); resolve the error before retrying`,
      name,
    );
  }
});

test('both lock functions keep the held-lock message, its cause and the lock', async () => {
  const root = fs.mkdtempSync(path.join(scratch, 'held-message-'));
  const lock = path.join(root, '.lock');
  fs.writeFileSync(lock, 'holder');
  const waitOver = { elapsedMs: () => 20_000 };
  for (const run of [() => withChainLock(root, () => {}), () => withHookLock(root, () => {}, waitOver)])
    await assert.rejects(
      async () => run(),
      (error) => {
        assert.equal(
          error.message,
          `${lock}: EEXIST; another state update may be active; inspect before removing a stale lock`,
        );
        assert.equal(error.cause.code, 'EEXIST');
        return true;
      },
    );
  assert.equal(fs.readFileSync(lock, 'utf8'), 'holder');
});
