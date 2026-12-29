// Copilot reminders report completed manual and threshold compactions and disclose
// when an unobserved compaction trigger leaves compaction counts unestablished.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { hook, initialize } from '../lib/successor.mjs';

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-copilot-reminder-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('Copilot reminders report evidenced manual compactions and disclose unobserved triggers as not established', async () => {
  const session = 'c3d1e5f7-2a4b-4c6d-8e0f-1a2b3c4d5e6f';
  const home = path.join(scratch, 'home');
  const copilotHome = path.join(scratch, 'copilot-home');
  const workspace = path.join(scratch, 'workspace');
  const log = path.join(copilotHome, 'session-state', session, 'events.jsonl');
  for (const dir of [home, workspace, path.dirname(log)]) fs.mkdirSync(dir, { recursive: true });
  const baseRecords = [
    {
      type: 'session.start',
      id: 'start',
      parentId: null,
      data: { sessionId: session, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
    },
    {
      type: 'user.message',
      id: 'u1',
      parentId: 'start',
      data: { content: 'Task', transformedContent: 'Task', messageId: 'm1', interactionId: 'i1', delivery: 'idle' },
    },
    {
      type: 'session.compaction_complete',
      id: 'c1',
      parentId: 'u1',
      data: {
        success: true,
        outcome: 'applied',
        compactionAttemptId: 'att-1',
        trigger: 'manual',
        execution: 'direct',
      },
    },
  ];
  fs.writeFileSync(log, `${baseRecords.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  initialize({
    caller: { engine: 'copilot', session, log },
    workspace,
    task: 'Copilot reminder',
    storage: 'external',
    compactions: 3,
    turns: 5,
    host,
  });
  const { additionalContext } = await hook(
    'copilot',
    { sessionId: session, timestamp: 1, cwd: workspace, prompt: 'Task' },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
  );
  assert.match(additionalContext, /1\/3 compactions/);
  assert.match(additionalContext, /1\/5 turns/);

  // An unobserved compaction trigger marks compactions not established instead of counting it silently.
  const autoRecords = [
    ...baseRecords,
    {
      type: 'session.compaction_complete',
      id: 'c2',
      parentId: 'c1',
      data: {
        success: true,
        outcome: 'applied',
        compactionAttemptId: 'att-2',
        trigger: 'auto',
      },
    },
  ];
  fs.writeFileSync(log, `${autoRecords.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const { additionalContext: unestablished } = await hook(
    'copilot',
    { sessionId: session, timestamp: 2, cwd: workspace, prompt: 'Task 2' },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
  );
  assert.match(unestablished, /1\/3 established compactions/);
  assert.match(unestablished, /compactions not established/i);
  assert.match(unestablished, /unobserved trigger "auto"/);
});

test('Copilot start and prompt reminders say when turn counting has stopped and that a handoff can be requested', async () => {
  const session = 'd4e2f6a8-3b5c-4d7e-9f1a-2b3c4d5e6f70';
  const base = path.join(scratch, 'stopped-counting');
  const home = path.join(base, 'home');
  const copilotHome = path.join(base, 'copilot-home');
  const workspace = path.join(base, 'workspace');
  const log = path.join(copilotHome, 'session-state', session, 'events.jsonl');
  for (const dir of [home, workspace, path.dirname(log)]) fs.mkdirSync(dir, { recursive: true });
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    data: { sessionId: session, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const prompt = (n, delivery = 'idle') => ({
    type: 'user.message',
    id: `u${n}`,
    parentId: 'start',
    data: { content: `Prompt ${n}`, messageId: `m${n}`, interactionId: `i${n}`, delivery },
  });
  const writeLog = (...records) =>
    fs.writeFileSync(log, `${[start, ...records].map((r) => JSON.stringify(r)).join('\n')}\n`);
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const remind = async (eventName, extra) =>
    (
      await hook(
        'copilot',
        { sessionId: session, timestamp: 1, cwd: workspace, ...extra },
        { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName },
      )
    ).additionalContext;
  const events = [
    ['sessionStart', { source: 'resume' }],
    ['userPromptSubmitted', { prompt: 'Next' }],
  ];
  const stopped = /new turns are not being counted/i;

  writeLog(prompt(1));
  initialize({
    caller: { engine: 'copilot', session, log },
    workspace,
    task: 'Copilot stopped counting',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });
  for (const [eventName, extra] of events) assert.doesNotMatch(await remind(eventName, extra), stopped, eventName);

  // An unfamiliar delivery stops counting while succession is not due.
  writeLog(prompt(1), prompt(2, 'unfamiliar'));
  for (const [eventName, extra] of events) {
    const reminder = await remind(eventName, extra);
    assert.match(reminder, stopped, eventName);
    assert.match(reminder, /turn limit will not trigger/i, eventName);
    assert.match(reminder, /user can request a handoff/i, eventName);
    assert.match(reminder, /establishes no due status and authorizes no transfer/, eventName);
    assert.match(reminder, /Run the helper observe check in this session before task work/, eventName);
    assert.doesNotMatch(reminder, /Succession is due/, eventName);
  }

  // Once established counts make succession due, that instruction stands alone.
  writeLog(prompt(1), prompt(3));
  assert.match(await remind(...events[1]), /Succession is due/);
  writeLog(prompt(1), prompt(3), prompt(2, 'unfamiliar'));
  for (const [eventName, extra] of events) {
    const reminder = await remind(eventName, extra);
    assert.match(reminder, /Succession is due from established counts/, eventName);
    assert.doesNotMatch(reminder, /will not trigger/, eventName);
  }
});

test('Copilot start and prompt reminders warn about uncounted compactions, alone or with uncounted turns, until succession is due', async () => {
  const session = 'e5f3a7b9-4c6d-4e8f-8a2b-3c4d5e6f7081';
  const base = path.join(scratch, 'uncounted-compactions');
  const home = path.join(base, 'home');
  const copilotHome = path.join(base, 'copilot-home');
  const workspace = path.join(base, 'workspace');
  const log = path.join(copilotHome, 'session-state', session, 'events.jsonl');
  for (const dir of [home, workspace, path.dirname(log)]) fs.mkdirSync(dir, { recursive: true });
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    data: { sessionId: session, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const prompt = (n, delivery = 'idle') => ({
    type: 'user.message',
    id: `u${n}`,
    parentId: 'start',
    data: { content: `Prompt ${n}`, messageId: `m${n}`, interactionId: `i${n}`, delivery },
  });
  // The `auto` trigger is synthetic: no real log has shown it.
  const compaction = (n, trigger) => ({
    type: 'session.compaction_complete',
    id: `c${n}`,
    parentId: 'start',
    data: { success: true, outcome: 'applied', compactionAttemptId: `att-${n}`, trigger },
  });
  const writeLog = (...records) =>
    fs.writeFileSync(log, `${[start, ...records].map((r) => JSON.stringify(r)).join('\n')}\n`);
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const deliver = async (eventName, extra) =>
    await hook(
      'copilot',
      { sessionId: session, timestamp: 1, cwd: workspace, ...extra },
      { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName },
    );
  const events = [
    ['sessionStart', { source: 'resume' }],
    ['userPromptSubmitted', { prompt: 'Next' }],
  ];
  const stop = ['agentStop', { stopReason: 'end_turn', stop_hook_active: false }];
  const turnsOnly =
    'New turns are not being counted, so the turn limit will not trigger for the rest of this session; the user can request a handoff. ';
  const compactionsOnly =
    'Some compactions are not being counted, so the compaction limit may not trigger; the user can request a handoff. ';
  const both =
    'New turns are not being counted, so the turn limit will not trigger for the rest of this session. ' +
    'Some compactions are not being counted, so the compaction limit may not trigger. The user can request a handoff. ';
  const assertNotDue = async (warning, label) => {
    for (const [eventName, extra] of events) {
      const reminder = (await deliver(eventName, extra)).additionalContext;
      if (warning === null)
        assert.doesNotMatch(reminder, /not being counted|request a handoff/, `${label} ${eventName}`);
      else {
        assert.ok(reminder.includes(warning), `${label} ${eventName}: ${reminder}`);
        assert.equal(reminder.match(/not being counted/g).length, warning === both ? 2 : 1, `${label} ${eventName}`);
        assert.equal(reminder.match(/request a handoff/g).length, 1, `${label} ${eventName} offers one handoff`);
      }
      assert.doesNotMatch(reminder, /while this lasts|Succession is due/, `${label} ${eventName}`);
      assert.match(reminder, /Run the helper observe check in this session before task work/, `${label} ${eventName}`);
    }
    // Neither warning costs a model step at a stop.
    assert.deepEqual(await deliver(...stop), {}, `${label} agentStop`);
  };

  writeLog(prompt(1));
  initialize({
    caller: { engine: 'copilot', session, log },
    workspace,
    task: 'Copilot uncounted compactions',
    storage: 'external',
    compactions: 2,
    turns: 5,
    host,
  });
  await assertNotDue(null, 'everything counted');
  writeLog(prompt(1), prompt(2, 'unfamiliar'));
  await assertNotDue(turnsOnly, 'turns uncounted');
  writeLog(prompt(1), compaction(1, 'auto'));
  await assertNotDue(compactionsOnly, 'compactions uncounted');
  writeLog(prompt(1), compaction(1, 'auto'), prompt(2, 'unfamiliar'));
  await assertNotDue(both, 'both uncounted');

  // Later manual compactions still count, so the compaction limit can still make succession due.
  writeLog(prompt(1), compaction(1, 'auto'), compaction(2, 'manual'));
  await assertNotDue(compactionsOnly, 'one manual compaction counted');
  for (const [label, ...extra] of [['compactions uncounted'], ['both uncounted', prompt(2, 'unfamiliar')]]) {
    writeLog(prompt(1), compaction(1, 'auto'), compaction(2, 'manual'), compaction(3, 'manual'), ...extra);
    for (const [eventName, input] of events) {
      const reminder = (await deliver(eventName, input)).additionalContext;
      assert.match(reminder, /2\/2 established compactions/, `due, ${label} ${eventName}`);
      assert.match(reminder, /Succession is due/, `due, ${label} ${eventName}`);
      assert.doesNotMatch(reminder, /not being counted|request a handoff/, `due, ${label} ${eventName}`);
    }
    assert.equal((await deliver(...stop)).decision, 'block', `due, ${label} agentStop`);
  }
});

test('Copilot reminders count manual and threshold compactions together, warn only for other triggers and reach the limit', async () => {
  const session = '7c1d2e3f-4a5b-4c6d-8e7f-8a9b0c1d2e3f';
  const base = path.join(scratch, 'mixed-triggers');
  const home = path.join(base, 'home');
  const copilotHome = path.join(base, 'copilot-home');
  const workspace = path.join(base, 'workspace');
  const log = path.join(copilotHome, 'session-state', session, 'events.jsonl');
  for (const dir of [home, workspace, path.dirname(log)]) fs.mkdirSync(dir, { recursive: true });
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    data: { sessionId: session, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const prompt = {
    type: 'user.message',
    id: 'u1',
    parentId: 'start',
    data: { content: 'Task', messageId: 'm1', interactionId: 'i1', delivery: 'idle' },
  };
  const compaction = (n, trigger, id = `c${n}`) => ({
    type: 'session.compaction_complete',
    id,
    parentId: 'u1',
    data: { success: true, outcome: 'applied', compactionAttemptId: `att-${n}`, trigger },
  });
  const writeLog = (...records) =>
    fs.writeFileSync(log, `${[start, prompt, ...records].map((r) => JSON.stringify(r)).join('\n')}\n`);
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const deliver = async (eventName, extra) =>
    await hook(
      'copilot',
      { sessionId: session, timestamp: 1, cwd: workspace, ...extra },
      { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName },
    );
  const events = [
    ['sessionStart', { source: 'resume' }],
    ['userPromptSubmitted', { prompt: 'Next' }],
  ];
  const stop = ['agentStop', { stopReason: 'end_turn', stop_hook_active: false }];

  writeLog();
  initialize({
    caller: { engine: 'copilot', session, log },
    workspace,
    task: 'Copilot mixed compaction triggers',
    storage: 'external',
    compactions: 3,
    turns: 5,
    host,
  });

  // A replayed completion adds nothing, so two attempts stay below the limit of three.
  const mixed = [compaction(1, 'manual'), compaction(2, 'threshold'), compaction(2, 'threshold', 'c2-replay')];
  writeLog(...mixed);
  for (const [eventName, extra] of events) {
    const reminder = (await deliver(eventName, extra)).additionalContext;
    assert.match(reminder, /2\/3 compactions/, eventName);
    assert.doesNotMatch(reminder, /not established|not being counted|Succession is due/, eventName);
  }
  assert.deepEqual(await deliver(...stop), {});

  // An unobserved trigger warns without disturbing either counted kind.
  writeLog(...mixed, compaction(3, 'auto'));
  for (const [eventName, extra] of events) {
    const reminder = (await deliver(eventName, extra)).additionalContext;
    assert.match(reminder, /2\/3 established compactions .*unobserved trigger "auto"/, eventName);
    assert.match(reminder, /Some compactions are not being counted/, eventName);
    assert.doesNotMatch(reminder, /Succession is due/, eventName);
  }
  assert.deepEqual(await deliver(...stop), {});

  // A further threshold completion reaches the limit.
  writeLog(...mixed, compaction(3, 'auto'), compaction(4, 'threshold'));
  for (const [eventName, extra] of events) {
    const reminder = (await deliver(eventName, extra)).additionalContext;
    assert.match(reminder, /3\/3 established compactions/, eventName);
    assert.match(reminder, /Succession is due/, eventName);
    assert.doesNotMatch(reminder, /not being counted/, eventName);
  }
  assert.equal((await deliver(...stop)).decision, 'block');
});

test('Copilot reminders mark counts as a known lower bound after a counted turn disappears, through the turn limit', async () => {
  const session = 'be5f6a7b-8c9d-4abc-8ef0-123456789012';
  const base = path.join(scratch, 'lost-turn');
  const home = path.join(base, 'home');
  const copilotHome = path.join(base, 'copilot-home');
  const workspace = path.join(base, 'workspace');
  const log = path.join(copilotHome, 'session-state', session, 'events.jsonl');
  for (const dir of [home, workspace, path.dirname(log)]) fs.mkdirSync(dir, { recursive: true });
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    data: { sessionId: session, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const prompt = (n) => ({
    type: 'user.message',
    id: `u${n}`,
    parentId: 'start',
    data: { content: `Prompt ${n}`, messageId: `m${n}`, interactionId: `i${n}`, delivery: 'idle' },
  });
  const write = (...records) => fs.writeFileSync(log, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const remind = async () =>
    (
      await hook(
        'copilot',
        { sessionId: session, timestamp: 1, cwd: workspace, prompt: 'Next' },
        { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
      )
    ).additionalContext;

  write(start, prompt(1), prompt(2));
  initialize({
    caller: { engine: 'copilot', session, log },
    workspace,
    task: 'Lost turn',
    storage: 'external',
    compactions: 3,
    turns: 3,
    host,
  });
  const exact = await remind();
  assert.match(exact, /2\/3 turns/);
  assert.doesNotMatch(exact, /known lower bound/);

  write(start, prompt(1));
  assert.match(await remind(), /2\/3 turns \(known lower bound\)/);
  write(start, prompt(1), prompt(3));
  assert.match(await remind(), /3\/3 turns \(known lower bound\)/);
});

test('Copilot reminders switch to a known lower bound when a reported unfamiliar delivery or compaction disappears', async () => {
  const start = (session) => ({
    type: 'session.start',
    id: 'start',
    parentId: null,
    data: { sessionId: session, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  });
  const prompt = (n) => ({
    type: 'user.message',
    id: `u${n}`,
    parentId: 'start',
    data: { content: `Prompt ${n}`, messageId: `m${n}`, interactionId: `i${n}`, delivery: 'idle' },
  });
  const steering = {
    type: 'user.message',
    id: 's1',
    parentId: 'start',
    data: { content: 'Steering', messageId: 'sm1', interactionId: 'is1', delivery: 'steering' },
  };
  const automatic = {
    type: 'session.compaction_complete',
    id: 'c1',
    parentId: 'start',
    data: { success: true, outcome: 'applied', trigger: 'auto', compactionAttemptId: 'att-1' },
  };

  for (const [label, session, unfamiliar] of [
    ['delivery', 'e18c9d0e-1f2a-4def-9b23-456789012345', [steering]],
    ['compaction', 'f29d0e1f-2a3b-4ef0-8c34-567890123456', [automatic]],
    ['both', '03ae1f2a-3b4c-4f01-9d45-678901234567', [steering, automatic]],
  ]) {
    const base = path.join(scratch, `lost-unfamiliar-${label}`);
    const home = path.join(base, 'home');
    const copilotHome = path.join(base, 'copilot-home');
    const workspace = path.join(base, 'workspace');
    const log = path.join(copilotHome, 'session-state', session, 'events.jsonl');
    for (const dir of [home, workspace, path.dirname(log)]) fs.mkdirSync(dir, { recursive: true });
    const write = (...records) => fs.writeFileSync(log, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    const host = {
      platform: process.platform,
      home,
      env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
    };
    const remind = async () =>
      (
        await hook(
          'copilot',
          { sessionId: session, timestamp: 1, cwd: workspace, prompt: 'Next' },
          { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
        )
      ).additionalContext;

    write(start(session), prompt(1), ...unfamiliar);
    initialize({
      caller: { engine: 'copilot', session, log },
      workspace,
      task: `Lost unfamiliar ${label}`,
      storage: 'external',
      compactions: 3,
      turns: 3,
      host,
    });
    const before = await remind();
    assert.doesNotMatch(before, /known lower bound/, `${label} before loss`);

    write(start(session), prompt(1), prompt(2));
    const afterLoss = await remind();
    assert.match(afterLoss, /2\/3 turns \(known lower bound\)/, `${label} after loss`);
    assert.doesNotMatch(afterLoss, /not being counted/, `${label} warning cleared after loss`);

    write(start(session), prompt(1), prompt(2), prompt(3));
    const atLimit = await remind();
    assert.match(atLimit, /3\/3 turns \(known lower bound\)/, `${label} at turn limit`);
    assert.match(atLimit, /Succession is due/, `${label} due at turn limit`);
  }
});
