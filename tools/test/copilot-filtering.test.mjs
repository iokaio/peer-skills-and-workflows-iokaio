// Copilot root-session filtering: an agentStop continuation is logged as a
// queued user.message whose top-level __copilotOriginatingMessageId names the
// prompt it continues, and subagent records are written inline in the root log
// with a top-level agentId.

import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { isCopilotSubagent, readSessionLog } from '../lib/succession.mjs';
import { decodeHookEvent } from '../lib/successor-hook-events.mjs';
import { sourceMessages } from '../lib/successor-instructions.mjs';

const root = '93a21b90-5cde-43e4-9206-196e3bdded49';
const agent = '9126d799-3bac-4eef-856b-e21523728e43';
const log = path.join('/copilot-home', 'session-state', root, 'events.jsonl');
const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
const message = (id, parentId, data, top = {}) => ({
  type: 'user.message',
  ...top,
  id,
  parentId,
  timestamp: '2026-12-21T11:17:10.000Z',
  data: { transformedContent: `<current_datetime/>\n\n${data.content}`, interactionId: `int-${id}`, ...data },
});

const text = lines([
  {
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-21T11:17:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.114' },
  },
  message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
  { type: 'assistant.turn_start', id: 'a1', parentId: 'u1', data: {} },
  message(
    'u2',
    'a1',
    { content: 'Succession reminder from the stop hook', messageId: 'm2', delivery: 'queued' },
    { __copilotOriginatingMessageId: 'm1' },
  ),
  { type: 'session.resume', id: 'resume', parentId: 'u2', data: {} },
  message('u3', 'resume', { content: 'Resumed instruction', messageId: 'm3', delivery: 'idle' }),
  { type: 'subagent.started', agentId: agent, id: 's1', parentId: 'u3', data: { agentName: 'explore' } },
  message(
    'u4',
    's1',
    { content: 'Subagent task text', messageId: 'm4', delivery: 'idle', source: `agent-${root}` },
    { agentId: agent },
  ),
  { type: 'assistant.turn_start', agentId: agent, id: 'a2', parentId: 'u4', data: {} },
  { type: 'subagent.completed', agentId: agent, id: 's2', parentId: 'a2', data: { agentName: 'explore' } },
]);

test('Copilot observer counts only root prompts, not stop-hook continuations or inline subagent messages', () => {
  const observation = readSessionLog('copilot', text, log);
  assert.equal(observation.identity, 'root');
  assert.equal(observation.turnsUnverified, undefined);
  assert.deepEqual(
    observation.turns.map((turn) => turn.id),
    ['m1', 'm3'],
  );
});

test('Copilot capture excludes subagent text and keeps a queued continuation with a reconciliation limitation', () => {
  const captured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(text), 1);
  assert.deepEqual(
    captured.entries.map((entry) => entry.texts),
    [['Original task'], ['Succession reminder from the stop hook'], ['Resumed instruction']],
  );
  const queued = captured.entries[1];
  assert.equal(queued.id, 'm2');
  assert.equal(queued.line, 4);
  assert.equal(queued.recordId, 'u2');
  assert.equal(queued.messageId, 'm2');
  assert.equal(queued.originatingMessageId, 'm1');
  assert.equal(captured.limitations.length, 1);
  assert.equal(captured.limitations[0].line, 4);
  assert.equal(captured.limitations[0].entry, 'm2');
  assert.equal(captured.limitations[0].originatingMessageId, 'm1');
  assert.match(captured.limitations[0].reason, /reconcil/);
});

test('Copilot queued operator text naming an earlier prompt is captured verbatim and adds no turn', () => {
  const steering = 'Also update the changelog. Do not push.';
  const steered = lines([
    {
      type: 'session.start',
      id: 'start',
      parentId: null,
      timestamp: '2026-12-21T11:17:00.000Z',
      data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.114' },
    },
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    message(
      'u2',
      'u1',
      { content: steering, messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
  ]);
  const observation = readSessionLog('copilot', steered, log);
  assert.deepEqual(
    observation.turns.map((turn) => turn.id),
    ['m1'],
  );
  assert.equal(observation.turnsUnverified, undefined);
  const captured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(steered), 1);
  assert.deepEqual(
    captured.entries.map((entry) => entry.texts),
    [['Original task'], [steering]],
  );
  assert.ok(captured.limitations.some((limitation) => limitation.entry === 'm2' && /reconcil/.test(limitation.reason)));
});

test('Copilot subagent hook events produce no reminder', () => {
  for (const [eventName, extra] of [
    ['userPromptSubmitted', { prompt: 'Subagent task text' }],
    ['agentStop', { stopReason: 'end_turn', stop_hook_active: false }],
  ]) {
    const input = {
      sessionId: agent,
      agentId: agent,
      agentType: 'explore',
      parentAgentId: root,
      timestamp: 1,
      ...extra,
    };
    assert.equal(decodeHookEvent('copilot', input, { eventName }), null, eventName);
  }
});

test('Copilot capture excludes a byte-identical root blocking agentStop reminder and retains reconciliation for unmatched, altered, out-of-window, subagent-stop-matched, or duplicate root queued messages', () => {
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-22T11:00:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const hookEnd = (id, parentId, output, extra = {}, dataExtra = {}) => ({
    type: 'hook.end',
    ...extra,
    id,
    parentId,
    timestamp: '2026-12-22T11:00:05.000Z',
    data: { hookInvocationId: `inv-${id}`, hookType: 'agentStop', success: true, output, ...dataExtra },
  });
  const reason = 'Succession reminder: 1/1 turns due. Prepare and transfer at the next safe checkpoint.';

  // 1. Positive: root blocking agentStop between originating prompt and byte-identical queued message (including replay),
  //    and with fromLine starting after the originating root prompt.
  const positiveLog = lines([
    start,
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    hookEnd('h1', 'u1', { decision: 'block', reason }),
    message(
      'u2',
      'h1',
      { content: reason, messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
    message(
      'u2-replay',
      'h1',
      { content: reason, messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
    message('u3', 'u2', { content: 'Follow-up prompt', messageId: 'm3', delivery: 'idle' }),
  ]);
  const posFull = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(positiveLog), 1);
  assert.deepEqual(
    posFull.entries.map((e) => e.texts),
    [['Original task'], ['Follow-up prompt']],
  );
  assert.deepEqual(posFull.limitations, []);
  // Originating prompt tracked before fromLine (line 3 starts at hook.end; line 4 starts at queued message).
  const posAfterPrompt = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(positiveLog), 4);
  assert.deepEqual(
    posAfterPrompt.entries.map((e) => e.texts),
    [['Follow-up prompt']],
  );
  assert.deepEqual(posAfterPrompt.limitations, []);
  // Turn counting unchanged: 2 root idle prompts, 0 for queued continuation.
  assert.deepEqual(
    readSessionLog('copilot', positiveLog, log).turns.map((t) => t.id),
    ['m1', 'm3'],
  );

  // 2. Negative: one-byte difference keeps verbatim capture and reconciliation limitation.
  const oneByteDiff = lines([
    start,
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    hookEnd('h1', 'u1', { decision: 'block', reason }),
    message(
      'u2',
      'h1',
      { content: `${reason}!`, messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
  ]);
  const diffCap = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(oneByteDiff), 1);
  assert.deepEqual(
    diffCap.entries.map((e) => e.texts),
    [['Original task'], [`${reason}!`]],
  );
  assert.equal(diffCap.limitations.length, 1);
  assert.equal(diffCap.limitations[0].entry, 'm2');

  // 3. Negative: hook.end outside the originating-prompt-to-queued-message window
  //    (before originating prompt m2, or after the queued message).
  const outOfWindowBefore = lines([
    start,
    message('u1', 'start', { content: 'First prompt', messageId: 'm1', delivery: 'idle' }),
    hookEnd('h1', 'u1', { decision: 'block', reason }),
    message('u2', 'h1', { content: 'Second prompt', messageId: 'm2', delivery: 'idle' }),
    message(
      'u3',
      'u2',
      { content: reason, messageId: 'm3', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm2' },
    ),
  ]);
  const oowBeforeCap = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(outOfWindowBefore), 1);
  assert.deepEqual(
    oowBeforeCap.entries.map((e) => e.texts),
    [['First prompt'], ['Second prompt'], [reason]],
  );
  assert.equal(oowBeforeCap.limitations.length, 1);
  assert.equal(oowBeforeCap.limitations[0].entry, 'm3');

  const outOfWindowAfter = lines([
    start,
    message('u1', 'start', { content: 'First prompt', messageId: 'm1', delivery: 'idle' }),
    message(
      'u2',
      'u1',
      { content: reason, messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
    hookEnd('h1', 'u2', { decision: 'block', reason }),
  ]);
  const oowAfterCap = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(outOfWindowAfter), 1);
  assert.deepEqual(
    oowAfterCap.entries.map((e) => e.texts),
    [['First prompt'], [reason]],
  );
  assert.equal(oowAfterCap.limitations.length, 1);
  assert.equal(oowAfterCap.limitations[0].entry, 'm2');

  // 3b. Negative: hook.end with success: false does not excuse a queued message.
  const failedHook = lines([
    start,
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    hookEnd('h1', 'u1', { decision: 'block', reason }, {}, { success: false }),
    message(
      'u2',
      'h1',
      { content: reason, messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
  ]);
  const failedCap = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(failedHook), 1);
  assert.deepEqual(
    failedCap.entries.map((e) => e.texts),
    [['Original task'], [reason]],
  );
  assert.equal(failedCap.limitations.length, 1);
  assert.equal(failedCap.limitations[0].entry, 'm2');

  // 4. Negative: subagent hook.end (top-level agentId or data.source agent-...) does not excuse a root queued message.
  for (const [extra, dataExtra] of [
    [{ agentId: agent }, {}],
    [{}, { source: `agent-${root}` }],
  ]) {
    const subLog = lines([
      start,
      message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
      hookEnd('h1', 'u1', { decision: 'block', reason }, extra, dataExtra),
      message(
        'u2',
        'h1',
        { content: reason, messageId: 'm2', delivery: 'queued' },
        { __copilotOriginatingMessageId: 'm1' },
      ),
    ]);
    const subCap = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(subLog), 1);
    assert.deepEqual(
      subCap.entries.map((e) => e.texts),
      [['Original task'], [reason]],
    );
    assert.equal(subCap.limitations.length, 1);
    assert.equal(subCap.limitations[0].entry, 'm2');
  }

  // 5. Negative (one-use safeguard): a second distinct queued message with identical text after one blocking hook.end is retained.
  const duplicateQueued = lines([
    start,
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    hookEnd('h1', 'u1', { decision: 'block', reason }),
    message(
      'u2a',
      'h1',
      { content: reason, messageId: 'm2a', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
    message(
      'u2b',
      'u2a',
      { content: reason, messageId: 'm2b', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
  ]);
  const dupCap = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(duplicateQueued), 1);
  assert.deepEqual(
    dupCap.entries.map((e) => e.texts),
    [['Original task'], [reason]],
  );
  assert.equal(dupCap.limitations.length, 1);
  assert.equal(dupCap.limitations[0].entry, 'm2b');
});

test('Copilot capture keeps a queued copy of a stop reason that carries an attachment', () => {
  const reason = 'Succession is due.';
  const log1 = lines([
    {
      type: 'session.start',
      id: 'start',
      parentId: null,
      data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
    },
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    {
      type: 'hook.end',
      id: 'h1',
      parentId: 'u1',
      data: { hookType: 'agentStop', success: true, output: { decision: 'block', reason } },
    },
    message(
      'u2',
      'h1',
      { content: reason, messageId: 'm2', delivery: 'queued', attachments: [{ type: 'file' }] },
      { __copilotOriginatingMessageId: 'm1' },
    ),
  ]);
  const captured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(log1), 1);
  assert.deepEqual(
    captured.entries.map((entry) => entry.texts),
    [['Original task'], [reason]],
  );
  assert.equal(captured.limitations.length, 2);
});

// Replayed, conflicting and re-attributed stop evidence. Each log is a session
// start followed by the given records; `kept` lists the queued message IDs that
// stay captured, each of which must also carry a reconciliation limitation.
const stopReason = 'Succession is due. Prepare and transfer at the next safe checkpoint.';
const prompt = (messageId) =>
  message(`rec-${messageId}`, 'start', { content: `Prompt ${messageId}`, messageId, delivery: 'idle' });
const stopEnd = (ids, { success = true, output = { decision: 'block', reason: stopReason }, ...top } = {}) => ({
  type: 'hook.end',
  parentId: 'start',
  timestamp: '2026-12-22T11:00:05.000Z',
  ...top,
  ...(ids.record === undefined ? {} : { id: ids.record }),
  data: {
    hookType: 'agentStop',
    success,
    output,
    ...(ids.invocation === undefined ? {} : { hookInvocationId: ids.invocation }),
  },
});
const queued = (messageId, origin, content = stopReason) =>
  message(
    `rec-${messageId}-${origin}`,
    'start',
    { content, messageId, delivery: 'queued' },
    { __copilotOriginatingMessageId: origin },
  );
const stop1 = { invocation: 'inv-1', record: 'end-1' };
const stop2 = { invocation: 'inv-2', record: 'end-2' };

function assertKept(records, kept, label) {
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-22T11:00:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const captured = sourceMessages(
    { engine: 'copilot', session: root, log },
    Buffer.from(lines([start, ...records])),
    1,
  );
  const queuedEntries = captured.entries.filter((entry) => entry.originatingMessageId);
  assert.deepEqual(
    queuedEntries.map((entry) => entry.id),
    kept,
    label,
  );
  assert.deepEqual(
    captured.limitations.map((limitation) => limitation.entry),
    kept,
    label,
  );
  for (const limitation of captured.limitations) assert.match(limitation.reason, /reconcil/, label);
}

test('Copilot capture gives a replayed blocking stop no second allowance', () => {
  for (const [label, first, replay] of [
    ['both identities', stop1, stop1],
    ['padded identities', stop1, { invocation: ' inv-1 ', record: ' end-1 ' }],
    ['invocation identity only', { invocation: 'inv-1' }, { invocation: 'inv-1' }],
    ['record identity only', { record: 'end-1' }, { record: 'end-1' }],
  ]) {
    assertKept(
      [prompt('m1'), stopEnd(first), queued('q1', 'm1'), stopEnd(replay), queued('q2', 'm1')],
      ['q2'],
      `${label}, replayed after the first message`,
    );
    assertKept(
      [prompt('m1'), stopEnd(first), stopEnd(replay), queued('q1', 'm1'), queued('q2', 'm1')],
      ['q2'],
      `${label}, replayed before the first message`,
    );
  }
});

test('Copilot capture lets a blocking stop without a usable identity excuse nothing', () => {
  for (const ids of [{}, { invocation: ' ', record: '' }, { invocation: 7, record: null }]) {
    assertKept([prompt('m1'), stopEnd(ids), queued('q1', 'm1')], ['q1'], JSON.stringify(ids));
  }
});

test('Copilot capture lets neither of two conflicting root stops excuse a later message', () => {
  const blocking = stopEnd(stop1);
  for (const [label, other] of [
    ['another record identity', stopEnd({ ...stop1, record: 'end-2' })],
    ['another invocation identity', stopEnd({ ...stop1, invocation: 'inv-2' })],
    ['a missing record identity', stopEnd({ invocation: 'inv-1' })],
    ['a missing invocation identity', stopEnd({ record: 'end-1' })],
    ['an unsuccessful run', stopEnd(stop1, { success: false })],
    ['a non-blocking run', stopEnd(stop1, { output: {} })],
    ['another reason', stopEnd(stop1, { output: { decision: 'block', reason: `${stopReason} Changed.` } })],
  ]) {
    assertKept([prompt('m1'), blocking, other, queued('q1', 'm1')], ['q1'], `${label}, after`);
    assertKept([prompt('m1'), other, blocking, queued('q1', 'm1')], ['q1'], `${label}, before`);
    // A further replay does not restore a conflicted stop.
    assertKept([prompt('m1'), blocking, other, blocking, queued('q1', 'm1')], ['q1'], `${label}, then replayed`);
  }
});

test('Copilot capture keeps earlier decisions when a conflict appears later, and excuses nothing after it', () => {
  const conflict = stopEnd(stop1, { success: false });
  assertKept([prompt('m1'), stopEnd(stop1), queued('q1', 'm1'), conflict], [], 'the earlier decision stands');
  assertKept(
    [prompt('m1'), stopEnd(stop1), queued('q1', 'm1'), conflict, queued('q1', 'm1')],
    ['q1'],
    'a replay after the conflict is kept',
  );
});

test('Copilot capture keeps an excused message identity that names a different prompt', () => {
  const first = [prompt('m1'), stopEnd(stop1), queued('q1', 'm1')];
  assertKept([...first, prompt('m2'), queued('q1', 'm2')], ['q1'], 'stop before the new prompt');
  assertKept(
    [prompt('m1'), prompt('m2'), stopEnd(stop1), queued('q1', 'm2'), queued('q1', 'm1')],
    ['q1'],
    'stop inside the other prompt window',
  );
  assertKept(
    [...first, prompt('m2'), stopEnd(stop2), queued('q1', 'm2')],
    ['q1'],
    'an unused stop in the new window does not excuse a reused identity',
  );
});

test('Copilot capture still excludes a fully replayed segment, two genuine stops, and ignores unrelated stop records', () => {
  const segment = [prompt('m1'), stopEnd(stop1), queued('q1', 'm1')];
  assertKept([...segment, ...segment], [], 'prompt, stop and message replayed together');
  assertKept([...segment, stopEnd(stop2), queued('q2', 'm1')], [], 'two genuine stops with identical text');
  assertKept(
    [prompt('m1'), stopEnd(stop1), stopEnd(stop1, { agentId: agent, success: false }), queued('q1', 'm1')],
    [],
    'a subagent stop sharing both identities is not root evidence',
  );
});

// Queued messages whose origin the log cannot confirm, captured from the given line.
const queuedWithoutOrigin = (messageId, content) =>
  message(`rec-${messageId}-originless`, 'start', { content, messageId, delivery: 'queued' });
function captureQueued(records, fromLine = 1) {
  const { entries, limitations } = sourceMessages(
    { engine: 'copilot', session: root, log },
    Buffer.from(lines([JSON.parse(text.split('\n')[0]), ...records])),
    fromLine,
  );
  return {
    entries: entries.map((entry) => [entry.id, entry.texts[0], entry.originatingMessageId]),
    limitations: limitations.map((limitation) => [limitation.entry, limitation.originatingMessageId]),
    reasons: limitations.map((limitation) => limitation.reason),
  };
}

test('Copilot capture indexes queued messages with an unresolved origin or a reused reminder identity', () => {
  const steering = 'Also update the changelog. Do not push.';
  const excused = [prompt('m1'), stopEnd(stop1), queued('q1', 'm1')];
  const known = captureQueued([...excused, prompt('m2'), queued('q1', 'm2', steering)]);
  const unresolved = captureQueued([prompt('m1'), queued('q1', 'gone', steering)]);
  const reusedUnresolved = captureQueued([...excused, queued('q1', 'gone', steering)]);
  const reusedOriginless = captureQueued([...excused, queuedWithoutOrigin('q1', steering)]);

  assert.deepEqual(known.entries.at(-1), ['q1', steering, 'm2']);
  assert.deepEqual(known.limitations, [['q1', 'm2']]);
  for (const [label, captured, origin] of [
    ['new identity, unresolved origin', unresolved, 'gone'],
    ['reused identity, unresolved origin', reusedUnresolved, 'gone'],
    ['reused identity, no origin', reusedOriginless, undefined],
  ]) {
    assert.deepEqual(
      captured.entries,
      [
        ['m1', 'Prompt m1', undefined],
        ['q1', steering, origin],
      ],
      label,
    );
    assert.deepEqual(captured.limitations, [['q1', origin ?? null]], label);
    assert.match(captured.reasons[0], /reconcil/, label);
    assert.doesNotMatch(captured.reasons[0], /naming an earlier prompt/, label);
  }
  // Each reason says what this log shows about the origin.
  assert.match(known.reasons[0], /naming an earlier prompt/);
  assert.equal(reusedUnresolved.reasons[0], unresolved.reasons[0]);
  assert.notEqual(reusedOriginless.reasons[0], unresolved.reasons[0]);

  // The identity stays reused when its excused message lies before the captured range or is padded.
  assert.deepEqual(captureQueued([...excused, queuedWithoutOrigin('q1', steering)], 5).limitations, [['q1', null]]);
  assert.deepEqual(captureQueued([...excused, queuedWithoutOrigin(' q1 ', steering)]).limitations, [['q1', null]]);
});

test('Copilot capture leaves a queued message without an origin unindexed unless it reuses a reminder identity', () => {
  const steering = 'Also update the changelog. Do not push.';
  const captured = captureQueued([
    prompt('m1'),
    stopEnd(stop1),
    queued('q1', 'm1'),
    queuedWithoutOrigin('q2', steering),
  ]);
  assert.deepEqual(captured.entries.at(-1), ['q2', steering, undefined]);
  assert.deepEqual(captured.limitations, []);
});

test('Copilot capture still recognizes a stop reminder that names a queued message with an unresolved origin', () => {
  const steering = 'Also update the changelog. Do not push.';
  const steered = [prompt('m1'), queued('q1', 'gone', steering), stopEnd(stop1)];
  const exact = captureQueued([...steered, queued('q2', 'q1')]);
  assert.deepEqual(exact.entries.slice(1), [['q1', steering, 'gone']]);
  assert.deepEqual(exact.limitations, [['q1', 'gone']]);

  const altered = captureQueued([...steered, queued('q2', 'q1', `${stopReason} Changed.`)]);
  assert.deepEqual(
    altered.entries.slice(1).map(([id]) => id),
    ['q1', 'q2'],
  );
  assert.deepEqual(altered.limitations, [
    ['q1', 'gone'],
    ['q2', 'q1'],
  ]);
});

test('Copilot capture excludes only the exact empty root memory record while keeping deviations and subagent rules', () => {
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-23T01:00:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const exactMemory = (id, extraData = {}, extraTop = {}) => ({
    type: 'user.message',
    id,
    parentId: 'start',
    timestamp: '2026-12-23T01:00:01.000Z',
    ...extraTop,
    data: { content: '', source: 'memory', ...extraData },
  });

  // Exact empty root memory records (without attachments and with []) produce no entry and no limitation.
  const exactLog = lines([
    start,
    exactMemory('mem-1'),
    message('u1', 'mem-1', { content: 'First prompt', messageId: 'm1', delivery: 'idle' }),
    exactMemory('mem-2', { attachments: [] }),
    message('u2', 'mem-2', { content: 'Second prompt', messageId: 'm2', delivery: 'idle' }),
  ]);
  const captured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(exactLog), 1);
  assert.deepEqual(
    captured.entries.map((entry) => entry.texts),
    [['First prompt'], ['Second prompt']],
  );
  assert.deepEqual(captured.limitations, []);

  // Subagent record with source "memory" and non-empty text stays excluded as subagent.
  const subagentLog = lines([
    start,
    exactMemory('mem-sub', { content: 'Subagent memory text' }, { agentId: agent }),
    message('u1', 'start', { content: 'Root prompt', messageId: 'm1', delivery: 'idle' }),
  ]);
  const subCaptured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(subagentLog), 1);
  assert.deepEqual(
    subCaptured.entries.map((entry) => entry.texts),
    [['Root prompt']],
  );
  assert.deepEqual(subCaptured.limitations, []);

  // Deviations are NOT excluded: string content is captured; non-string content adds a limitation.
  const deviationRecords = [
    ['non-empty content', exactMemory('d1', { content: 'Memory note' }), ['Memory note']],
    ['whitespace content', exactMemory('d2', { content: ' ' }), [' ']],
    ['present delivery', exactMemory('d3', { delivery: 'other' }), ['']],
    ['present messageId', exactMemory('d4', { messageId: 'm-mem' }), ['']],
    ['blank messageId', exactMemory('d5', { messageId: '' }), ['']],
    ['present originatingMessageId', exactMemory('d6', {}, { __copilotOriginatingMessageId: 'm1' }), ['']],
    ['non-empty attachments', exactMemory('d7', { attachments: [{ type: 'file', path: 'a.txt' }] }), ['']],
    ['other source', exactMemory('d8', { source: 'other' }), ['']],
  ];
  for (const [label, record, expectedTexts] of deviationRecords) {
    const devLog = lines([
      start,
      message('u1', 'start', { content: 'Root prompt', messageId: 'm1', delivery: 'idle' }),
      record,
    ]);
    const devCaptured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(devLog), 1);
    assert.deepEqual(
      devCaptured.entries.map((entry) => entry.texts),
      [['Root prompt'], expectedTexts],
      `${label} must still be captured`,
    );
  }
  const nonStringCaptured = sourceMessages(
    { engine: 'copilot', session: root, log },
    Buffer.from(lines([start, exactMemory('d-ns', { content: null })])),
    1,
  );
  assert.equal(nonStringCaptured.entries.length, 0);
  assert.ok(
    nonStringCaptured.limitations.some((limitation) => /non-string/.test(limitation.reason)),
    'non-string content memory record must still record a limitation',
  );

  // Memory-source records with recognized deliveries follow ordinary capture rules.
  const idleMemoryCaptured = sourceMessages(
    { engine: 'copilot', session: root, log },
    Buffer.from(
      lines([
        start,
        exactMemory('mem-idle', { content: 'Idle memory prompt', delivery: 'idle', messageId: 'm-mem-idle' }),
      ]),
    ),
    1,
  );
  assert.deepEqual(
    idleMemoryCaptured.entries.map((entry) => entry.texts),
    [['Idle memory prompt']],
  );
  assert.deepEqual(idleMemoryCaptured.limitations, []);

  const queuedMemoryCaptured = sourceMessages(
    { engine: 'copilot', session: root, log },
    Buffer.from(
      lines([
        start,
        message('u1', 'start', { content: 'Root prompt', messageId: 'm1', delivery: 'idle' }),
        exactMemory(
          'mem-queued',
          { content: 'Queued memory follow-up', delivery: 'queued', messageId: 'm-mem-queued' },
          { __copilotOriginatingMessageId: 'm1' },
        ),
      ]),
    ),
    1,
  );
  assert.deepEqual(
    queuedMemoryCaptured.entries.map((entry) => entry.texts),
    [['Root prompt'], ['Queued memory follow-up']],
  );
  assert.equal(queuedMemoryCaptured.limitations.length, 1);
  assert.equal(queuedMemoryCaptured.limitations[0].entry, 'm-mem-queued');
  assert.equal(queuedMemoryCaptured.limitations[0].originatingMessageId, 'm1');
  assert.match(queuedMemoryCaptured.limitations[0].reason, /reconcil/);
});

test('Copilot capture treats only absent or empty-array attachments as attachment-free across ordinary prompts, queued matches, and stop-allowance preservation', () => {
  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-23T02:00:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const attachmentFree = [
    ['absent', {}],
    ['empty array', { attachments: [] }],
  ];
  const attachmentBearing = [
    ['non-empty array', { attachments: [{ type: 'file', path: 'input.txt' }] }],
    ['empty object', { attachments: {} }],
    ['populated object', { attachments: { type: 'file', path: 'input.txt' } }],
    ['string', { attachments: 'input.txt' }],
    ['null', { attachments: null }],
  ];

  // Ordinary prompts: only absent and [] are attachment-free; all other values record an attachment limitation.
  for (const [label, extra] of attachmentFree) {
    const cap = sourceMessages(
      { engine: 'copilot', session: root, log },
      Buffer.from(
        lines([start, message('u1', 'start', { content: 'Task', messageId: 'm1', delivery: 'idle', ...extra })]),
      ),
      1,
    );
    assert.deepEqual(
      cap.entries.map((entry) => entry.texts),
      [['Task']],
      `ordinary ${label}`,
    );
    assert.deepEqual(cap.limitations, [], `ordinary ${label} must have no limitations`);
  }
  for (const [label, extra] of attachmentBearing) {
    const cap = sourceMessages(
      { engine: 'copilot', session: root, log },
      Buffer.from(
        lines([start, message('u1', 'start', { content: 'Task', messageId: 'm1', delivery: 'idle', ...extra })]),
      ),
      1,
    );
    assert.deepEqual(
      cap.entries.map((entry) => entry.texts),
      [['Task']],
      `ordinary ${label}`,
    );
    assert.equal(cap.limitations.length, 1, `ordinary ${label} must record one attachment limitation`);
    assert.match(cap.limitations[0].reason, /attachments without retained text/, `ordinary ${label}`);
  }

  // Non-string content with an unfamiliar attachment value uses the "with attachments" limitation wording.
  const nonStringWithObj = sourceMessages(
    { engine: 'copilot', session: root, log },
    Buffer.from(
      lines([start, message('u-ns', 'start', { content: null, messageId: 'm-ns', delivery: 'idle', attachments: {} })]),
    ),
    1,
  );
  assert.equal(nonStringWithObj.entries.length, 0);
  assert.equal(nonStringWithObj.limitations.length, 1);
  assert.match(nonStringWithObj.limitations[0].reason, /non-string user\.message content with attachments/);

  // Queued exact stop-reminder matches: absent and [] are excluded; all other values stay captured
  // with both reconciliation and attachment limitations, and leave the blocking stop allowance for a plain copy.
  for (const [label, extra] of attachmentFree) {
    const cap = sourceMessages(
      { engine: 'copilot', session: root, log },
      Buffer.from(
        lines([
          start,
          prompt('m1'),
          stopEnd(stop1),
          message(
            'u-q1',
            'start',
            { content: stopReason, messageId: 'q1', delivery: 'queued', ...extra },
            { __copilotOriginatingMessageId: 'm1' },
          ),
        ]),
      ),
      1,
    );
    assert.deepEqual(
      cap.entries.map((entry) => entry.texts),
      [['Prompt m1']],
      `queued ${label} must be excluded`,
    );
    assert.deepEqual(cap.limitations, [], `queued ${label} must have no limitations`);
  }

  for (const [label, extra] of attachmentBearing) {
    const queuedWithAttachment = message(
      'u-q1',
      'start',
      { content: stopReason, messageId: 'q1', delivery: 'queued', ...extra },
      { __copilotOriginatingMessageId: 'm1' },
    );
    const capSingle = sourceMessages(
      { engine: 'copilot', session: root, log },
      Buffer.from(lines([start, prompt('m1'), stopEnd(stop1), queuedWithAttachment])),
      1,
    );
    assert.deepEqual(
      capSingle.entries.map((entry) => entry.texts),
      [['Prompt m1'], [stopReason]],
      `queued ${label} must stay captured verbatim`,
    );
    assert.equal(
      capSingle.limitations.length,
      2,
      `queued ${label} must record reconciliation and attachment limitations`,
    );
    assert.ok(
      capSingle.limitations.some((limitation) => limitation.entry === 'q1' && /reconcil/.test(limitation.reason)),
      `queued ${label} must record reconciliation limitation`,
    );
    assert.ok(
      capSingle.limitations.some((limitation) => /attachments without retained text/.test(limitation.reason)),
      `queued ${label} must record attachment limitation`,
    );

    // Two-message allowance-preservation sequence: the attachment-bearing copy does not consume stop1,
    // so the following plain copy q2 is excluded while q1 stays captured with both limitations.
    const capSequence = sourceMessages(
      { engine: 'copilot', session: root, log },
      Buffer.from(lines([start, prompt('m1'), stopEnd(stop1), queuedWithAttachment, queued('q2', 'm1')])),
      1,
    );
    assert.deepEqual(
      capSequence.entries.map((entry) => entry.id),
      ['m1', 'q1'],
      `sequence ${label}: q1 must stay captured and plain q2 must be excluded`,
    );
    assert.equal(capSequence.limitations.length, 2, `sequence ${label}: q1 keeps both limitations`);
  }
});

test('isCopilotSubagent is shared and null-safe, and hook.end tolerates absent and null data', () => {
  assert.equal(isCopilotSubagent({ id: 'r1' }, { source: 'memory' }), false);
  assert.equal(isCopilotSubagent({ id: 'r2', agentId: '   ' }, { source: 'user' }), false);
  assert.equal(isCopilotSubagent({ id: 'r3', agentId: agent }, {}), true);
  assert.equal(isCopilotSubagent({ id: 'r4', agentId: ` ${agent} ` }, null), true);
  assert.equal(isCopilotSubagent({ id: 'r5' }, { source: `agent-${root}` }), true);
  assert.equal(isCopilotSubagent({ id: 'r6' }, undefined), false);
  assert.equal(isCopilotSubagent({ id: 'r7' }, null), false);
  assert.equal(isCopilotSubagent({ id: 'r8' }, 'agent-not-an-object'), false);
  assert.equal(isCopilotSubagent({ id: 'r9' }, { source: 42 }), false);

  const start = {
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-23T10:00:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  };
  const reason = 'Succession reminder: 1/1 turns due.';
  const logText = lines([
    start,
    message('u1', 'start', { content: 'Original task', messageId: 'm1', delivery: 'idle' }),
    { type: 'hook.end', id: 'h-absent', parentId: 'u1', timestamp: '2026-12-23T10:00:01.000Z' },
    { type: 'hook.end', id: 'h-null', parentId: 'u1', timestamp: '2026-12-23T10:00:02.000Z', data: null },
    {
      type: 'hook.end',
      agentId: agent,
      id: 'h-sub-null',
      parentId: 'u1',
      timestamp: '2026-12-23T10:00:03.000Z',
      data: null,
    },
    message(
      'u2',
      'h-null',
      { content: 'Queued operator note', messageId: 'm2', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
    {
      type: 'hook.end',
      id: 'h-valid',
      parentId: 'u2',
      timestamp: '2026-12-23T10:00:04.000Z',
      data: {
        hookInvocationId: 'inv-valid',
        hookType: 'agentStop',
        success: true,
        output: { decision: 'block', reason },
      },
    },
    message(
      'u3',
      'h-valid',
      { content: reason, messageId: 'm3', delivery: 'queued' },
      { __copilotOriginatingMessageId: 'm1' },
    ),
  ]);
  const captured = sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(logText), 1);
  assert.deepEqual(
    captured.entries.map((entry) => entry.texts),
    [['Original task'], ['Queued operator note']],
  );
  assert.equal(captured.limitations.length, 1);
  assert.equal(captured.limitations[0].entry, 'm2');
});

test('Copilot instruction capture refuses repeated delivery and repeated agentId members', () => {
  const start = JSON.stringify({
    type: 'session.start',
    id: 'start',
    parentId: null,
    timestamp: '2026-12-23T10:00:00.000Z',
    data: { sessionId: root, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
  });
  const repeatedDelivery = `${start}\n{"type":"user.message","id":"u1","data":{"content":"Hi","messageId":"m1","delivery":"queued","delivery":"idle"}}\n`;
  assert.throws(
    () => sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(repeatedDelivery), 1),
    (error) =>
      error.message.includes(log) && error.message.includes('line 2') && error.message.includes('data.delivery'),
  );
  const repeatedAgentId = `${start}\n{"type":"user.message","agentId":"${agent}","agentId":null,"id":"u1","data":{"content":"Hi","messageId":"m1","delivery":"idle"}}\n`;
  assert.throws(
    () => sourceMessages({ engine: 'copilot', session: root, log }, Buffer.from(repeatedAgentId), 1),
    (error) => error.message.includes(log) && error.message.includes('line 2') && error.message.includes('agentId'),
  );
});
