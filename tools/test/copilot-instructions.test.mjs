// Copilot CLI original instruction capture tests against synthetic
// events.jsonl logs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { readSources, sourceMessages } from '../lib/successor-instructions.mjs';
import { initialize, update } from '../lib/successor.mjs';

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-copilot-instructions-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

function sessionStart(sessionId) {
  return {
    type: 'session.start',
    id: 'evt-start-1',
    parentId: null,
    timestamp: '2026-12-21T10:00:00.000Z',
    data: {
      sessionId,
      version: 1,
      producer: 'copilot-agent',
      copilotVersion: '1.0.114',
    },
  };
}

test('Copilot instruction capture retains user.message data.content with provenance and excludes non-operator records', () => {
  const sessionId = '11b81769-b87f-4497-8307-a2314ca9a6d4';
  const logFile = path.join(scratch, 'copilot-home', 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const text = lines([
    sessionStart(sessionId),
    { type: 'system.message', id: 'sys-1', parentId: 'evt-start-1', data: { content: 'System prompt text' } },
    { type: 'instruction.update', id: 'ins-1', parentId: 'sys-1', data: { content: 'Custom instruction text' } },
    { type: 'skill.invoked', id: 'sk-1', parentId: 'ins-1', data: { content: 'Loaded skill body' } },
    {
      type: 'hook.start',
      id: 'hk-1',
      parentId: 'sk-1',
      data: { input: { prompt: 'Hook copy of prompt', initialPrompt: 'Hook initial prompt' } },
    },
    {
      type: 'user.message',
      id: 'u-1',
      parentId: 'hk-1',
      timestamp: '2026-12-21T10:00:01.000Z',
      data: {
        content: 'Original task prompt',
        transformedContent: 'Current date: 2026-12-21\nOriginal task prompt',
        messageId: 'msg-1',
        interactionId: 'int-1',
        delivery: 'idle',
      },
    },
    { type: 'assistant.turn_start', id: 'a-1', parentId: 'u-1', data: {} },
    {
      type: 'user.message',
      id: 'u-2',
      parentId: 'a-1',
      timestamp: '2026-12-21T10:00:05.000Z',
      data: {
        content: 'Stop after staging; do not commit.',
        transformedContent: 'Current date: 2026-12-21\nStop after staging; do not commit.',
        messageId: 'msg-2',
        interactionId: 'int-2',
        delivery: 'queued',
      },
    },
    {
      type: 'user.message',
      id: 'u-3',
      parentId: 'u-2',
      timestamp: '2026-12-21T10:00:06.000Z',
      data: {
        content: null,
        transformedContent: 'Should never be read from transformedContent',
        messageId: 'msg-3',
        interactionId: 'int-3',
        delivery: 'idle',
        attachments: [{ type: 'image', path: '/tmp/screenshot.png' }],
      },
    },
  ]);
  fs.writeFileSync(logFile, text);

  const observed = sourceMessages({ engine: 'copilot', session: sessionId, log: logFile }, Buffer.from(text), 1);
  assert.equal(observed.entries.length, 2);
  assert.deepEqual(observed.entries[0].texts, ['Original task prompt']);
  assert.equal(observed.entries[0].id, 'msg-1');
  assert.equal(observed.entries[0].recordId, 'u-1');
  assert.equal(observed.entries[0].parentId, 'hk-1');
  assert.equal(observed.entries[0].messageId, 'msg-1');
  assert.equal(observed.entries[0].interactionId, 'int-1');
  assert.equal(observed.entries[0].channel, 'user-message');

  assert.deepEqual(observed.entries[1].texts, ['Stop after staging; do not commit.']);
  assert.equal(observed.entries[1].id, 'msg-2');
  assert.equal(observed.entries[1].recordId, 'u-2');
  assert.equal(observed.entries[1].parentId, 'a-1');
  assert.equal(observed.entries[1].messageId, 'msg-2');
  assert.equal(observed.entries[1].interactionId, 'int-2');

  // Non-string content with attachment becomes an indexed limitation, never filled from transformedContent.
  assert.equal(observed.limitations.length, 1);
  assert.equal(observed.limitations[0].line, 9);
  assert.match(observed.limitations[0].reason, /non-string|attachment|unrecognized/i);
});

test('Copilot instruction capture accepts mathematically equal version 1 spellings and refuses rounded non-1 versions', () => {
  const sessionId = '22b81769-b87f-4497-8307-a2314ca9a6d5';
  const logFile = path.join(scratch, 'copilot-home-ver', 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const msg = JSON.stringify({
    type: 'user.message',
    id: 'u-1',
    parentId: 'evt-start-1',
    timestamp: '2026-12-21T10:00:01.000Z',
    data: { content: 'Capture me', messageId: 'msg-1', interactionId: 'int-1', delivery: 'idle' },
  });
  const start = (rawVersion, extraData = '') =>
    `{"type":"session.start","id":"evt-start-1","parentId":null,"timestamp":"2026-12-21T10:00:00.000Z","data":{"sessionId":"${sessionId}","version":${rawVersion},"producer":"copilot-agent","copilotVersion":"1.0.117"${extraData}}}`;

  const deepMeta = `,"meta":${'['.repeat(10_000)}${']'.repeat(10_000)}`;
  for (const [label, rawVersion, extraData] of [
    ['1.0', '1.0', ''],
    ['1e0', '1e0', ''],
    ['10e-1', '10e-1', ''],
    ['0.1E+1', '0.1E+1', ''],
    ['nested rounded version', '1', ',"meta":{"version":1.0000000000000001}'],
    ['1.0 beside deeply nested metadata', '1.0', deepMeta],
  ]) {
    const text = `${start(rawVersion, extraData)}\n${msg}\n`;
    const captured = sourceMessages({ engine: 'copilot', session: sessionId, log: logFile }, Buffer.from(text), 1);
    assert.equal(captured.entries.length, 1, label);
    assert.deepEqual(captured.entries[0].texts, ['Capture me'], label);
  }

  for (const rawVersion of ['1.0000000000000001', '0.99999999999999999', '100000000000000001e-17', '2']) {
    for (const extraData of ['', deepMeta]) {
      const text = `${start(rawVersion, extraData)}\n${msg}\n`;
      assert.throws(
        () => sourceMessages({ engine: 'copilot', session: sessionId, log: logFile }, Buffer.from(text), 1),
        /unrecognized Copilot log schema/,
        rawVersion,
      );
    }
  }
});

test('Copilot capture refuses malformed blank and whitespace lines, preserves committed capture, and accepts LF/CRLF controls', () => {
  const sessionId = '33c9287a-c980-4508-9418-b3425db0b7e5';
  const work = path.join(scratch, 'line-boundary-capture');
  const home = path.join(work, 'home');
  const chome = path.join(work, 'copilot-home');
  const workspace = path.join(work, 'workspace');
  const log = path.join(chome, 'session-state', sessionId, 'events.jsonl');
  for (const dir of [home, path.dirname(log), workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = { platform: process.platform, home, env: { LOCALAPPDATA: home, COPILOT_HOME: chome } };

  const start = JSON.stringify(sessionStart(sessionId));
  const msg1 = JSON.stringify({
    type: 'user.message',
    id: 'u-1',
    parentId: 'evt-start-1',
    timestamp: '2026-12-21T10:00:01.000Z',
    data: { content: 'Initial task prompt', messageId: 'msg-1', interactionId: 'int-1', delivery: 'idle' },
  });
  const msg2 = JSON.stringify({
    type: 'user.message',
    id: 'u-2',
    parentId: 'u-1',
    timestamp: '2026-12-21T10:00:02.000Z',
    data: { content: 'Follow-up prompt', messageId: 'msg-2', interactionId: 'int-2', delivery: 'idle' },
  });

  // Valid LF and CRLF controls are accepted by sourceMessages.
  for (const [label, raw] of [
    ['LF control', `${start}\n${msg1}\n`],
    ['CRLF control', `${start}\r\n${msg1}\r\n`],
  ]) {
    const captured = sourceMessages({ engine: 'copilot', session: sessionId, log }, Buffer.from(raw), 1);
    assert.equal(captured.entries.length, 1, label);
    assert.deepEqual(captured.entries[0].texts, ['Initial task prompt'], label);
  }

  // Establish a committed capture on an initialized chain before testing refusals.
  fs.writeFileSync(log, `${start}\n${msg1}\n`);
  const caller = { engine: 'copilot', session: sessionId, log };
  const chain = initialize({ caller, workspace, task: 'Line boundary capture', turns: 5, host });
  update(chain.root, caller, 'capture', { fromLine: 1, scope: 'Initial valid capture' }, host);

  const statePath = path.join(chain.root, 'state.json');
  const instructionsDir = path.join(chain.root, 'instructions');
  const snapshotCommitted = () => ({
    state: fs.readFileSync(statePath, 'utf8'),
    files: Object.fromEntries(
      fs
        .readdirSync(instructionsDir)
        .sort()
        .map((name) => [name, fs.readFileSync(path.join(instructionsDir, name), 'utf8')]),
    ),
  });
  const committedBefore = snapshotCommitted();
  assert.ok(Object.keys(committedBefore.files).length > 0, 'expected a committed instruction record');

  // Every malformed line follows the committed text, whose own change is refused first.
  for (const [label, raw, pattern] of [
    ['interior blank line', `${start}\n${msg1}\n\n${msg2}\n`, /line 3 is not a complete JSON record/],
    ['interior ASCII spaces', `${start}\n${msg1}\n   \n${msg2}\n`, /line 3 is not a complete JSON record/],
    ['interior U+00A0', `${start}\n${msg1}\n\u00A0\n${msg2}\n`, /line 3 is not a complete JSON record/],
    ['interior U+FEFF', `${start}\n${msg1}\n\uFEFF\n${msg2}\n`, /line 3 is not a complete JSON record/],
    ['interior U+2028', `${start}\n${msg1}\n\u2028\n${msg2}\n`, /line 3 is not a complete JSON record/],
    ['interior form feed', `${start}\n${msg1}\n\f\n${msg2}\n`, /line 3 is not a complete JSON record/],
    ['trailing unterminated U+00A0', `${start}\n${msg1}\n${msg2}\n\u00A0`, /line 4 is an unterminated final fragment/],
    ['trailing unterminated spaces', `${start}\n${msg1}\n${msg2}\n   `, /line 4 is an unterminated final fragment/],
    ['trailing unterminated bare CR', `${start}\n${msg1}\n${msg2}\n\r`, /line 4 is an unterminated final fragment/],
  ]) {
    assert.throws(() => sourceMessages(caller, Buffer.from(raw), 1), pattern, `sourceMessages: ${label}`);
    fs.writeFileSync(log, raw);
    assert.throws(() => update(chain.root, caller, 'capture', {}, host), pattern, `capture: ${label}`);
    assert.deepEqual(snapshotCommitted(), committedBefore, `committed capture changed on ${label}`);
  }

  // A valid record appended with a CRLF ending still captures cleanly.
  fs.writeFileSync(log, `${start}\n${msg1}\n${msg2}\r\n`);
  const extended = update(chain.root, caller, 'capture', {}, host);
  assert.deepEqual(
    readSources(extended).packet.segments[0].entries.map((entry) => entry.texts),
    [['Initial task prompt'], ['Follow-up prompt']],
  );
});

const REWIND_REASON =
  'rewound conversation; removed prompts are absent from this log and active instruction history needs reconciliation';

function makeRewindPrompt(id, parentId, content, messageId) {
  return {
    type: 'user.message',
    id,
    parentId,
    timestamp: '2026-12-27T10:00:01.000Z',
    data: {
      content,
      transformedContent: `<current_datetime/>\n\n${content}`,
      messageId,
      interactionId: `int-${messageId}`,
      delivery: 'idle',
    },
  };
}

function makeSessionInfo(id, parentId, data, top = {}) {
  const record = {
    type: 'session.info',
    ...top,
    parentId,
    timestamp: '2026-12-27T10:00:02.000Z',
  };
  if (id !== undefined) record.id = id;
  if (data !== undefined) record.data = data;
  return record;
}

test('Copilot capture flags root rewind markers at or after fromLine with exact ordered limitation fields, ID variants, multiple markers, and widening', () => {
  const sessionId = '44d0398b-d091-4619-8529-c4536ec1c8f6';
  const work = path.join(scratch, 'rewind-capture');
  const home = path.join(work, 'home');
  const chome = path.join(work, 'copilot-home');
  const workspace = path.join(work, 'workspace');
  const log = path.join(chome, 'session-state', sessionId, 'events.jsonl');
  for (const dir of [home, path.dirname(log), workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = { platform: process.platform, home, env: { LOCALAPPDATA: home, COPILOT_HOME: chome } };
  const caller = { engine: 'copilot', session: sessionId, log };

  // 1. First capture with surviving prompts and a single root rewind marker.
  const firstRaw = lines([
    sessionStart(sessionId),
    makeRewindPrompt('u-1', 'evt-start-1', 'Keep existing scope', 'msg-1'),
    makeRewindPrompt('u-2', 'u-1', 'Do not push', 'msg-2'),
    makeSessionInfo('rew-1', 'u-2', { infoType: 'rewind', message: 'Rewound conversation to earlier turn' }),
  ]);
  const first = sourceMessages(caller, Buffer.from(firstRaw), 1);
  assert.deepEqual(
    first.entries.map((entry) => entry.texts),
    [['Keep existing scope'], ['Do not push']],
  );
  assert.equal(first.limitations.length, 1);
  assert.deepEqual(Object.keys(first.limitations[0]), ['line', 'reason', 'entry', 'id']);
  assert.equal(first.limitations[0].line, 4);
  assert.equal(first.limitations[0].reason, REWIND_REASON);
  assert.equal(first.limitations[0].entry, 'rew-1');
  assert.match(first.limitations[0].id, /^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(first.limitations[0], 'infoType'), false);

  // 2. Multiple rewind markers covering all ID variants (normal, padded, blank, empty, missing, non-string).
  const multiRaw = lines([
    sessionStart(sessionId),
    makeRewindPrompt('u-1', 'evt-start-1', 'Surviving prompt', 'msg-1'),
    makeSessionInfo('rew-normal', 'u-1', { infoType: 'rewind' }),
    makeSessionInfo('  rew-padded  ', 'rew-normal', { infoType: 'rewind' }),
    makeSessionInfo('   ', '  rew-padded  ', { infoType: 'rewind' }),
    makeSessionInfo('', 'u-1', { infoType: 'rewind' }),
    makeSessionInfo(undefined, 'u-1', { infoType: 'rewind' }),
    makeSessionInfo(42, 'u-1', { infoType: 'rewind' }),
  ]);
  const multi = sourceMessages(caller, Buffer.from(multiRaw), 1);
  assert.equal(multi.limitations.length, 6);
  const expectedEntries = ['rew-normal', '  rew-padded  ', null, null, null, null];
  for (const [idx, expectedEntry] of expectedEntries.entries()) {
    const lim = multi.limitations[idx];
    assert.deepEqual(Object.keys(lim), ['line', 'reason', 'entry', 'id']);
    assert.equal(lim.line, idx + 3);
    assert.equal(lim.reason, REWIND_REASON);
    assert.equal(lim.entry, expectedEntry);
    assert.match(lim.id, /^[a-f0-9]{64}$/);
  }
  assert.equal(new Set(multi.limitations.map((lim) => lim.id)).size, 6);

  // 3. Boundary at fromLine and widening across an earlier rewind marker.
  const boundaryRaw = lines([
    sessionStart(sessionId),
    makeRewindPrompt('u-1', 'evt-start-1', 'Earlier task prompt', 'msg-1'),
    makeSessionInfo('rew-mid', 'u-1', { infoType: 'rewind' }),
    makeRewindPrompt('u-2', 'rew-mid', 'Later task prompt', 'msg-2'),
  ]);
  const atMarker = sourceMessages(caller, Buffer.from(boundaryRaw), 3);
  assert.equal(atMarker.limitations.length, 1);
  assert.equal(atMarker.limitations[0].line, 3);
  assert.equal(atMarker.limitations[0].entry, 'rew-mid');

  fs.writeFileSync(log, boundaryRaw);
  const chain = initialize({ caller, workspace, task: 'Rewind widening test', turns: 5, host });
  const narrow = update(chain.root, caller, 'capture', { fromLine: 4, scope: 'Later prompt only' }, host);
  assert.equal(readSources(narrow).packet.segments[0].limitations.length, 0);

  const widened = update(chain.root, caller, 'capture', { fromLine: 2, scope: 'Include earlier prompt' }, host);
  const widenedLimitations = readSources(widened).packet.segments[0].limitations;
  assert.equal(widenedLimitations.length, 1);
  assert.deepEqual(Object.keys(widenedLimitations[0]), ['line', 'reason', 'entry', 'id']);
  assert.equal(widenedLimitations[0].line, 3);
  assert.equal(widenedLimitations[0].reason, REWIND_REASON);
  assert.equal(widenedLimitations[0].entry, 'rew-mid');
});

test('Copilot capture adds no limitation for intact forks, before-boundary rewinds, other session.info markers, malformed data, or subagent rewinds', () => {
  const sessionId = '55e14a9c-e1a2-472a-963a-d5647fd2d907';
  const subagentId = '66f25bad-f2b3-483b-a74b-e67580e3ea18';
  const log = path.join(scratch, 'copilot-home-controls', 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const caller = { engine: 'copilot', session: sessionId, log };

  const controlsRaw = lines([
    sessionStart(sessionId),
    makeSessionInfo('rew-before', 'evt-start-1', { infoType: 'rewind' }),
    makeRewindPrompt('u-1', 'rew-before', 'Task prompt after earlier rewind', 'msg-1'),
    makeSessionInfo('fork-1', 'u-1', { infoType: 'fork', message: 'Forked session' }),
    makeSessionInfo('other-1', 'fork-1', {
      infoType: 'search_subagent_exploration_guidance',
      message: 'Rewound conversation text in message field must not trigger',
    }),
    makeSessionInfo('nodata-1', 'other-1', undefined),
    makeSessionInfo('nulldata-1', 'nodata-1', null),
    makeSessionInfo('strdata-1', 'nulldata-1', 'rewind'),
    makeSessionInfo('arrdata-1', 'strdata-1', ['rewind']),
    makeSessionInfo('sub-agentid', 'arrdata-1', { infoType: 'rewind' }, { agentId: subagentId }),
    makeSessionInfo('sub-source', 'sub-agentid', { infoType: 'rewind', source: `agent-${sessionId}` }),
  ]);

  // Starting at line 3 excludes line 2's rewind and exercises all negative controls in scope.
  const observed = sourceMessages(caller, Buffer.from(controlsRaw), 3);
  assert.deepEqual(
    observed.entries.map((entry) => entry.texts),
    [['Task prompt after earlier rewind']],
  );
  assert.deepEqual(observed.limitations, []);
});
