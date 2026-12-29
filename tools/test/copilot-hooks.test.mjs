// Copilot CLI hook decoding, reminder delivery, and hook-config tests.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeHookEvent } from '../lib/successor-hook-events.mjs';
import { hook, hookConfig, initialize, readChain, report, update } from '../lib/successor.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const successorTool = path.join(packageRoot, 'tools', 'successor.mjs');
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-copilot-hooks-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

function writeCopilotLog(copilotHome, sessionId, prompts) {
  const file = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const records = [
    {
      type: 'session.start',
      id: 'evt-start-1',
      parentId: null,
      timestamp: '2026-12-21T10:00:00.000Z',
      data: { sessionId, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.114' },
    },
    ...prompts.map((content, i) => ({
      type: 'user.message',
      id: `u-${i + 1}`,
      parentId: i === 0 ? 'evt-start-1' : `u-${i}`,
      timestamp: `2026-12-21T10:00:0${i + 1}.000Z`,
      data: {
        content,
        transformedContent: `<current_datetime>2026-12-21</current_datetime>\n\n${content}`,
        messageId: `msg-${i + 1}`,
        interactionId: `int-${i + 1}`,
        delivery: 'idle',
      },
    })),
  ];
  fs.writeFileSync(file, lines(records));
  return file;
}

test('decodeHookEvent decodes Copilot native events using declared eventName and verified stdout shapes', () => {
  const sessionId = '93a21b90-5cde-43e4-9206-196e3bdded49';
  const transcriptPath = `/tmp/copilot/session-state/${sessionId}/events.jsonl`;

  const start = decodeHookEvent(
    'copilot',
    { sessionId, timestamp: 1797877030561, cwd: '/tmp', source: 'new', initialPrompt: 'hi' },
    { eventName: 'sessionStart' },
  );
  assert.equal(start.name, 'SessionStart');
  assert.equal(start.session, sessionId);
  assert.deepEqual(start.output('Reminder text', false), { additionalContext: 'Reminder text' });

  const prompt = decodeHookEvent(
    'copilot',
    { sessionId, timestamp: 1797877030604, cwd: '/tmp', prompt: 'hi' },
    { eventName: 'userPromptSubmitted' },
  );
  assert.equal(prompt.name, 'UserPromptSubmit');
  assert.equal(prompt.session, sessionId);
  assert.deepEqual(prompt.output('Prompt reminder', false), { additionalContext: 'Prompt reminder' });

  const stop = decodeHookEvent(
    'copilot',
    {
      sessionId,
      timestamp: 1797877039970,
      cwd: '/tmp',
      transcriptPath,
      stopReason: 'end_turn',
      stop_hook_active: false,
    },
    { eventName: 'agentStop' },
  );
  assert.equal(stop.name, 'Stop');
  assert.equal(stop.session, sessionId);
  assert.equal(stop.transcript, transcriptPath);
  assert.deepEqual(stop.output('Due stop reminder', true), { decision: 'block', reason: 'Due stop reminder' });
  assert.deepEqual(stop.output('Not due reminder', false), {});

  const stopActive = decodeHookEvent(
    'copilot',
    {
      sessionId,
      timestamp: 1797877041000,
      cwd: '/tmp',
      transcriptPath,
      stopReason: 'end_turn',
      stop_hook_active: true,
    },
    { eventName: 'agentStop' },
  );
  assert.deepEqual(stopActive.output('Already continued', true), {});

  assert.throws(
    () => decodeHookEvent('copilot', { sessionId }, { eventName: 'unknownEvent' }),
    /unsupported hook event/,
  );
  assert.throws(() => decodeHookEvent('copilot', { cwd: '/tmp' }, { eventName: 'sessionStart' }), /sessionId/);
  assert.throws(
    () => decodeHookEvent('copilot', { sessionId, stopReason: 'end_turn' }, { eventName: 'agentStop' }),
    /stop_hook_active/,
  );
});

test('hookConfig produces Copilot flat version-1 hook definition with --event arguments', () => {
  const cfg = hookConfig('copilot', '/opt/peer/tools/successor.mjs', '/usr/local/bin/node', 'darwin');
  assert.equal(cfg.version, 1);
  assert.deepEqual(Object.keys(cfg.hooks).sort(), ['agentStop', 'sessionStart', 'userPromptSubmitted']);
  for (const event of ['sessionStart', 'userPromptSubmitted', 'agentStop']) {
    assert.equal(cfg.hooks[event].length, 1);
    assert.equal(cfg.hooks[event][0].type, 'command');
    assert.equal(
      cfg.hooks[event][0].bash,
      `'/usr/local/bin/node' '/opt/peer/tools/successor.mjs' hook --engine copilot --event ${event}`,
    );
    assert.ok(Number.isSafeInteger(cfg.hooks[event][0].timeoutSec) && cfg.hooks[event][0].timeoutSec >= 15);
  }
});

test('Copilot hook delivery stays quiet for unregistered sessions and emits reminders and due stop continuation for registered ones', async () => {
  const sessionId = 'b9cf84da-1f46-5b64-9d07-19090bg6b242'.replace('g', 'a');
  const home = path.join(scratch, 'hook-home');
  const copilotHome = path.join(scratch, 'hook-copilot-home');
  const workspace = path.join(scratch, 'hook-workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const logFile = writeCopilotLog(copilotHome, sessionId, ['First prompt']);
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };

  // Unregistered session stays quiet.
  assert.deepEqual(
    await hook(
      'copilot',
      { sessionId, timestamp: 1, cwd: workspace, prompt: 'First prompt' },
      { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
    ),
    {},
  );

  initialize({
    caller: { engine: 'copilot', session: sessionId, log: logFile },
    workspace,
    task: 'Copilot hook test',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });

  // Not due yet: prompt emits additionalContext with observe guidance; agentStop stays quiet.
  const notDuePrompt = await hook(
    'copilot',
    { sessionId, timestamp: 2, cwd: workspace, prompt: 'First prompt' },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
  );
  assert.match(notDuePrompt.additionalContext, /1\/2 turns/);
  assert.match(notDuePrompt.additionalContext, /observe/);

  const notDueStop = await hook(
    'copilot',
    {
      sessionId,
      timestamp: 3,
      cwd: workspace,
      transcriptPath: logFile,
      stopReason: 'end_turn',
      stop_hook_active: false,
    },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'agentStop' },
  );
  assert.deepEqual(notDueStop, {});

  // Reach turn threshold (2/2): agentStop blocks once when stop_hook_active is false, quiet when true.
  writeCopilotLog(copilotHome, sessionId, ['First prompt', 'Second prompt']);
  const dueStop = await hook(
    'copilot',
    {
      sessionId,
      timestamp: 4,
      cwd: workspace,
      transcriptPath: logFile,
      stopReason: 'end_turn',
      stop_hook_active: false,
    },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'agentStop' },
  );
  assert.equal(dueStop.decision, 'block');
  assert.match(dueStop.reason, /2\/2 turns/);

  const guardedStop = await hook(
    'copilot',
    {
      sessionId,
      timestamp: 5,
      cwd: workspace,
      transcriptPath: logFile,
      stopReason: 'end_turn',
      stop_hook_active: true,
    },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'agentStop' },
  );
  assert.deepEqual(guardedStop, {});

  // CLI entry point supports --event for Copilot hooks.
  const cli = spawnSync(
    process.execPath,
    [successorTool, 'hook', '--engine', 'copilot', '--event', 'userPromptSubmitted'],
    {
      input: JSON.stringify({ sessionId, timestamp: 6, cwd: workspace, prompt: 'Second prompt' }),
      env: host.env,
      encoding: 'utf8',
    },
  );
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(JSON.parse(cli.stdout).additionalContext, /2\/2 turns/);
  if (process.platform === 'win32') {
    const pluginRoot = path.join(packageRoot, 'plugins', 'peer');
    const bundled = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'hooks', 'copilot.json'), 'utf8'));
    for (const config of [hookConfig('copilot', successorTool), bundled]) {
      const command = config.hooks.userPromptSubmitted[0].powershell;
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        input: JSON.stringify({ sessionId, timestamp: 7, cwd: workspace, prompt: 'Second prompt' }),
        env: { ...host.env, COPILOT_PLUGIN_ROOT: pluginRoot },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(JSON.parse(result.stdout).additionalContext, /2\/2 turns/);
    }
  }
});

// Chains whose lock another process holds, one for each named engine.
function heldChains(label, engines) {
  const workDir = path.join(scratch, label);
  const copilotHome = path.join(workDir, 'copilot-home');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  // The spawned hooks resolve the session pointer using the runner's platform.
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    COPILOT_HOME: copilotHome,
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  };
  const host = { home, env, platform: process.platform };
  const chains = engines.map((engine) => {
    const session = crypto.randomUUID();
    let log;
    if (engine === 'copilot') log = writeCopilotLog(copilotHome, session, ['First prompt']);
    else {
      log = path.join(workDir, `${session}.jsonl`);
      const message = { type: 'user', uuid: 'c1', parentUuid: null, sessionId: session, promptId: 'p1' };
      fs.writeFileSync(log, lines([{ ...message, message: { content: 'Hi' } }]));
    }
    const caller = { engine, session, log };
    const options = { caller, workspace, task: 'Held lock', storage: 'external', compactions: 3, turns: 2, host };
    const { root } = initialize(options);
    const lock = path.join(root, '.lock');
    fs.writeFileSync(lock, 'another holder');
    return { caller, root, lock };
  });
  const prompt = (session) => ({ sessionId: session, timestamp: 10, cwd: workspace, prompt: 'First prompt' });
  const stop = (session, log) => ({
    sessionId: session,
    timestamp: 10,
    cwd: workspace,
    transcriptPath: log,
    stopReason: 'end_turn',
    stop_hook_active: false,
  });
  return { host, chains, prompt, stop };
}

test('a Copilot hook that meets a held chain lock waits for its release and then reports normally', async () => {
  const { host, chains, prompt, stop } = heldChains('lock-wait', ['copilot']);
  const [{ caller, root, lock }] = chains;
  const skill = '/opt/peer/skills/successor/SKILL.md';
  for (const [eventName, input] of [
    ['userPromptSubmitted', prompt(caller.session)],
    ['agentStop', stop(caller.session, caller.log)],
  ]) {
    fs.writeFileSync(lock, 'another holder');
    const watcher = Object.assign(new EventEmitter(), { closed: false, close: () => (watcher.closed = true) });
    let changed;
    const lockWait = {
      watch(directory, onChange) {
        assert.equal(directory, root);
        changed = onChange;
        return watcher;
      },
      setTimer: () => 'timer',
      clearTimer: () => {},
      elapsedMs: () => 0,
    };
    const pending = hook('copilot', input, { host, skill, eventName, lockWait });
    assert.ok(pending instanceof Promise);
    assert.equal(typeof changed, 'function', `${eventName} must watch while the lock is held`);
    fs.unlinkSync(lock);
    changed('rename', path.basename(root));
    const output = await pending;
    if (eventName === 'agentStop') assert.deepEqual(output, {}, 'a stop that is not due stays quiet');
    else {
      assert.match(output.additionalContext, /1\/2 turns/);
      assert.doesNotMatch(output.additionalContext, /EEXIST|unverified/);
    }
    assert.equal(watcher.closed, true);
    assert.equal(fs.existsSync(lock), false);
  }
});

test('a Copilot hook reports a lock that stays held and leaves it, while explicit commands fail immediately and Claude waits briefly', async (t) => {
  const { host, chains, prompt } = heldChains('lock-held', ['copilot', 'claude']);
  const [copilot, claude] = chains;
  const skill = '/opt/peer/skills/successor/SKILL.md';
  const watcher = Object.assign(new EventEmitter(), { close() {} });
  let waitEnds;
  const pending = hook('copilot', prompt(copilot.caller.session), {
    host,
    skill,
    eventName: 'userPromptSubmitted',
    lockWait: { watch: () => watcher, setTimer: (end) => (waitEnds = end), clearTimer: () => {}, elapsedMs: () => 0 },
  });
  assert.equal(typeof waitEnds, 'function');
  waitEnds();
  const { additionalContext } = await pending;
  assert.match(additionalContext, /observation is unverified: .*\.lock: EEXIST; another state update may be active/);

  const watch = t.mock.method(fs, 'watch');
  assert.throws(() => update(copilot.root, copilot.caller, 'observe', {}, host), /EEXIST/);
  const input = {
    session_id: claude.caller.session,
    hook_event_name: 'UserPromptSubmit',
    transcript_path: claude.caller.log,
  };
  assert.equal(watch.mock.callCount(), 0);
  const other = await hook('claude', input, { host, skill });
  assert.match(other.hookSpecificOutput.additionalContext, /EEXIST/);
  assert.equal(watch.mock.callCount(), 1);
  for (const { lock } of chains) assert.equal(fs.readFileSync(lock, 'utf8'), 'another holder');
});

// The error is replaced in the process, so the result does not depend on the
// user's permissions or the platform.
test('a command and a hook that cannot create the chain lock report why, not a stale lock', async (t) => {
  const { host, chains, prompt } = heldChains('lock-uncreatable', ['copilot', 'claude']);
  const [copilot, claude] = chains;
  for (const { lock } of chains) fs.unlinkSync(lock);
  const run = (code, args, input) => {
    const preload = `import fs from 'node:fs';
const { openSync } = fs;
fs.openSync = (file, ...rest) => {
  if (String(file).endsWith('.lock')) throw Object.assign(new Error('controlled failure'), { code: '${code}' });
  return openSync(file, ...rest);
};
fs.watch = () => { throw new Error('only a held lock is watched'); };`;
    const child = ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, successorTool, ...args];
    return spawnSync(process.execPath, child, { env: host.env, encoding: 'utf8', input });
  };
  for (const code of ['EACCES', 'ENOENT']) {
    const reason = ({ lock }) =>
      `${lock}: could not create chain lock (${code}: controlled failure); resolve the error before retrying`;
    for (const chain of chains) {
      const { engine, session } = chain.caller;
      await t.test(`${engine} observe, ${code}`, () => {
        const args = ['observe', '--root', chain.root, '--engine', engine, '--session', session];
        const { status, stdout, stderr } = run(code, args);
        assert.deepEqual({ status, stdout }, { status: 1, stdout: '' });
        assert.ok(stderr.includes(reason(chain)), stderr);
        assert.doesNotMatch(stderr, /stale lock|another state update/);
      });
    }
    const claudeInput = { session_id: claude.caller.session, hook_event_name: 'UserPromptSubmit' };
    for (const [chain, input, event, context] of [
      [
        copilot,
        prompt(copilot.caller.session),
        ['--event', 'userPromptSubmitted'],
        (output) => output.additionalContext,
      ],
      [claude, claudeInput, [], (output) => output.hookSpecificOutput.additionalContext],
    ]) {
      const { engine } = chain.caller;
      await t.test(`${engine} hook, ${code}`, () => {
        const { status, stdout, stderr } = run(code, ['hook', '--engine', engine, ...event], JSON.stringify(input));
        assert.deepEqual({ status, stderr }, { status: 0, stderr: '' });
        const message = context(JSON.parse(stdout));
        assert.ok(message.includes(`Succession observation is unverified: ${reason(chain)}`), message);
        assert.doesNotMatch(message, /stale lock|another state update/);
      });
    }
  }
});

// The real watcher in a real hook process. The child says when it starts to
// watch, and only then is the lock released. Its clock stands still and its wait
// never runs out, so the machine's load cannot change the result. The system may
// not report the release itself, so further changes follow until the child ends.
test('a Copilot hook process outlasts a lock released while it watches', async () => {
  const { host, chains, prompt } = heldChains('lock-process', ['copilot']);
  const [{ caller, root, lock }] = chains;
  const preload = `import fs from 'node:fs';
const { watch } = fs;
fs.watch = (...args) => { const watcher = watch(...args); process.stderr.write('watching'); return watcher; };
performance.now = () => 0;
globalThis.setTimeout = () => undefined;`;
  const child = spawn(
    process.execPath,
    [
      '--import',
      `data:text/javascript,${encodeURIComponent(preload)}`,
      successorTool,
      ...['hook', '--engine', 'copilot', '--event', 'userPromptSubmitted'],
    ],
    { env: host.env },
  );
  const output = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr'])
    child[stream].setEncoding('utf8').on('data', (data) => (output[stream] += data));
  let changes;
  child.stderr.once('data', () => {
    fs.unlinkSync(lock);
    changes = setInterval(() => fs.writeFileSync(path.join(root, 'later-change'), ''), 50);
  });
  child.stdin.end(JSON.stringify(prompt(caller.session)));
  const [status] = await once(child, 'close');
  clearInterval(changes);
  assert.deepEqual({ status, stderr: output.stderr }, { status: 0, stderr: 'watching' });
  assert.match(JSON.parse(output.stdout).additionalContext, /1\/2 turns/);
  assert.equal(fs.existsSync(lock), false);
});

test('Copilot agentStop continues only when due or observation fails, staying quiet across non-due unverified stops', async () => {
  const sessionId = 'a1b2c3d4-5555-4666-8777-111122223333';
  const workDir = path.join(scratch, 'unverified-stop');
  const copilotHome = path.join(workDir, 'copilot-home');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const skill = '/opt/peer/skills/successor/SKILL.md';

  const logFile = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const startRecord = {
    type: 'session.start',
    id: 'evt-start-1',
    parentId: null,
    timestamp: '2026-12-22T10:00:00.000Z',
    data: { sessionId, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const idleMsg = (n, content) => ({
    type: 'user.message',
    id: `u-${n}`,
    parentId: n === 1 ? 'evt-start-1' : `u-${n - 1}`,
    timestamp: `2026-12-22T10:00:0${n}.000Z`,
    data: {
      content,
      transformedContent: content,
      messageId: `msg-${n}`,
      interactionId: `int-${n}`,
      delivery: 'idle',
    },
  });
  const unknownDeliveryMsg = {
    type: 'user.message',
    id: 'u-steer',
    parentId: 'u-1',
    timestamp: '2026-12-22T10:00:02.000Z',
    data: {
      content: 'Mid-turn steering input',
      transformedContent: 'Mid-turn steering input',
      messageId: 'msg-steer',
      interactionId: 'int-steer',
      delivery: 'mid_turn_unknown',
    },
  };

  // Establish 1 verified turn (1/2, not due), then append an unrecognized delivery so turns become unverified.
  fs.writeFileSync(logFile, lines([startRecord, idleMsg(1, 'First prompt')]));
  initialize({
    caller: { engine: 'copilot', session: sessionId, log: logFile },
    workspace,
    task: 'Copilot unverified stop test',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });
  fs.writeFileSync(logFile, lines([startRecord, idleMsg(1, 'First prompt'), unknownDeliveryMsg]));

  // Several consecutive non-due stops with stop_hook_active: false must all end quietly.
  for (let i = 1; i <= 3; i++) {
    const out = await hook(
      'copilot',
      {
        sessionId,
        timestamp: 100 + i,
        cwd: workspace,
        transcriptPath: logFile,
        stopReason: 'end_turn',
        stop_hook_active: false,
      },
      { host, skill, eventName: 'agentStop' },
    );
    assert.deepEqual(out, {}, `non-due unverified stop #${i} must stay quiet`);
  }

  // sessionStart and userPromptSubmitted still report the unverified turn state.
  const startOut = await hook(
    'copilot',
    { sessionId, timestamp: 110, cwd: workspace, source: 'resume', initialPrompt: 'Continue' },
    { host, skill, eventName: 'sessionStart' },
  );
  assert.match(startOut.additionalContext ?? '', /1\/2 established turns.*unverified/i);

  const promptOut = await hook(
    'copilot',
    { sessionId, timestamp: 111, cwd: workspace, prompt: 'Continue' },
    { host, skill, eventName: 'userPromptSubmitted' },
  );
  assert.match(promptOut.additionalContext ?? '', /1\/2 established turns.*unverified/i);

  // Active guard stays quiet when not due.
  assert.deepEqual(
    await hook(
      'copilot',
      {
        sessionId,
        timestamp: 112,
        cwd: workspace,
        transcriptPath: logFile,
        stopReason: 'end_turn',
        stop_hook_active: true,
      },
      { host, skill, eventName: 'agentStop' },
    ),
    {},
  );

  // Separate chain: establish 2/2 turns (due), then append an unrecognized delivery (due from established counts + unverified).
  const dueSessionId = 'a1b2c3d4-5555-4666-8777-444455556666';
  const dueLogFile = path.join(copilotHome, 'session-state', dueSessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(dueLogFile), { recursive: true });
  const dueStart = {
    ...startRecord,
    data: { ...startRecord.data, sessionId: dueSessionId },
  };
  fs.writeFileSync(dueLogFile, lines([dueStart, idleMsg(1, 'First prompt'), idleMsg(2, 'Second prompt')]));
  initialize({
    caller: { engine: 'copilot', session: dueSessionId, log: dueLogFile },
    workspace,
    task: 'Copilot due unverified stop test',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });
  fs.writeFileSync(
    dueLogFile,
    lines([dueStart, idleMsg(1, 'First prompt'), idleMsg(2, 'Second prompt'), unknownDeliveryMsg]),
  );
  const dueUnverifiedStop = await hook(
    'copilot',
    {
      sessionId: dueSessionId,
      timestamp: 120,
      cwd: workspace,
      transcriptPath: dueLogFile,
      stopReason: 'end_turn',
      stop_hook_active: false,
    },
    { host, skill, eventName: 'agentStop' },
  );
  assert.equal(dueUnverifiedStop.decision, 'block');
  assert.match(dueUnverifiedStop.reason, /due from established counts/);

  assert.deepEqual(
    await hook(
      'copilot',
      {
        sessionId: dueSessionId,
        timestamp: 121,
        cwd: workspace,
        transcriptPath: dueLogFile,
        stopReason: 'end_turn',
        stop_hook_active: true,
      },
      { host, skill, eventName: 'agentStop' },
    ),
    {},
  );

  // Failed observation on agentStop still blocks once when stop_hook_active is false, and stays quiet when true.
  fs.writeFileSync(logFile, `${JSON.stringify(startRecord)}\n{"broken":\n`);
  const failedObsStop = await hook(
    'copilot',
    {
      sessionId,
      timestamp: 130,
      cwd: workspace,
      transcriptPath: logFile,
      stopReason: 'end_turn',
      stop_hook_active: false,
    },
    { host, skill, eventName: 'agentStop' },
  );
  assert.equal(failedObsStop.decision, 'block');
  assert.match(failedObsStop.reason, /Succession observation is unverified/);

  assert.deepEqual(
    await hook(
      'copilot',
      {
        sessionId,
        timestamp: 131,
        cwd: workspace,
        transcriptPath: logFile,
        stopReason: 'end_turn',
        stop_hook_active: true,
      },
      { host, skill, eventName: 'agentStop' },
    ),
    {},
  );
});

test('Copilot agentStop blocks when due after an exact empty root memory record precedes prompts', async () => {
  const sessionId = 'b2c3d4e5-6666-4777-8888-222233334444';
  const workDir = path.join(scratch, 'memory-due-stop');
  const copilotHome = path.join(workDir, 'copilot-home');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const skill = '/opt/peer/skills/successor/SKILL.md';
  const logFile = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const startRecord = {
    type: 'session.start',
    id: 'evt-start-1',
    parentId: null,
    timestamp: '2026-12-23T01:10:00.000Z',
    data: { sessionId, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const emptyMemoryRecord = {
    type: 'user.message',
    id: 'evt-mem-1',
    parentId: 'evt-start-1',
    timestamp: '2026-12-23T01:10:01.000Z',
    data: { content: '', source: 'memory' },
  };
  const idleMsg = (n, content) => ({
    type: 'user.message',
    id: `u-${n}`,
    parentId: n === 1 ? 'evt-mem-1' : `u-${n - 1}`,
    timestamp: `2026-12-23T01:10:0${n + 1}.000Z`,
    data: {
      content,
      transformedContent: content,
      messageId: `msg-${n}`,
      interactionId: `int-${n}`,
      delivery: 'idle',
    },
  });

  fs.writeFileSync(logFile, lines([startRecord, emptyMemoryRecord, idleMsg(1, 'First prompt')]));
  initialize({
    caller: { engine: 'copilot', session: sessionId, log: logFile },
    workspace,
    task: 'Copilot memory due stop test',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });

  // Reaching turn 2/2 after the exact empty memory record must trigger due agentStop continuation.
  fs.writeFileSync(
    logFile,
    lines([startRecord, emptyMemoryRecord, idleMsg(1, 'First prompt'), idleMsg(2, 'Second prompt')]),
  );
  const dueStop = await hook(
    'copilot',
    {
      sessionId,
      timestamp: 200,
      cwd: workspace,
      transcriptPath: logFile,
      stopReason: 'end_turn',
      stop_hook_active: false,
    },
    { host, skill, eventName: 'agentStop' },
  );
  assert.equal(dueStop.decision, 'block');
  assert.match(dueStop.reason, /2\/2 turns/);
  assert.match(dueStop.reason, /Succession is due/);

  assert.deepEqual(
    await hook(
      'copilot',
      {
        sessionId,
        timestamp: 201,
        cwd: workspace,
        transcriptPath: logFile,
        stopReason: 'end_turn',
        stop_hook_active: true,
      },
      { host, skill, eventName: 'agentStop' },
    ),
    {},
  );
});

test('Copilot hook command refuses ambiguous input before it can change a decision or the counts', async (t) => {
  const workDir = path.join(scratch, 'ambiguous-input');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const workspace = path.join(workDir, 'workspace');
  for (const dir of [home, workspace]) fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const host = { platform: process.platform, home, env };
  const run = (engine, input, ...event) =>
    spawnSync(process.execPath, [successorTool, 'hook', '--engine', engine, ...event], {
      input,
      env,
      encoding: 'utf8',
    });

  // Register each session after one prompt with a limit of two turns.
  const register = (sessionId, prompts) => {
    const log = writeCopilotLog(copilotHome, sessionId, ['First prompt']);
    const caller = { engine: 'copilot', session: sessionId, log };
    const chain = initialize({ caller, workspace, task: 'Ambiguous input', storage: 'external', turns: 2, host });
    writeCopilotLog(copilotHome, sessionId, prompts);
    const counts = path.join(chain.root, 'counts.json');
    return { sessionId, log, counts: () => fs.readFileSync(counts, 'utf8') };
  };
  const calm = register('c0c0c0c0-1111-4222-8333-000000000001', ['First prompt']);
  const due = register('c0c0c0c0-1111-4222-8333-000000000002', ['First prompt', 'Second prompt']);
  const other = 'c0c0c0c0-1111-4222-8333-00000000ffff';

  const stop = ({ sessionId, log }, active = false) =>
    JSON.stringify({
      sessionId,
      timestamp: 1,
      cwd: workspace,
      transcriptPath: log,
      stopReason: 'end_turn',
      stop_hook_active: active,
    });
  const prompt = ({ sessionId }) => JSON.stringify({ sessionId, timestamp: 1, cwd: workspace, prompt: 'Next' });
  const edit = (text, from, to) => {
    assert.ok(text.includes(from), from);
    return text.replace(from, () => to);
  };
  const damaged = (text, after) => {
    const at = text.indexOf(after) + after.length;
    assert.ok(at >= after.length, after);
    return Buffer.concat([Buffer.from(text.slice(0, at)), Buffer.from([0xff]), Buffer.from(text.slice(at))]);
  };

  const active = '"stop_hook_active":false';
  const id = `"sessionId":"${due.sessionId}"`;
  const repeats = /Copilot hook input repeats a JSON member/;
  const notUtf8 = /Copilot hook input is not valid UTF-8/;
  for (const [label, event, input, reason] of [
    ['active stop last', 'agentStop', edit(stop(due), active, `${active},"stop_hook_active":true`), repeats],
    ['active stop first', 'agentStop', edit(stop(due), active, `"stop_hook_active":true,${active}`), repeats],
    ['escaped name', 'agentStop', edit(stop(due), active, String.raw`"stop_hook\u005factive":true,${active}`), repeats],
    ['other session last', 'agentStop', edit(stop(due), id, `${id},"sessionId":"${other}"`), repeats],
    ['other session first', 'agentStop', edit(stop(due), id, `"sessionId":"${other}",${id}`), repeats],
    ['agent', 'userPromptSubmitted', edit(prompt(due), id, `${id},"agentId":"a","agentId":""`), repeats],
    ['nested', 'userPromptSubmitted', edit(prompt(due), id, `${id},"extra":[{"a":1,"a":2}]`), repeats],
    ['prompt byte', 'userPromptSubmitted', damaged(prompt(due), '"prompt":"'), notUtf8],
    ['transcript byte, calm session', 'agentStop', damaged(stop(calm), '"transcriptPath":"'), notUtf8],
  ]) {
    await t.test(label, () => {
      const before = [calm.counts(), due.counts()];
      const { status, stdout, stderr } = run('copilot', input, '--event', event);
      assert.notEqual(status, 0, `accepted: ${stdout}`);
      assert.equal(stdout, '');
      assert.match(stderr, reason);
      assert.deepEqual([calm.counts(), due.counts()], before);
    });
  }

  const accepted = (result) => {
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  await t.test('valid input is still acted on', () => {
    const before = due.counts();
    assert.deepEqual(accepted(run('copilot', stop(calm), '--event', 'agentStop')), {});
    assert.deepEqual(accepted(run('copilot', stop(due, true), '--event', 'agentStop')), {});
    const blocked = accepted(run('copilot', stop(due), '--event', 'agentStop'));
    assert.equal(blocked.decision, 'block');
    assert.match(blocked.reason, /2\/2 turns/);
    assert.notEqual(due.counts(), before, 'an accepted event observes the new turn');
  });
  await t.test('other engines keep their parsing', () => {
    for (const engine of ['claude', 'codex']) {
      const event = JSON.stringify({ session_id: other, hook_event_name: 'UserPromptSubmit', prompt: 'x' });
      assert.deepEqual(accepted(run(engine, damaged(event, '"prompt":"'))), {}, engine);
      assert.deepEqual(accepted(run(engine, edit(event, '"prompt"', '"prompt":"y","prompt"'))), {}, engine);
    }
    const event = JSON.stringify({
      conversationId: other,
      rootConversationId: other,
      hookEventName: 'SessionStart',
      note: 'x',
    });
    assert.deepEqual(accepted(run('antigravity', damaged(event, '"note":"'))), {});
    assert.deepEqual(accepted(run('antigravity', edit(event, '"note"', '"note":"y","note"'))), {});
  });
});

test('Copilot hooks match a session ID exactly, so another case of a registered ID gets no reminder', async () => {
  const workDir = path.join(scratch, 'exact-lookup');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const workspace = path.join(workDir, 'workspace');
  for (const dir of [home, workspace]) fs.mkdirSync(dir, { recursive: true });
  const sessionId = 'ab12cd34-5678-49ab-8cde-0123456789ab';
  const log = writeCopilotLog(copilotHome, sessionId, ['First prompt']);
  const host = { platform: process.platform, home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome } };
  const caller = { engine: 'copilot', session: sessionId, log };
  initialize({ caller, workspace, task: 'Exact lookup', storage: 'external', turns: 2, host });
  const remind = async (session) =>
    await hook(
      'copilot',
      { sessionId: session, timestamp: 1, cwd: workspace, prompt: 'First prompt' },
      { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
    );
  assert.match((await remind(sessionId)).additionalContext, /1\/2 turns/);

  // A case-insensitive disk finds the pointer, which then names a different ID;
  // a case-sensitive disk finds none. Nothing else is an exact match.
  let output;
  try {
    output = await remind(sessionId.toUpperCase());
  } catch (error) {
    assert.match(error.message, /invalid session pointer/);
    return;
  }
  assert.deepEqual(output, {});
});

// One registered Copilot chain whose hooks can be made to wait for its lock.
function copilotWaitFixture(label, { prompts = ['First prompt'], turns = 2 } = {}) {
  const workDir = path.join(scratch, label);
  const copilotHome = path.join(workDir, 'copilot-home');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const session = crypto.randomUUID();
  const log = writeCopilotLog(copilotHome, session, prompts);
  const caller = { engine: 'copilot', session, log };
  const chain = initialize({
    caller,
    workspace,
    task: `Wait ${label}`,
    storage: 'external',
    compactions: 3,
    turns,
    host,
  });
  const lock = path.join(chain.root, '.lock');
  const skill = '/opt/peer/skills/successor/SKILL.md';
  const eventInput = (eventName, { stopHookActive = false, transcriptPath = log } = {}) => {
    if (eventName === 'sessionStart') return { sessionId: session, timestamp: 10, cwd: workspace, source: 'new' };
    if (eventName === 'userPromptSubmitted')
      return { sessionId: session, timestamp: 11, cwd: workspace, prompt: prompts[0] };
    return {
      sessionId: session,
      timestamp: 12,
      cwd: workspace,
      transcriptPath,
      stopReason: 'end_turn',
      stop_hook_active: stopHookActive,
    };
  };
  const applyTransition = (transition) => {
    if (transition === 'disable' || transition === 'complete') {
      update(chain.root, caller, transition, {}, host);
      return;
    }
    update(chain.root, caller, 'capture', { fromLine: 1, scope: 'All prompts' }, host);
    fs.writeFileSync(path.join(chain.root, 'continuation.md'), '# Continuation\nCarry on.\n');
    const prepared = update(chain.root, caller, 'prepare', {}, host);
    if (transition === 'prepare') return;
    const nonce = prepared.transfer.nonce;
    update(chain.root, caller, 'yield', { nonce }, host);
    const succSession = crypto.randomUUID();
    const succLog = writeCopilotLog(copilotHome, succSession, ['Successor prompt']);
    const succ = { engine: 'copilot', session: succSession, log: succLog };
    fs.writeFileSync(
      path.join(path.dirname(prepared.transfer.handoff), 'confirmation.md'),
      `Confirmed ${prepared.transfer.instructions.sha256}.\n`,
    );
    update(chain.root, succ, 'accept', { nonce }, host);
    update(chain.root, caller, 'retire', { nonce, retiredTitle: report(readChain(chain.root)).titles.retired }, host);
  };
  // Start a hook while another holder has the lock, and return what ends its wait.
  const startWaiting = (eventName, options) => {
    fs.writeFileSync(lock, 'other-holder');
    const watcher = Object.assign(new EventEmitter(), { closed: false, close: () => (watcher.closed = true) });
    let changed;
    let waitEnds;
    const pending = hook('copilot', eventInput(eventName, options), {
      host,
      skill,
      eventName,
      lockWait: {
        watch(_directory, onChange) {
          changed = onChange;
          return watcher;
        },
        setTimer: (end) => (waitEnds = end),
        clearTimer() {},
        elapsedMs: () => 0,
      },
    });
    assert.equal(typeof changed, 'function', 'the hook watches while the lock is held');
    assert.equal(typeof waitEnds, 'function');
    return { pending, watcher, waitEnds, lockChanged: () => changed('rename', path.basename(chain.root)) };
  };
  return { host, workspace, caller, chain, lock, skill, eventInput, startWaiting, applyTransition };
}

test('Copilot hooks re-evaluate chain state after lock contention across all 24 lifecycle transitions', async (t) => {
  const transitions = ['disable', 'complete', 'prepare', 'retire'];
  const events = ['sessionStart', 'userPromptSubmitted', 'agentStop'];
  const lockOutcomes = ['acquired', 'refused'];

  for (const transition of transitions) {
    for (const eventName of events) {
      for (const lockOutcome of lockOutcomes) {
        await t.test(`${transition} / ${eventName} / ${lockOutcome}`, async () => {
          const fx = copilotWaitFixture(`wait-${transition}-${eventName}-${lockOutcome}`);
          const { pending, watcher, waitEnds, lockChanged } = fx.startWaiting(eventName);

          // Transition chain while hook is waiting for the lock.
          fs.unlinkSync(fx.lock);
          fx.applyTransition(transition);

          if (lockOutcome === 'acquired') {
            lockChanged();
          } else {
            fs.writeFileSync(fx.lock, 'still-held');
            waitEnds();
          }

          const output = await pending;
          assert.equal(watcher.closed, true);
          if (lockOutcome === 'refused') assert.equal(fs.readFileSync(fx.lock, 'utf8'), 'still-held');

          if (transition === 'disable' || transition === 'complete') {
            assert.deepEqual(output, {});
          } else if (transition === 'prepare') {
            if (eventName === 'agentStop') assert.deepEqual(output, {});
            else {
              assert.match(output.additionalContext, /Succession transfer .* is prepared/);
              assert.doesNotMatch(output.additionalContext, /observation is unverified|EEXIST/);
            }
          } else if (transition === 'retire') {
            if (eventName === 'agentStop') assert.deepEqual(output, {});
            else {
              assert.match(output.additionalContext, /This session is retired from succession chain/);
              assert.doesNotMatch(output.additionalContext, /observation is unverified|EEXIST/);
            }
          }
        });
      }
    }
  }
});

test('Copilot hooks preserve first error or honor recovered state on unreadable state after lock wait', async (t) => {
  // (a) Lock refused + state stays unreadable -> first error (EEXIST) survives; agentStop respects stop_hook_active.
  await t.test('refused + unreadable stays unreadable keeps EEXIST', async () => {
    const fx = copilotWaitFixture('wait-refused-unreadable');
    const statePath = path.join(fx.chain.root, 'state.json');
    for (const [eventName, stopHookActive] of [
      ['userPromptSubmitted', false],
      ['agentStop', false],
      ['agentStop', true],
    ]) {
      const saved = fs.readFileSync(statePath, 'utf8');
      const { pending, waitEnds } = fx.startWaiting(eventName, { stopHookActive });
      fs.writeFileSync(statePath, '{corrupt');
      waitEnds();
      const output = await pending;
      fs.writeFileSync(statePath, saved);
      fs.unlinkSync(fx.lock);
      if (eventName === 'userPromptSubmitted') {
        assert.match(output.additionalContext, /observation is unverified: .*EEXIST/);
      } else if (!stopHookActive) {
        assert.equal(output.decision, 'block');
        assert.match(output.reason, /observation is unverified: .*EEXIST/);
      } else {
        assert.deepEqual(output, {});
      }
    }
  });

  // (b) Lock acquired + locked read fails and stays unreadable -> first read error survives.
  await t.test('acquired + unreadable stays unreadable keeps first read error', async () => {
    const fx = copilotWaitFixture('wait-acquired-unreadable');
    const statePath = path.join(fx.chain.root, 'state.json');
    const { pending, lockChanged } = fx.startWaiting('agentStop');
    fs.writeFileSync(statePath, '{corrupt');
    fs.unlinkSync(fx.lock);
    lockChanged();
    const output = await pending;
    assert.equal(output.decision, 'block');
    assert.match(output.reason, /observation is unverified: cannot read .*state\.json/);
  });

  // (c) Locked read fails, then unlocked reread sees disabled -> honors disabled ({}).
  await t.test('acquired + locked read fails then unlocked reread sees disabled', async (st) => {
    const fx = copilotWaitFixture('wait-acquired-recover-disabled');
    const statePath = path.join(fx.chain.root, 'state.json');
    const { pending, lockChanged } = fx.startWaiting('agentStop');
    fs.unlinkSync(fx.lock);
    fx.applyTransition('disable');
    const realRead = fs.readFileSync;
    let stateReadsAfterLock = 0;
    st.mock.method(fs, 'readFileSync', (file, ...rest) => {
      if (String(file) === statePath) {
        stateReadsAfterLock += 1;
        if (stateReadsAfterLock === 1) throw new Error('simulated transient locked read fault');
      }
      return realRead(file, ...rest);
    });
    lockChanged();
    const output = await pending;
    assert.deepEqual(output, {});
    assert.equal(stateReadsAfterLock, 2);
  });

  // (d) Locked read fails, then unlocked reread sees still-active (even with missing transcript) -> first error survives.
  await t.test('acquired + locked read fails then unlocked reread sees active keeps first error', async (st) => {
    const fx = copilotWaitFixture('wait-acquired-recover-active');
    const statePath = path.join(fx.chain.root, 'state.json');
    const { pending, lockChanged } = fx.startWaiting('agentStop');
    fs.unlinkSync(fx.lock);
    fs.unlinkSync(fx.caller.log);
    const realRead = fs.readFileSync;
    let stateReadsAfterLock = 0;
    st.mock.method(fs, 'readFileSync', (file, ...rest) => {
      if (String(file) === statePath) {
        stateReadsAfterLock += 1;
        if (stateReadsAfterLock === 1) throw new Error('simulated locked read fault');
      }
      return realRead(file, ...rest);
    });
    lockChanged();
    const output = await pending;
    assert.equal(output.decision, 'block');
    assert.match(output.reason, /observation is unverified: .*simulated locked read fault/);
    assert.equal(stateReadsAfterLock, 2);
  });

  // (e) Lock refused while transcript also became unreadable during wait -> first error (EEXIST) survives.
  await t.test('refused + active + transcript removed during wait keeps EEXIST', async () => {
    const fx = copilotWaitFixture('wait-refused-active-missing-log');
    const { pending, waitEnds } = fx.startWaiting('agentStop');
    fs.unlinkSync(fx.caller.log);
    waitEnds();
    const output = await pending;
    fs.unlinkSync(fx.lock);
    assert.equal(output.decision, 'block');
    assert.match(output.reason, /observation is unverified: .*EEXIST/);
  });

  // (f) Controls: pre-wait transcript mismatch does not wait or reread; active observation failure and due stop after wait work.
  await t.test(
    'controls: pre-wait transcript mismatch, active observation failure, and due stop after wait',
    async (st) => {
      // Pre-wait transcript mismatch reports immediately without watching .lock or rereading state.json.
      {
        const fx = copilotWaitFixture('wait-control-mismatch');
        const statePath = path.join(fx.chain.root, 'state.json');
        const otherLog = path.join(fx.workspace, 'other.jsonl');
        fs.writeFileSync(otherLog, '{}\n');
        fs.writeFileSync(fx.lock, 'held');
        let watched = false;
        const realRead = fs.readFileSync;
        let stateReads = 0;
        st.mock.method(fs, 'readFileSync', (file, ...rest) => {
          if (String(file) === statePath) stateReads += 1;
          return realRead(file, ...rest);
        });
        const output = await hook('copilot', fx.eventInput('agentStop', { transcriptPath: otherLog }), {
          host: fx.host,
          skill: fx.skill,
          eventName: 'agentStop',
          lockWait: {
            watch() {
              watched = true;
              return Object.assign(new EventEmitter(), { close() {} });
            },
          },
        });
        assert.equal(watched, false);
        assert.equal(stateReads, 1, 'only the initial lookup reads state.json on pre-wait mismatch');
        assert.equal(output.decision, 'block');
        assert.match(output.reason, /hook transcript differs from the recorded session log/);
        fs.unlinkSync(fx.lock);
      }

      // Genuine active observation failure after wait reports log error.
      {
        const fx = copilotWaitFixture('wait-control-obs-fail');
        const { pending, lockChanged } = fx.startWaiting('userPromptSubmitted');
        fs.writeFileSync(fx.caller.log, '{broken-json\n');
        fs.unlinkSync(fx.lock);
        lockChanged();
        const output = await pending;
        assert.match(output.additionalContext, /observation is unverified:/);
        assert.doesNotMatch(output.additionalContext, /EEXIST|cannot read .*state\.json/);
      }

      // Due stop after wait blocks when stop_hook_active is false, quiet when true.
      {
        const fx = copilotWaitFixture('wait-control-due-stop', { prompts: ['One', 'Two'], turns: 2 });
        for (const stopHookActive of [false, true]) {
          const { pending, lockChanged } = fx.startWaiting('agentStop', { stopHookActive });
          fs.unlinkSync(fx.lock);
          lockChanged();
          const output = await pending;
          if (!stopHookActive) {
            assert.equal(output.decision, 'block');
            assert.match(output.reason, /Succession is due/);
          } else {
            assert.deepEqual(output, {});
          }
        }
      }
    },
  );
});
