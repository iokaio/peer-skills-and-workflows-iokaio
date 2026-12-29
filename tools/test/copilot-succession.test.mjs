// Copilot CLI succession observer and locator tests against synthetic
// session-state/<session-id>/events.jsonl logs in an isolated temporary home.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { test } from '../test-support/links.mjs';
import { fileURLToPath } from 'node:url';
import {
  assessSuccession,
  copilotMessageClassifier,
  emptyCounts,
  environmentSession,
  establishLog,
  locateLog,
  mergeObservation,
  observationFor,
  readCounts,
  readSessionLog,
  resolveSessionLog,
  sessionIdFromPath,
  writeCounts,
} from '../lib/succession.mjs';
import { currentSession, hook, initialize, lookup, update } from '../lib/successor.mjs';

const cli = fileURLToPath(new URL('../succession.mjs', import.meta.url));
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-copilot-succession-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

function copilotSessionStart(sessionId, overrides = {}) {
  return {
    type: 'session.start',
    id: overrides.id ?? 'evt-start-1',
    parentId: null,
    timestamp: overrides.timestamp ?? '2026-12-21T10:00:00.000Z',
    data: {
      sessionId,
      version: 1,
      producer: 'copilot-agent',
      copilotVersion: '1.0.117',
      ...overrides.data,
    },
  };
}

function copilotUserMessage({ id, parentId = 'evt-start-1', messageId, content, delivery = 'idle', timestamp }) {
  return {
    type: 'user.message',
    id,
    parentId,
    timestamp: timestamp ?? '2026-12-21T10:00:01.000Z',
    data: {
      content,
      transformedContent: `Current time: 2026-12-21\n${content}`,
      messageId,
      interactionId: `interaction-${id}`,
      delivery,
      parentAgentTaskId: `root-task-${id}`,
    },
  };
}

test('Copilot locateLog finds events.jsonl by env, --session, and marker, and refuses invalid COPILOT_HOME', () => {
  const sessionId = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const marker = 'aw-coordinator-session-copilot-locate-0001';
  const home = path.join(scratch, 'locate-home');
  const copilotHome = path.join(scratch, 'custom-copilot-home');
  const logFile = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(
    logFile,
    lines([
      copilotSessionStart(sessionId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Task prompt with ${marker}` }),
    ]),
  );

  assert.equal(sessionIdFromPath('copilot', logFile), sessionId);
  assert.equal(environmentSession('copilot', { COPILOT_AGENT_SESSION_ID: sessionId }), sessionId);

  const env = { COPILOT_HOME: copilotHome, COPILOT_AGENT_SESSION_ID: sessionId };
  const byEnv = locateLog({ engine: 'copilot', home, env });
  assert.deepEqual([byEnv.log, byEnv.session, byEnv.basis], [logFile, sessionId, 'environment']);

  const bySession = locateLog({
    engine: 'copilot',
    home,
    env: { COPILOT_HOME: copilotHome },
    session: sessionId,
  });
  assert.deepEqual([bySession.log, bySession.session, bySession.basis], [logFile, sessionId, 'given session']);

  const byMarker = locateLog({
    engine: 'copilot',
    home,
    env: { COPILOT_HOME: copilotHome },
    marker,
  });
  assert.deepEqual([byMarker.log, byMarker.session, byMarker.basis], [logFile, sessionId, 'marker']);

  for (const invalid of ['', '   ', 'relative/copilot', ` ${copilotHome}`, `${copilotHome} `]) {
    assert.throws(
      () =>
        locateLog({ engine: 'copilot', home, env: { LOCALAPPDATA: home, COPILOT_HOME: invalid }, session: sessionId }),
      /COPILOT_HOME/,
      `expected invalid COPILOT_HOME ${JSON.stringify(invalid)} to be refused`,
    );
  }
});

test('Copilot observer counts root user.message turns once across model steps and replay, reports version, and degrades on unrecognized delivery', () => {
  const sessionId = '53c9287a-c980-4508-9418-b3425db0b7e5';
  const copilotHome = path.join(scratch, 'count-copilot-home');
  const logFile = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });

  const initialRecords = [
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'msg-1', content: 'First prompt' }),
    { type: 'assistant.turn_start', id: 'a1', parentId: 'u1', timestamp: '2026-12-21T10:00:02.000Z', data: {} },
    { type: 'assistant.turn_start', id: 'a2', parentId: 'a1', timestamp: '2026-12-21T10:00:03.000Z', data: {} },
    { type: 'hook.start', id: 'h1', parentId: 'a2', timestamp: '2026-12-21T10:00:04.000Z', data: {} },
    copilotUserMessage({ id: 'u1-replay', messageId: 'msg-1', content: 'First prompt' }),
    copilotUserMessage({ id: 'u2', messageId: undefined, content: 'Second prompt without messageId' }),
  ];
  const initialText = lines(initialRecords);
  fs.writeFileSync(logFile, initialText);

  const obs = readSessionLog('copilot', initialText, logFile);
  assert.deepEqual(establishLog('copilot', logFile, obs, sessionId), { ok: true, reason: null });
  assert.equal(obs.recognized, true);
  assert.equal(obs.startObserved, true);
  assert.equal(obs.producerVersion, '1.0.117');
  assert.equal(obs.turns.length, 2);

  let counts = mergeObservation(emptyCounts(), { engine: 'copilot', log: logFile, observation: obs });
  let report = assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 2 });
  assert.equal(report.turns.count, 2);
  assert.equal(report.due, true);

  // Unrecognized delivery degrades turns to unverified while keeping established counts.
  const steeredText = lines([
    ...initialRecords,
    copilotUserMessage({ id: 'u3', messageId: 'msg-3', content: 'Mid-turn steer', delivery: 'queued' }),
  ]);
  const steeredObs = readSessionLog('copilot', steeredText, logFile);
  assert.ok(typeof steeredObs.turnsUnverified === 'string' && steeredObs.turnsUnverified.length > 0);
  counts = mergeObservation(counts, { engine: 'copilot', log: logFile, observation: steeredObs });
  report = assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 3 });
  assert.equal(report.turns.count, 2);
  assert.equal(report.turns.verified, false);
  assert.equal(report.due, false);
});

test('Copilot observer refuses missing session.start, unknown schema/producer, and contradictory session ids', () => {
  const sessionId = '64da398b-da91-4619-a529-c4536ec1c8f6';
  const otherId = '75eb409c-eb02-4720-b630-d5647fd2d907';
  const logFile = path.join(scratch, 'refuse-home', 'session-state', sessionId, 'events.jsonl');

  const noStart = lines([copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Orphan message' })]);
  assert.throws(() => observationFor('copilot', logFile, noStart, emptyCounts()), /session\.start/);

  const badVersion = lines([copilotSessionStart(sessionId, { data: { version: 2 } })]);
  const badVersionObs = readSessionLog('copilot', badVersion, logFile);
  assert.equal(badVersionObs.recognized, false);

  const badProducer = lines([copilotSessionStart(sessionId, { data: { producer: 'other-agent' } })]);
  const badProducerObs = readSessionLog('copilot', badProducer, logFile);
  assert.equal(badProducerObs.recognized, false);

  const contradictory = lines([copilotSessionStart(sessionId), copilotSessionStart(otherId, { id: 'evt-start-2' })]);
  assert.equal(readSessionLog('copilot', contradictory, logFile).identity, 'contradictory');

  const pathMismatch = lines([copilotSessionStart(otherId)]);
  assert.equal(observationFor('copilot', logFile, pathMismatch, emptyCounts()).identity, 'contradictory');
});

test('Copilot counts evidenced completed manual compactions once and refuses or marks unobserved shapes', () => {
  const sessionId = '86fc51ad-fc13-4831-a741-e6758fe3e018';
  const logFile = path.join(scratch, 'compaction-home', 'session-state', sessionId, 'events.jsonl');
  const compactionComplete = (overrides = {}) => ({
    type: 'session.compaction_complete',
    id: overrides.id ?? 'evt-compact-1',
    parentId: 'evt-compact-start-1',
    timestamp: '2026-12-23T00:41:37.684Z',
    ...(overrides.agentId !== undefined ? { agentId: overrides.agentId } : {}),
    data: {
      success: true,
      outcome: 'applied',
      compactionAttemptId: '88041f8f-3d71-4035-aebf-bca27f0feec9',
      trigger: 'manual',
      execution: 'direct',
      checkpointNumber: 1,
      ...overrides.data,
    },
  });

  // 1. Start alone, failed, and subagent compaction records add 0; completed manual counts once across replay.
  const text = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Prompt before compaction' }),
    {
      type: 'session.compaction_start',
      id: 'evt-compact-start-1',
      parentId: 'u1',
      timestamp: '2026-12-23T00:41:33.738Z',
      data: { compactionAttemptId: '88041f8f-3d71-4035-aebf-bca27f0feec9', trigger: 'manual' },
    },
    compactionComplete({ id: 'evt-failed', data: { compactionAttemptId: 'att-fail', success: false } }),
    compactionComplete({ id: 'evt-sub-1', agentId: 'agent-1', data: { compactionAttemptId: 'att-sub-1' } }),
    compactionComplete({ id: 'evt-sub-2', data: { compactionAttemptId: 'att-sub-2', source: 'agent-explore' } }),
    compactionComplete(),
    compactionComplete({ id: 'evt-compact-1-replay' }), // same compactionAttemptId replayed
  ]);
  const observation = readSessionLog('copilot', text, logFile);
  const counts = mergeObservation(emptyCounts(), { engine: 'copilot', log: logFile, observation });
  const report = assessSuccession(counts, { 'compaction-threshold': 1, 'turn-threshold': 40 });
  assert.equal(report.compactions.count, 1);
  assert.equal(report.compactions.observable, true);
  assert.equal(report.compactions.unobservable, undefined);
  assert.equal(report.due, true);
  assert.deepEqual(report.reasons, ['completed compactions 1 of 1']);

  // 2. Fallback to trimmed record id when compactionAttemptId is absent/blank.
  const fallbackText = lines([
    copilotSessionStart(sessionId),
    compactionComplete({ id: '  evt-compact-fallback  ', data: { compactionAttemptId: '   ' } }),
  ]);
  const fallbackObs = readSessionLog('copilot', fallbackText, logFile);
  assert.deepEqual(
    fallbackObs.compactions.map((c) => c.id),
    ['evt-compact-fallback'],
  );

  // 3. Unobserved trigger (e.g. synthetic "auto") does not count silently and marks compactions unobservable while preserving established count.
  const autoText = `${text}${lines([
    compactionComplete({ id: 'evt-auto-1', data: { compactionAttemptId: 'att-auto-1', trigger: 'auto' } }),
  ])}`;
  const autoObs = readSessionLog('copilot', autoText, logFile);
  const autoCounts = mergeObservation(counts, { engine: 'copilot', log: logFile, observation: autoObs });
  const autoReport = assessSuccession(autoCounts, { 'compaction-threshold': 3, 'turn-threshold': 40 });
  assert.equal(autoReport.compactions.count, 1);
  assert.equal(autoReport.compactions.observable, false);
  assert.match(autoReport.compactions.unobservable, /unobserved trigger "auto"/);

  // Unobserved string outcomes (empty, synthetic "skipped", "partial", or "skipped" without success)
  // and missing outcome/success are reported as not established while preserving established counts.
  for (const data of [
    { outcome: undefined },
    { success: undefined },
    { outcome: '' },
    { outcome: 'skipped' },
    { outcome: 'partial' },
    { success: undefined, outcome: 'skipped' },
  ]) {
    const unclear = readSessionLog(
      'copilot',
      `${text}${lines([compactionComplete({ id: 'evt-unclear', data: { compactionAttemptId: 'att-unclear', ...data } })])}`,
      logFile,
    );
    assert.equal(unclear.compactions.length, 1);
    const { success, outcome } = { success: true, outcome: 'applied', ...data };
    assert.ok(
      unclear.compactionsUnobservable?.endsWith(
        `unobserved result: success ${JSON.stringify(success)}, outcome ${JSON.stringify(outcome)}`,
      ),
      `${JSON.stringify(data)}: ${unclear.compactionsUnobservable}`,
    );
  }

  // A completion with the synthetic "auto" trigger and no usable identity stays unobservable and keeps turn counting active.
  const autoNoId = readSessionLog(
    'copilot',
    `${text}${lines([
      compactionComplete({ id: '   ', data: { compactionAttemptId: '', trigger: 'auto' } }),
      copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Prompt after auto compaction' }),
    ])}`,
    logFile,
  );
  assert.equal(autoNoId.compactions.length, 1);
  assert.match(autoNoId.compactionsUnobservable, /unobserved trigger "auto"/);
  assert.deepEqual(
    autoNoId.turns.map((turn) => turn.id),
    ['m1', 'm2'],
  );
  assert.equal(autoNoId.turnsUnverified, undefined);

  // 4. Malformed data or missing both compactionAttemptId and id on an evidenced completion refuses without changing counts.
  for (const bad of [
    { type: 'session.compaction_complete', id: 'evt-nodata', parentId: 'u1' },
    compactionComplete({ id: '   ', data: { compactionAttemptId: '' } }),
  ]) {
    assert.throws(
      () => readSessionLog('copilot', `${text}${JSON.stringify(bad)}\n`, logFile),
      /session\.compaction_complete/,
    );
  }

  // Other engines keep reporting observable compactions.
  const claudeLog = path.join(scratch, 'claude-home', `${'97ad62be-ad24-4942-b852-f7869af4f129'}.jsonl`);
  const claudeText = lines([
    {
      type: 'user',
      sessionId: '97ad62be-ad24-4942-b852-f7869af4f129',
      uuid: 'c1',
      parentUuid: null,
      message: { content: 'hi' },
    },
  ]);
  const claudeCounts = mergeObservation(emptyCounts(), {
    engine: 'claude',
    log: claudeLog,
    observation: readSessionLog('claude', claudeText, claudeLog),
  });
  const claudeReport = assessSuccession(claudeCounts, { 'compaction-threshold': 1, 'turn-threshold': 40 });
  assert.equal(claudeReport.compactions.observable, true);
  assert.equal(claudeReport.compactions.unobservable, undefined);
});

test('Copilot counts applied root threshold compactions alongside manual with replay, fallback and exclusion rules', () => {
  const sessionId = '4b2f6a8c-1d3e-4f5a-8b9c-0d1e2f3a4b5c';
  const logFile = path.join(scratch, 'threshold-home', 'session-state', sessionId, 'events.jsonl');
  const compactionComplete = (overrides = {}) => ({
    type: 'session.compaction_complete',
    id: overrides.id ?? 'evt-threshold-1',
    parentId: 'evt-compact-start-1',
    timestamp: '2026-12-29T00:16:10.000Z',
    ...(overrides.agentId !== undefined ? { agentId: overrides.agentId } : {}),
    data: {
      success: true,
      outcome: 'applied',
      compactionAttemptId: 'att-threshold-1',
      trigger: 'threshold',
      ...overrides.data,
    },
  });

  // Mixed manual + threshold completions count once each across replay; failed and subagent threshold records add 0.
  const mixedText = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Prompt before compaction' }),
    {
      type: 'session.compaction_start',
      id: 'evt-compact-start-1',
      parentId: 'u1',
      timestamp: '2026-12-29T00:16:05.000Z',
      data: { compactionAttemptId: 'att-threshold-1', trigger: 'threshold' },
    },
    compactionComplete({ id: 'evt-thr-fail', data: { compactionAttemptId: 'att-thr-fail', success: false } }),
    compactionComplete({ id: 'evt-thr-sub-1', agentId: 'agent-1', data: { compactionAttemptId: 'att-thr-sub-1' } }),
    compactionComplete({
      id: 'evt-thr-sub-2',
      data: { compactionAttemptId: 'att-thr-sub-2', source: 'agent-explore' },
    }),
    compactionComplete({ id: 'evt-manual-1', data: { compactionAttemptId: 'att-manual-1', trigger: 'manual' } }),
    compactionComplete({
      id: 'evt-threshold-1',
      data: { compactionAttemptId: 'att-threshold-1', trigger: 'threshold' },
    }),
    compactionComplete({
      id: 'evt-threshold-1-replay',
      data: { compactionAttemptId: 'att-threshold-1', trigger: 'threshold' },
    }),
  ]);
  const observation = readSessionLog('copilot', mixedText, logFile);
  const counts = mergeObservation(emptyCounts(), { engine: 'copilot', log: logFile, observation });
  const report = assessSuccession(counts, { 'compaction-threshold': 2, 'turn-threshold': 40 });
  assert.equal(report.compactions.count, 2);
  assert.equal(report.compactions.observable, true);
  assert.equal(report.compactions.unobservable, undefined);
  assert.equal(report.due, true);
  assert.deepEqual(report.reasons, ['completed compactions 2 of 2']);

  // Fallback to trimmed record id when compactionAttemptId is blank/absent on a threshold completion.
  const fallbackText = lines([
    copilotSessionStart(sessionId),
    compactionComplete({ id: '  evt-threshold-fallback  ', data: { compactionAttemptId: '   ' } }),
  ]);
  assert.deepEqual(
    readSessionLog('copilot', fallbackText, logFile).compactions.map((c) => c.id),
    ['evt-threshold-fallback'],
  );

  // Threshold completion with unobserved outcome does not count and marks compactions unobservable.
  const skippedObs = readSessionLog(
    'copilot',
    `${mixedText}${lines([compactionComplete({ id: 'evt-thr-skip', data: { compactionAttemptId: 'att-thr-skip', outcome: 'skipped' } })])}`,
    logFile,
  );
  assert.equal(skippedObs.compactions.length, 2);
  assert.match(skippedObs.compactionsUnobservable, /unobserved result: success true, outcome "skipped"/);

  // Threshold completion without usable compactionAttemptId or id refuses without changing counts.
  assert.throws(
    () =>
      readSessionLog(
        'copilot',
        `${mixedText}${lines([compactionComplete({ id: '   ', data: { compactionAttemptId: '' } })])}`,
        logFile,
      ),
    /session\.compaction_complete/,
  );

  // Unobserved trigger (e.g. "auto") still marks compactions unobservable while keeping manual + threshold count.
  const autoObs = readSessionLog(
    'copilot',
    `${mixedText}${lines([compactionComplete({ id: 'evt-auto-1', data: { compactionAttemptId: 'att-auto-1', trigger: 'auto' } })])}`,
    logFile,
  );
  assert.equal(autoObs.compactions.length, 2);
  assert.match(autoObs.compactionsUnobservable, /unobserved trigger "auto"/);
});

test('Copilot succession reports the producer version of the latest observation', () => {
  const sessionId = 'a8be73cf-0e35-4a53-8c96-08989af5a131';
  const logFile = path.join(scratch, 'version-home', 'session-state', sessionId, 'events.jsonl');
  const observe = (counts, version) =>
    mergeObservation(counts, {
      engine: 'copilot',
      log: logFile,
      observation: readSessionLog(
        'copilot',
        lines([
          copilotSessionStart(sessionId, { data: { copilotVersion: version } }),
          copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Prompt' }),
        ]),
        logFile,
      ),
    });
  const limits = { 'compaction-threshold': 3, 'turn-threshold': 40 };
  let counts = observe(emptyCounts(), '1.0.117');
  assert.equal(assessSuccession(counts, limits).producerVersion, '1.0.117');
  counts = observe(counts, '1.0.128');
  assert.equal(assessSuccession(counts, limits).producerVersion, '1.0.128');
});

test('Copilot observer enforces malformed-record refusal and usable-ID boundaries', () => {
  const sessionId = 'b9cf84da-1f46-5b64-9d07-19090af6b242';
  const workDir = path.join(scratch, 'malformed-record-boundaries');
  const logFile = path.join(workDir, 'session-state', sessionId, 'events.jsonl');
  const countsFile = path.join(workDir, 'counts.json');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });

  const seedText = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u-seed', messageId: 'msg-seed', content: 'Seed prompt' }),
  ]);
  const seedCounts = mergeObservation(emptyCounts(), {
    engine: 'copilot',
    log: logFile,
    observation: observationFor('copilot', logFile, seedText, emptyCounts()),
  });
  writeCounts(countsFile, seedCounts);
  const priorCountsBytes = fs.readFileSync(countsFile, 'utf8');

  // 1. Non-object JSON lines (null, array) refuse and leave prior counts.json unchanged.
  for (const badLine of ['null', '[1,2,3]']) {
    const badText = `${seedText}${badLine}\n`;
    assert.throws(
      () => observationFor('copilot', logFile, badText, readCounts(countsFile)),
      /line 3/,
      `expected non-object JSON line ${badLine} to be refused`,
    );
    assert.equal(fs.readFileSync(countsFile, 'utf8'), priorCountsBytes);
  }

  // 2. user.message with missing or non-object data refuses and leaves prior counts.json unchanged.
  for (const badRecord of [
    { type: 'user.message', id: 'u-nodata', parentId: 'u-seed', timestamp: '2026-12-21T10:01:00.000Z' },
    { type: 'user.message', id: 'u-strdata', parentId: 'u-seed', timestamp: '2026-12-21T10:01:00.000Z', data: 'bad' },
    { type: 'user.message', id: 'u-arrdata', parentId: 'u-seed', timestamp: '2026-12-21T10:01:00.000Z', data: [] },
  ]) {
    const badText = `${seedText}${JSON.stringify(badRecord)}\n`;
    assert.throws(
      () => observationFor('copilot', logFile, badText, readCounts(countsFile)),
      /line 3/,
      `expected malformed user.message.data to be refused`,
    );
    assert.equal(fs.readFileSync(countsFile, 'utf8'), priorCountsBytes);
  }

  // 3. Whitespace-only data.messageId with valid value.id falls back to trimmed value.id
  //    and survives a writeCounts -> readCounts -> second observation round-trip.
  const wsFallbackText = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: '  u-ws-fallback  ', messageId: '   ', content: 'Whitespace messageId prompt' }),
  ]);
  const wsObs = observationFor('copilot', logFile, wsFallbackText, emptyCounts());
  assert.deepEqual(
    wsObs.turns.map((t) => t.id),
    ['u-ws-fallback'],
  );
  const wsCountsFile = path.join(workDir, 'ws-counts.json');
  const wsCounts1 = mergeObservation(emptyCounts(), { engine: 'copilot', log: logFile, observation: wsObs });
  writeCounts(wsCountsFile, wsCounts1);
  const wsCountsReloaded = readCounts(wsCountsFile);
  const wsCounts2 = mergeObservation(wsCountsReloaded, {
    engine: 'copilot',
    log: logFile,
    observation: observationFor('copilot', logFile, wsFallbackText, wsCountsReloaded),
  });
  assert.deepEqual(wsCounts2.sessions[0].turns, { count: 1, ids: ['u-ws-fallback'] });

  // 4. Counted idle prompt with both messageId and id missing or whitespace-only refuses
  //    (no line-digest fallback; prior counts.json unchanged).
  for (const noIdRecord of [
    copilotUserMessage({ id: '   ', messageId: '  ', content: 'Blank ids' }),
    copilotUserMessage({ id: undefined, messageId: undefined, content: 'Missing ids' }),
  ]) {
    const badText = `${seedText}${JSON.stringify(noIdRecord)}\n`;
    assert.throws(
      () => observationFor('copilot', logFile, badText, readCounts(countsFile)),
      /line 3/,
      'expected counted idle prompt without usable ID to be refused',
    );
    assert.equal(fs.readFileSync(countsFile, 'utf8'), priorCountsBytes);
  }

  // 5. Unrecognized delivery with neither usable ID marks turnsUnverified without writing
  //    invalid IDs or losing established counts.
  const unknownDeliveryNoIdsText = `${seedText}${JSON.stringify(
    copilotUserMessage({ id: '  ', messageId: '  ', content: 'Steered without ids', delivery: 'steer' }),
  )}\n`;
  const unverifiedObs = observationFor('copilot', logFile, unknownDeliveryNoIdsText, readCounts(countsFile));
  assert.ok(typeof unverifiedObs.turnsUnverified === 'string' && unverifiedObs.turnsUnverified.length > 0);
  const mergedUnverified = mergeObservation(readCounts(countsFile), {
    engine: 'copilot',
    log: logFile,
    observation: unverifiedObs,
  });
  const unverifiedCountsFile = path.join(workDir, 'unverified-counts.json');
  writeCounts(unverifiedCountsFile, mergedUnverified);
  const reloadedUnverified = readCounts(unverifiedCountsFile);
  assert.deepEqual(reloadedUnverified.sessions[0].turns, { count: 1, ids: ['msg-seed'] });

  // 6. Structurally valid unknown record type is ignored cleanly.
  const unknownTypeText = `${seedText}${JSON.stringify({
    type: 'copilot.future.telemetry',
    id: 'fut-1',
    parentId: 'u-seed',
    timestamp: '2026-12-21T10:02:00.000Z',
    data: { metric: 42 },
  })}\n`;
  const unknownTypeObs = observationFor('copilot', logFile, unknownTypeText, readCounts(countsFile));
  assert.equal(unknownTypeObs.turnsUnverified, undefined);
  assert.deepEqual(
    unknownTypeObs.turns.map((t) => t.id),
    ['msg-seed'],
  );
});

test('Copilot observation refuses a copied log outside session-state/<id>/events.jsonl through the library and CLI', () => {
  const sessionId = '6f0c1b6e-6d0a-4c43-9a51-2a8b9f3e1d27';
  const workDir = path.join(scratch, 'copied-log');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(copilotHome, 'session-state'), { recursive: true });
  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const text = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Original task' }),
  ]);
  const copies = [
    path.join(workDir, 'events.jsonl'),
    path.join(workDir, sessionId, 'events.jsonl'),
    path.join(workDir, 'session-state', sessionId, 'copy.jsonl'),
  ];
  for (const copy of copies) {
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, text);
    assert.throws(() => observationFor('copilot', copy, text, emptyCounts()), /session-state/, copy);
    assert.throws(() => readSessionLog('copilot', text, copy), /session-state/, copy);

    const countsFile = path.join(workDir, `counts-${copies.indexOf(copy)}.json`);
    const absent = spawnSync(
      process.execPath,
      [
        cli,
        'observe',
        '--engine',
        'copilot',
        '--log',
        copy,
        '--counts',
        countsFile,
        '--compaction-threshold',
        '1',
        '--turn-threshold',
        '1',
      ],
      { encoding: 'utf8', env: childEnv },
    );
    assert.equal(absent.status, 1, absent.stderr);
    assert.match(absent.stderr, /session-state/);
    assert.equal(fs.existsSync(countsFile), false, 'a refused observation writes no counts');

    writeCounts(countsFile, emptyCounts());
    const before = fs.readFileSync(countsFile, 'utf8');
    const existing = spawnSync(
      process.execPath,
      [
        cli,
        'observe',
        '--engine',
        'copilot',
        '--log',
        copy,
        '--counts',
        countsFile,
        '--compaction-threshold',
        '1',
        '--turn-threshold',
        '1',
      ],
      { encoding: 'utf8', env: childEnv },
    );
    assert.equal(existing.status, 1, existing.stderr);
    assert.equal(fs.readFileSync(countsFile, 'utf8'), before, 'a refused observation leaves counts unchanged');
  }

  // A log in another session's directory still reports the contradiction rather than a path refusal.
  const otherId = '0d7e3a52-8c11-4f3a-b5d4-7c2e9a1f6b80';
  const misplaced = path.join(workDir, 'session-state', otherId, 'events.jsonl');
  assert.equal(observationFor('copilot', misplaced, text, emptyCounts()).identity, 'contradictory');
});

test('Copilot reads refuse malformed UTF-8 across direct observe, chain observe, currentSession, and locateLog', () => {
  const sessionId = 'c1d2e3f4-1111-4222-8333-444455556666';
  const workDir = path.join(scratch, 'malformed-utf8');
  const copilotHome = path.join(workDir, 'copilot-home');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });

  const logFile = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });

  // Seed counts from a valid log first so unchanged-counts assertions are meaningful.
  const seedLine = `${JSON.stringify(copilotSessionStart(sessionId))}\n`;
  const validPrompt = `${JSON.stringify(copilotUserMessage({ id: 'u0', messageId: 'msg-seed', content: 'Seed' }))}\n`;
  fs.writeFileSync(logFile, seedLine + validPrompt);

  const countsFile = path.join(workDir, 'counts.json');
  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const seedRun = spawnSync(
    process.execPath,
    [
      cli,
      'observe',
      '--engine',
      'copilot',
      '--log',
      logFile,
      '--counts',
      countsFile,
      '--compaction-threshold',
      '3',
      '--turn-threshold',
      '2',
    ],
    { encoding: 'utf8', env: childEnv },
  );
  assert.equal(seedRun.status, 0, seedRun.stderr);
  const seededCountsBytes = fs.readFileSync(countsFile, 'utf8');

  // Initialize a chain on the valid log before appending malformed bytes.
  const host = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, platform: process.platform };
  const caller = currentSession({ engine: 'copilot', session: sessionId, log: logFile, host });
  const chain = initialize({
    caller,
    workspace,
    task: 'utf8 check',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });
  const chainCountsBefore = fs.readFileSync(chain.counts, 'utf8');

  // Build two idle prompts whose messageIds differ only in invalid UTF-8 bytes (0xff vs 0xfe).
  const p1 = Buffer.concat([
    Buffer.from(
      '{"type":"user.message","id":"u1","parentId":"evt-start-1","timestamp":"2026-12-21T10:00:02.000Z","data":{"content":"First","messageId":"msg-',
    ),
    Buffer.from([0xff]),
    Buffer.from('","delivery":"idle"}}\n'),
  ]);
  const p2 = Buffer.concat([
    Buffer.from(
      '{"type":"user.message","id":"u2","parentId":"u1","timestamp":"2026-12-21T10:00:03.000Z","data":{"content":"Second","messageId":"msg-',
    ),
    Buffer.from([0xfe]),
    Buffer.from('","delivery":"idle"}}\n'),
  ]);
  fs.writeFileSync(logFile, Buffer.concat([Buffer.from(seedLine), p1, p2]));

  // 1. Direct CLI observe refuses invalid UTF-8 (preventing ID collapse) and leaves counts.json byte-identical.
  const direct = spawnSync(
    process.execPath,
    [
      cli,
      'observe',
      '--engine',
      'copilot',
      '--log',
      logFile,
      '--counts',
      countsFile,
      '--compaction-threshold',
      '3',
      '--turn-threshold',
      '2',
    ],
    { encoding: 'utf8', env: childEnv },
  );
  assert.equal(direct.status, 1, `expected refusal, got status ${direct.status}: ${direct.stdout}`);
  assert.match(direct.stderr, /UTF-8/i);
  assert.match(direct.stderr, /observe again/i);
  assert.equal(fs.readFileSync(countsFile, 'utf8'), seededCountsBytes);

  // 2. Chain observe refuses invalid UTF-8 and leaves chain counts.json byte-identical.
  assert.throws(() => update(chain.root, caller, 'observe', {}, host), /UTF-8/i);
  assert.equal(fs.readFileSync(chain.counts, 'utf8'), chainCountsBefore);

  // 3. currentSession refuses invalid UTF-8 on the target log.
  assert.throws(() => currentSession({ engine: 'copilot', session: sessionId, log: logFile, host }), /UTF-8/i);

  // 4. locateLog refuses a corrupt known-ID target, and marker scan excludes unrelated corrupt logs without aborting.
  assert.throws(
    () =>
      locateLog({
        engine: 'copilot',
        home,
        env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
        session: sessionId,
      }),
    /UTF-8/i,
  );

  const validSessionId = 'd2e3f4a5-2222-4333-8444-555566667777';
  const marker = 'aw-coordinator-session-utf8-marker-0001';
  const validLogFile = path.join(copilotHome, 'session-state', validSessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(validLogFile), { recursive: true });
  fs.writeFileSync(
    validLogFile,
    lines([
      copilotSessionStart(validSessionId),
      copilotUserMessage({ id: 'uv1', messageId: 'mv1', content: `Valid prompt ${marker}` }),
    ]),
  );
  const located = locateLog({
    engine: 'copilot',
    home,
    env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
    marker,
  });
  assert.equal(located.log, validLogFile);
  assert.equal(located.session, validSessionId);
  assert.ok(
    located.excluded.some((e) => e.log === logFile && /UTF-8/i.test(e.reason)),
    `expected corrupt log in excluded, got ${JSON.stringify(located.excluded)}`,
  );
});

test('Copilot locateLog inspects only session-state/<id>/events.jsonl, not nested or unrelated session directories', (t) => {
  const sessionId = 'e3f4a5b6-3333-4444-8555-666677778888';
  const unrelatedId = 'f4a5b6c7-4444-4555-8666-777788889999';
  const marker = 'aw-coordinator-session-direct-child-0001';
  const home = path.join(scratch, 'direct-child-home');
  const copilotHome = path.join(scratch, 'direct-child-copilot-home');
  const env = { LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const root = path.join(copilotHome, 'session-state');
  const text = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Task prompt with ${marker}` }),
  ]);
  const logFile = path.join(root, sessionId, 'events.jsonl');
  // A nested copy of the session's own log, shaped like a real one.
  const nested = path.join(root, sessionId, 'checkpoints', 'session-state', sessionId, 'events.jsonl');
  for (const file of [logFile, nested]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const locate = (by) => locateLog({ engine: 'copilot', home, env, ...by });
  for (const by of [{ session: sessionId }, { session: sessionId.toUpperCase() }, { marker }]) {
    const found = locate(by);
    assert.equal(found.log, logFile);
    assert.deepEqual(found.excluded, []);
  }

  if (process.platform === 'win32' || process.getuid?.() === 0) {
    t.diagnostic('unreadable-directory cases need enforced POSIX permissions');
    return;
  }
  const unrelated = path.join(root, unrelatedId);
  const unrelatedLog = path.join(unrelated, 'events.jsonl');
  fs.mkdirSync(unrelated);
  fs.writeFileSync(unrelatedLog, lines([copilotSessionStart(unrelatedId)]));
  const checkpoints = path.join(root, sessionId, 'checkpoints');
  try {
    fs.chmodSync(unrelated, 0o000);
    fs.chmodSync(checkpoints, 0o000);
    const byId = locate({ session: sessionId });
    assert.equal(byId.log, logFile);
    assert.deepEqual(byId.excluded, []);
    const byMarker = locate({ marker });
    assert.equal(byMarker.log, logFile);
    assert.deepEqual(
      byMarker.excluded.map((entry) => entry.log),
      [unrelatedLog],
    );
    assert.match(byMarker.excluded[0].reason, /EACCES/);
    // The requested session's own directory must be readable.
    assert.throws(() => locate({ session: unrelatedId }), /EACCES/);
  } finally {
    fs.chmodSync(unrelated, 0o700);
    fs.chmodSync(checkpoints, 0o700);
  }
});

test('Copilot excludes only the exact empty root memory record from turn counting while preserving every deviation', () => {
  const sessionId = 'c4d5e6f7-5555-4666-8777-888899990000';
  const logFile = path.join(scratch, 'memory-record-home', 'session-state', sessionId, 'events.jsonl');
  const exactMemory = (id, extraData = {}, extraTop = {}) => ({
    type: 'user.message',
    id,
    parentId: 'evt-start',
    timestamp: '2026-12-23T01:00:00.000Z',
    ...extraTop,
    data: {
      content: '',
      source: 'memory',
      ...extraData,
    },
  });

  // Exact empty root memory records (without attachments and with empty attachments array)
  // before and between idle prompts add no turn and keep turns verified through due threshold.
  const validLog = lines([
    copilotSessionStart(sessionId),
    exactMemory('mem-before'),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }),
    exactMemory('mem-between', { attachments: [] }),
    copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Second prompt' }),
    copilotUserMessage({ id: 'u3', messageId: 'm3', content: 'Third prompt' }),
  ]);
  const obs = readSessionLog('copilot', validLog, logFile);
  assert.deepEqual(
    obs.turns.map((turn) => turn.id),
    ['m1', 'm2', 'm3'],
  );
  assert.equal(obs.turnsUnverified, undefined);
  const counts = mergeObservation(emptyCounts(), { engine: 'copilot', log: logFile, observation: obs });
  const assessment = assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 3 });
  assert.equal(assessment.turns.count, 3);
  assert.equal(assessment.turns.verified, undefined, 'only an unverified observation carries the field');
  assert.equal(assessment.turns.unverified, undefined);
  assert.equal(assessment.due, true);
  assert.deepEqual(assessment.reasons, ['turns 3 of 3']);

  // Subagent record with source "memory" stays classified as subagent, not memory.
  const subagentClassify = copilotMessageClassifier();
  assert.equal(subagentClassify(exactMemory('mem-sub', {}, { agentId: 'sub-agent-1' }), 2, logFile).kind, 'subagent');
  assert.equal(subagentClassify(exactMemory('mem-exact'), 3, logFile).kind, 'memory');

  // Deviations from the exact empty root memory shape follow ordinary delivery and identity rules;
  // those without a recognized delivery remain unrecognized and leave turns unverified.
  const deviations = [
    ['non-empty content', exactMemory('d1', { content: 'Remember this' })],
    ['whitespace content', exactMemory('d2', { content: ' ' })],
    ['non-string content', exactMemory('d3', { content: null })],
    ['present delivery', exactMemory('d4', { delivery: 'queued' })],
    ['null delivery', exactMemory('d5', { delivery: null })],
    ['blank delivery', exactMemory('d6', { delivery: '' })],
    ['present messageId', exactMemory('d7', { messageId: 'm-mem' })],
    ['blank messageId', exactMemory('d8', { messageId: '' })],
    ['present originatingMessageId', exactMemory('d9', {}, { __copilotOriginatingMessageId: 'm1' })],
    ['blank originatingMessageId', exactMemory('d10', {}, { __copilotOriginatingMessageId: '' })],
    ['non-empty attachments', exactMemory('d11', { attachments: [{ type: 'file', path: 'a.txt' }] })],
    ['null attachments', exactMemory('d12', { attachments: null })],
    ['object attachments', exactMemory('d13', { attachments: {} })],
    ['other source', exactMemory('d14', { source: 'system' })],
    ['missing source', { type: 'user.message', id: 'd15', parentId: 'evt-start', data: { content: '' } }],
  ];
  for (const [label, record] of deviations) {
    const classify = copilotMessageClassifier();
    assert.equal(classify(record, 2, logFile).kind, 'unrecognized', `${label} must classify as unrecognized`);
    const badObs = readSessionLog(
      'copilot',
      lines([
        copilotSessionStart(sessionId),
        record,
        copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }),
      ]),
      logFile,
    );
    assert.ok(badObs.turnsUnverified, `${label} must leave turns unverified`);
  }

  // Memory-source records with recognized deliveries follow ordinary delivery and identity rules.
  const idleWithIdObs = readSessionLog(
    'copilot',
    lines([
      copilotSessionStart(sessionId),
      exactMemory('mem-idle', { content: 'Idle memory prompt', delivery: 'idle', messageId: 'm-mem-idle' }),
    ]),
    logFile,
  );
  assert.deepEqual(
    idleWithIdObs.turns.map((turn) => turn.id),
    ['m-mem-idle'],
  );
  assert.equal(idleWithIdObs.turnsUnverified, undefined);

  assert.throws(
    () =>
      readSessionLog(
        'copilot',
        lines([
          copilotSessionStart(sessionId),
          exactMemory('', { content: 'Idle memory without id', delivery: 'idle' }),
        ]),
        logFile,
      ),
    /no usable messageId or id/,
  );

  const queuedOriginObs = readSessionLog(
    'copilot',
    lines([
      copilotSessionStart(sessionId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }),
      exactMemory(
        'mem-queued',
        { content: 'Queued memory text', delivery: 'queued', messageId: 'm-mem-queued' },
        { __copilotOriginatingMessageId: 'm1' },
      ),
    ]),
    logFile,
  );
  assert.deepEqual(
    queuedOriginObs.turns.map((turn) => turn.id),
    ['m1'],
  );
  assert.equal(queuedOriginObs.turnsUnverified, undefined);
});

test('Copilot currentSession and CLI observe enforce canonical effective-home session-state containment', () => {
  const sessionId = '7a1b2c3d-4e5f-4678-9abc-def012345678';
  const linkSessionId = '8b2c3d4e-5f6a-4789-abcd-ef0123456789';
  const workDir = path.join(scratch, 'canonical-home-check');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const otherHome = path.join(workDir, 'other-home');
  const emptyHome = path.join(workDir, 'empty-home');
  const linkedHome = path.join(workDir, 'linked-copilot-home');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(copilotHome, 'session-state', sessionId), { recursive: true });
  fs.mkdirSync(path.join(otherHome, 'session-state', sessionId), { recursive: true });
  fs.mkdirSync(emptyHome, { recursive: true });
  fs.symlinkSync(copilotHome, linkedHome, 'dir');

  const genuineText = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }),
    copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Second prompt' }),
  ]);
  const staleText = lines([
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }),
  ]);

  const genuineLog = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  const nestedCopy = path.join(
    copilotHome,
    'session-state',
    sessionId,
    'checkpoints',
    'session-state',
    sessionId,
    'events.jsonl',
  );
  const backupCopy = path.join(otherHome, 'session-state', sessionId, 'events.jsonl');
  fs.writeFileSync(genuineLog, genuineText);
  fs.mkdirSync(path.dirname(nestedCopy), { recursive: true });
  fs.writeFileSync(nestedCopy, staleText);
  fs.writeFileSync(backupCopy, staleText);

  // Escaping events.jsonl symlink inside a real <uuid> directory under the effective session-state.
  const escapingTarget = path.join(otherHome, 'session-state', linkSessionId, 'events.jsonl');
  const escapingLink = path.join(copilotHome, 'session-state', linkSessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(escapingTarget), { recursive: true });
  fs.mkdirSync(path.dirname(escapingLink), { recursive: true });
  fs.writeFileSync(
    escapingTarget,
    lines([
      copilotSessionStart(linkSessionId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Escaping copy' }),
    ]),
  );
  fs.symlinkSync(escapingTarget, escapingLink);

  const host = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, platform: process.platform };
  const linkedHost = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: linkedHome }, platform: process.platform };
  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const linkedEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: linkedHome };
  const countsFile = path.join(workDir, 'counts.json');

  const runObserve = (logPath, env = childEnv) =>
    spawnSync(
      process.execPath,
      [
        cli,
        'observe',
        '--engine',
        'copilot',
        '--log',
        logPath,
        '--counts',
        countsFile,
        '--compaction-threshold',
        '3',
        '--turn-threshold',
        '5',
      ],
      { encoding: 'utf8', env },
    );

  // Genuine supplied log and linked/aliased COPILOT_HOME are accepted.
  assert.equal(currentSession({ engine: 'copilot', session: sessionId, log: genuineLog, host }).log, genuineLog);
  assert.equal(
    currentSession({
      engine: 'copilot',
      session: sessionId,
      log: path.join(linkedHome, 'session-state', sessionId, 'events.jsonl'),
      host: linkedHost,
    }).log,
    genuineLog,
  );
  const okRun = runObserve(genuineLog);
  assert.equal(okRun.status, 0, okRun.stderr);
  const okLinkedRun = runObserve(path.join(linkedHome, 'session-state', sessionId, 'events.jsonl'), linkedEnv);
  assert.equal(okLinkedRun.status, 0, okLinkedRun.stderr);
  const countsBefore = fs.readFileSync(countsFile, 'utf8');

  const expectedRoot = path.join(copilotHome, 'session-state');
  const expectedRemedy =
    "If this session belongs to another Copilot home, set COPILOT_HOME to that home for this command; use the session's own home rather than a copied log.";

  // Nested checkpoint copy, backup-home copy, and escaping events.jsonl symlink are refused by both entry points.
  for (const [label, badLog, badSession] of [
    ['nested checkpoint copy', nestedCopy, sessionId],
    ['backup-home copy', backupCopy, sessionId],
    ['escaping events.jsonl symlink (explicit)', escapingLink, linkSessionId],
  ]) {
    assert.throws(
      () => currentSession({ engine: 'copilot', session: badSession, log: badLog, host }),
      (error) =>
        error.message.includes(expectedRoot) &&
        /counts are unchanged/i.test(error.message) &&
        error.message.includes(expectedRemedy),
      `currentSession must refuse ${label} with COPILOT_HOME recovery guidance`,
    );
    const cliResult = runObserve(badLog);
    assert.equal(cliResult.status, 1, `CLI observe must refuse ${label}`);
    assert.ok(cliResult.stderr.includes(expectedRoot), `${label} stderr must name checked session-state directory`);
    assert.match(cliResult.stderr, /counts are unchanged/i, `${label} stderr must confirm counts are unchanged`);
    assert.ok(cliResult.stderr.includes(expectedRemedy), `${label} stderr must include COPILOT_HOME recovery guidance`);
    assert.equal(fs.readFileSync(countsFile, 'utf8'), countsBefore, `${label} must leave counts unchanged`);
  }

  // Discovery without --log also refuses an escaping events.jsonl symlink in currentSession.
  assert.throws(
    () =>
      currentSession({
        engine: 'copilot',
        session: linkSessionId,
        host: {
          home,
          env: { COPILOT_HOME: copilotHome, COPILOT_AGENT_SESSION_ID: linkSessionId },
          platform: process.platform,
        },
      }),
    (error) =>
      error.message.includes(expectedRoot) &&
      /counts are unchanged/i.test(error.message) &&
      error.message.includes(expectedRemedy),
    'currentSession discovery must refuse escaping events.jsonl symlink',
  );

  // Missing session-state directory is refused by both entry points.
  const missingRoot = path.join(emptyHome, 'session-state');
  const missingHost = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: emptyHome }, platform: process.platform };
  const missingEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: emptyHome };
  assert.throws(
    () => currentSession({ engine: 'copilot', session: sessionId, log: genuineLog, host: missingHost }),
    (error) =>
      error.message.includes(missingRoot) &&
      /counts are unchanged/i.test(error.message) &&
      error.message.includes(expectedRemedy),
    'currentSession must refuse missing session-state root',
  );
  const missingCli = runObserve(genuineLog, missingEnv);
  assert.equal(missingCli.status, 1, 'CLI observe must refuse missing session-state root');
  assert.ok(missingCli.stderr.includes(missingRoot), 'missing root stderr must name checked session-state directory');
  assert.match(missingCli.stderr, /counts are unchanged/i);
  assert.ok(missingCli.stderr.includes(expectedRemedy), 'missing root stderr must include COPILOT_HOME guidance');
  assert.equal(fs.readFileSync(countsFile, 'utf8'), countsBefore);

  // Invalid COPILOT_HOME is refused even when --log is explicitly supplied.
  for (const invalidHome of ['', '  /tmp/padded', 'relative/copilot']) {
    const invalidHost = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: invalidHome }, platform: process.platform };
    const invalidEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: invalidHome };
    assert.throws(
      () => currentSession({ engine: 'copilot', session: sessionId, log: genuineLog, host: invalidHost }),
      /COPILOT_HOME/,
      `currentSession must refuse invalid COPILOT_HOME ${JSON.stringify(invalidHome)}`,
    );
    const invalidCli = runObserve(genuineLog, invalidEnv);
    assert.equal(invalidCli.status, 1, `CLI observe must refuse invalid COPILOT_HOME ${JSON.stringify(invalidHome)}`);
    assert.match(invalidCli.stderr, /COPILOT_HOME/);
    assert.equal(fs.readFileSync(countsFile, 'utf8'), countsBefore);
  }
});

test('Copilot chain observation rereads its recorded log when the calling shell names another home', () => {
  const sessionId = '9c3d4e5f-6a7b-489a-8cde-f01234567890';
  const workDir = path.join(scratch, 'recorded-reread');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const workspace = path.join(workDir, 'workspace');
  const logFile = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  for (const dir of [home, workspace, path.dirname(logFile)]) fs.mkdirSync(dir, { recursive: true });
  const records = [
    copilotSessionStart(sessionId),
    copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }),
  ];
  fs.writeFileSync(logFile, lines(records));
  const host = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, platform: process.platform };
  const caller = currentSession({ engine: 'copilot', session: sessionId, log: logFile, host });
  const chain = initialize({
    caller,
    workspace,
    task: 'recorded reread',
    storage: 'external',
    compactions: 3,
    turns: 5,
    host,
  });

  fs.writeFileSync(
    logFile,
    lines([...records, copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Second prompt' })]),
  );
  update(chain.root, caller, 'observe', {}, { ...host, env: {} });
  assert.deepEqual(readCounts(chain.counts).sessions[0].turns.ids, ['m1', 'm2']);
});

test('Copilot counts become a lasting lower bound when a counted turn or compaction disappears from the log', () => {
  const sessionId = 'ad4e5f6a-7b8c-49ab-9def-012345678901';
  const logFile = path.join(scratch, 'lost-events-home', 'session-state', sessionId, 'events.jsonl');
  const start = copilotSessionStart(sessionId);
  const prompt = (n) => copilotUserMessage({ id: `u${n}`, messageId: `m${n}`, content: `Prompt ${n}` });
  const compaction = (n) => ({
    type: 'session.compaction_complete',
    id: `c${n}`,
    parentId: 'evt-start-1',
    timestamp: '2026-12-21T10:01:00.000Z',
    data: { success: true, outcome: 'applied', trigger: 'manual', compactionAttemptId: `att-${n}` },
  });
  const merge = (counts, records) =>
    mergeObservation(counts, {
      engine: 'copilot',
      log: logFile,
      observation: readSessionLog('copilot', lines(records), logFile),
    });
  const complete = [start, prompt(1), prompt(2), compaction(1), prompt(3)];
  const known = merge(emptyCounts(), complete);
  assert.equal(known.sessions[0].lowerBound, false);

  // Logs that still show every counted event stay exact, even when a new delivery is unfamiliar.
  const unfamiliar = copilotUserMessage({ id: 'u4', messageId: 'm4', content: 'Steering', delivery: 'steering' });
  for (const [label, records] of [
    ['replay', [...complete, ...complete.slice(1)]],
    ['append', [...complete, prompt(4), compaction(2)]],
    ['unfamiliar delivery', [...complete, unfamiliar]],
  ]) {
    const merged = merge(known, records);
    assert.equal(merged.sessions[0].lowerBound, false, label);
    assert.equal(Boolean(merged.sessions[0].turnsUnverified), label === 'unfamiliar delivery', label);
  }

  // Every loss below leaves session.start in place, so only the missing identity shows it.
  for (const [label, records] of [
    ['lost end', [start, prompt(1), prompt(2), compaction(1)]],
    ['lost middle', [start, prompt(1), compaction(1), prompt(3)]],
    ['lost compaction', [start, prompt(1), prompt(2), prompt(3)]],
    ['lost turn beside an unfamiliar delivery', [start, prompt(1), compaction(1), prompt(3), unfamiliar]],
  ]) {
    const shortened = merge(known, records);
    const [entry] = shortened.sessions;
    assert.equal(entry.lowerBound, true, label);
    assert.deepEqual(entry.turns, { count: 3, ids: ['m1', 'm2', 'm3'] }, label);
    assert.deepEqual(entry.compactions, { count: 1, ids: ['att-1'] }, label);

    // The mark survives storage and later logs, including one that shows the events again.
    const countsFile = path.join(scratch, 'lost-events-counts.json');
    writeCounts(countsFile, shortened);
    const appended = merge(readCounts(countsFile), [start, prompt(4)]);
    assert.equal(appended.sessions[0].turns.count, 4, label);
    assert.equal(merge(appended, [...complete, prompt(4)]).sessions[0].lowerBound, true, label);

    // Retained and new events still reach the limit together.
    const report = assessSuccession(appended, { 'compaction-threshold': 3, 'turn-threshold': 4 });
    assert.equal(report.due, true, label);
    assert.equal(report.lowerBound, true, label);
  }
});

test('Copilot direct CLI observe uses the resolved canonical path for identity and provenance across aliases', () => {
  const sessionA = 'be5f6a7b-8c9d-4abc-8ef0-123456789012';
  const sessionB = 'cf6a7b8c-9d0e-4bcd-9f01-234567890123';
  const workDir = path.join(scratch, 'alias-canonical-observe');
  const home = path.join(workDir, 'home');
  fs.mkdirSync(home, { recursive: true });

  // A Copilot home whose directory B holds a log recording `recorded`, reached
  // through an alias at directory A.
  const aliasedHome = (name, recorded, linkFile) => {
    const copilotHome = path.join(workDir, name);
    const dirA = path.join(copilotHome, 'session-state', sessionA);
    const target = path.join(copilotHome, 'session-state', sessionB, 'events.jsonl');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      lines([
        copilotSessionStart(recorded),
        copilotUserMessage({ id: 'u1', messageId: `${name}-m1`, content: 'Aliased prompt' }),
      ]),
    );
    if (linkFile) {
      fs.mkdirSync(dirA);
      fs.symlinkSync(target, path.join(dirA, 'events.jsonl'), 'file');
    } else {
      fs.symlinkSync(path.dirname(target), dirA, 'dir');
    }
    return { copilotHome, target, alias: path.join(dirA, 'events.jsonl') };
  };
  const observe = (copilotHome, log, countsFile) =>
    spawnSync(
      process.execPath,
      [
        cli,
        'observe',
        ...['--engine', 'copilot', '--log', log, '--counts', countsFile],
        ...['--compaction-threshold', '3', '--turn-threshold', '5'],
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
      },
    );

  for (const [kind, linkFile] of [
    ['directory', false],
    ['file', true],
  ]) {
    // The log in directory B records session A, so reading it through A must not hide the conflict.
    const conflict = aliasedHome(`${kind}-conflict`, sessionA, linkFile);
    const countsFile = path.join(workDir, `${kind}-counts.json`);
    const absent = observe(conflict.copilotHome, conflict.alias, countsFile);
    assert.equal(absent.status, 1, `${kind} alias to contradictory log must be refused; stdout: ${absent.stdout}`);
    assert.match(absent.stderr, /contradictory/i);
    assert.equal(fs.existsSync(countsFile), false, 'refused observation must not create counts.json');

    // An alias to a genuine session B log counts as B and records the log's own path.
    const genuine = aliasedHome(`${kind}-genuine`, sessionB, linkFile);
    const accepted = observe(genuine.copilotHome, genuine.alias, countsFile);
    assert.equal(accepted.status, 0, accepted.stderr);
    const viaAlias = readCounts(countsFile);
    assert.deepEqual(
      viaAlias.sessions.map(({ session, log, turns }) => ({ session, log, turns: turns.count })),
      [{ session: sessionB, log: genuine.target, turns: 1 }],
    );

    // The genuine path and a linked home reach the same session and record the same path.
    const linkedHome = path.join(workDir, `${kind}-linked-home`);
    fs.symlinkSync(genuine.copilotHome, linkedHome, 'dir');
    for (const [copilotHome, log] of [
      [genuine.copilotHome, genuine.target],
      [linkedHome, path.join(linkedHome, 'session-state', sessionB, 'events.jsonl')],
    ]) {
      const again = observe(copilotHome, log, countsFile);
      assert.equal(again.status, 0, again.stderr);
      const [entry, ...others] = readCounts(countsFile).sessions;
      assert.deepEqual(others, []);
      assert.equal(entry.log, genuine.target);
      assert.equal(entry.turns.count, 1);
    }

    // With counts already recorded, the refusal leaves the file as it was.
    const before = fs.readFileSync(countsFile, 'utf8');
    const existing = observe(conflict.copilotHome, conflict.alias, countsFile);
    assert.equal(existing.status, 1, `${kind} alias with existing counts must be refused`);
    assert.match(existing.stderr, /contradictory/i);
    assert.equal(fs.readFileSync(countsFile, 'utf8'), before);
  }
});

test('Copilot counts become a lasting lower bound when a reported unfamiliar delivery or compaction disappears', () => {
  const sessionId = 'd07b8c9d-0e1f-4cde-8a12-345678901234';
  const logFile = path.join(scratch, 'lost-unfamiliar-home', 'session-state', sessionId, 'events.jsonl');
  const start = copilotSessionStart(sessionId);
  const prompt = (n) => copilotUserMessage({ id: `u${n}`, messageId: `m${n}`, content: `Prompt ${n}` });
  const steering = copilotUserMessage({ id: 's1', messageId: 'sm1', content: 'Steering', delivery: 'steering' });
  const automatic = {
    type: 'session.compaction_complete',
    id: 'c1',
    parentId: 'evt-start-1',
    timestamp: '2026-12-21T10:01:00.000Z',
    data: { success: true, outcome: 'applied', trigger: 'auto', compactionAttemptId: 'att-1' },
  };
  const manual = (n) => ({
    type: 'session.compaction_complete',
    id: `mc${n}`,
    parentId: 'evt-start-1',
    timestamp: '2026-12-21T10:02:00.000Z',
    data: { success: true, outcome: 'applied', trigger: 'manual', compactionAttemptId: `m-att-${n}` },
  });
  const merge = (counts, records) =>
    mergeObservation(counts, {
      engine: 'copilot',
      log: logFile,
      observation: readSessionLog('copilot', lines(records), logFile),
    });

  // Every counted identity stays in the log, so only the cleared reason shows the loss.
  for (const [label, unfamiliar] of [
    ['delivery', [steering]],
    ['compaction', [automatic]],
    ['delivery and compaction', [steering, automatic]],
  ]) {
    const withUnfamiliar = [start, prompt(1), ...unfamiliar];
    const known = merge(merge(emptyCounts(), [start, prompt(1)]), withUnfamiliar);
    assert.equal(known.sessions[0].lowerBound, false, `${label} still in the log`);

    // Intact logs with appends and replays keep lowerBound false while the unfamiliar record stays.
    assert.equal(merge(known, [...withUnfamiliar, ...withUnfamiliar.slice(1)]).sessions[0].lowerBound, false, label);
    assert.equal(merge(known, [...withUnfamiliar, manual(1)]).sessions[0].lowerBound, false, label);

    const lost = merge(known, [start, prompt(1), prompt(2)]);
    const [entry] = lost.sessions;
    assert.equal(entry.lowerBound, true, `lost ${label}`);

    // The warnings clear and readable prompts count again.
    assert.equal(entry.turnsUnverified, undefined, label);
    assert.equal(entry.compactionsUnobservable, undefined, label);
    assert.deepEqual(entry.turns, { count: 2, ids: ['m1', 'm2'] }, label);

    // Neither storage, later prompts, manual compactions nor the record's return make the counts exact again.
    const countsFile = path.join(scratch, `lost-unfamiliar-${label.replaceAll(' ', '-')}.json`);
    writeCounts(countsFile, lost);
    const appended = merge(readCounts(countsFile), [start, prompt(1), prompt(2), prompt(3), manual(1)]);
    assert.equal(appended.sessions[0].lowerBound, true, `append after lost ${label}`);
    assert.equal(appended.sessions[0].turns.count, 3, label);
    assert.equal(appended.sessions[0].compactions.count, 1, label);
    assert.equal(merge(appended, [start, prompt(1), ...unfamiliar, prompt(2), prompt(3)]).sessions[0].lowerBound, true);

    // Later prompts and manual compactions can still reach each threshold, and existing due state is preserved.
    const turnDue = assessSuccession(appended, { 'compaction-threshold': 3, 'turn-threshold': 3 });
    assert.equal(turnDue.due, true, `turn threshold after lost ${label}`);
    assert.equal(turnDue.lowerBound, true, label);
    const compactionDue = assessSuccession(appended, { 'compaction-threshold': 1, 'turn-threshold': 5 });
    assert.equal(compactionDue.due, true, `compaction threshold after lost ${label}`);
    assert.equal(compactionDue.lowerBound, true, label);

    // Already due before loss stays due and becomes a lower bound after the unfamiliar record disappears.
    const alreadyDueBefore = merge(merge(emptyCounts(), [start, prompt(1), prompt(2)]), [
      start,
      prompt(1),
      prompt(2),
      ...unfamiliar,
    ]);
    assert.equal(assessSuccession(alreadyDueBefore, { 'compaction-threshold': 3, 'turn-threshold': 2 }).due, true);
    const alreadyDueAfter = merge(alreadyDueBefore, [start, prompt(1), prompt(2)]);
    const alreadyDueReport = assessSuccession(alreadyDueAfter, { 'compaction-threshold': 3, 'turn-threshold': 2 });
    assert.equal(alreadyDueReport.due, true, `already due preserved after lost ${label}`);
    assert.equal(alreadyDueReport.lowerBound, true, `already due lowerBound after lost ${label}`);
  }
});

test('Copilot locateLog admits canonical regular files before target stat or reads and currentSession resolves once', (t) => {
  const escapingId = 'e1111111-1111-4111-8111-111111111111';
  const validId = 'e2222222-2222-4222-8222-222222222222';
  const aliasId = 'e3333333-3333-4333-8333-333333333333';
  const danglingId = 'e4444444-4444-4444-8444-444444444444';
  const marker = 'aw-coordinator-session-canonical-discovery-0001';
  const workDir = path.join(scratch, 'canonical-discovery');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const otherHome = path.join(workDir, 'other-home');
  const root = path.join(copilotHome, 'session-state');
  const expectedRemedy =
    "If this session belongs to another Copilot home, set COPILOT_HOME to that home for this command; use the session's own home rather than a copied log.";

  fs.mkdirSync(home, { recursive: true });
  const outsideTarget = path.join(otherHome, 'session-state', escapingId, 'events.jsonl');
  fs.mkdirSync(path.dirname(outsideTarget), { recursive: true });
  fs.writeFileSync(
    outsideTarget,
    lines([
      copilotSessionStart(escapingId),
      copilotUserMessage({ id: 'u-out', messageId: 'm-out', content: `Outside ${marker}` }),
    ]),
  );
  const escapingLink = path.join(root, escapingId, 'events.jsonl');
  fs.mkdirSync(path.dirname(escapingLink), { recursive: true });
  fs.symlinkSync(outsideTarget, escapingLink);

  const danglingLink = path.join(root, danglingId, 'events.jsonl');
  fs.mkdirSync(path.dirname(danglingLink), { recursive: true });
  fs.symlinkSync(path.join(otherHome, 'missing', 'events.jsonl'), danglingLink);

  const validLog = path.join(root, validId, 'events.jsonl');
  fs.mkdirSync(path.dirname(validLog), { recursive: true });
  fs.writeFileSync(
    validLog,
    lines([
      copilotSessionStart(validId),
      copilotUserMessage({ id: 'u-ok', messageId: 'm-ok', content: `Valid ${marker}` }),
    ]),
  );
  const aliasLink = path.join(root, aliasId, 'events.jsonl');
  fs.mkdirSync(path.dirname(aliasLink), { recursive: true });
  fs.symlinkSync(validLog, aliasLink);

  const touchedOutside = [];
  const origStatSync = fs.statSync;
  t.mock.method(fs, 'statSync', (target, ...args) => {
    if (String(target) === escapingLink || String(target) === outsideTarget) {
      touchedOutside.push(`statSync:${target}`);
    }
    return Reflect.apply(origStatSync, fs, [target, ...args]);
  });
  const origReadFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (String(target) === escapingLink || String(target) === outsideTarget) {
      touchedOutside.push(`readFileSync:${target}`);
    }
    return Reflect.apply(origReadFileSync, fs, [target, ...args]);
  });

  // 1. locateLog by ID refuses the escaping symlink with recovery text and never stats or reads the target.
  assert.throws(
    () =>
      locateLog({
        engine: 'copilot',
        home,
        env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
        session: escapingId,
      }),
    (error) => error.message.includes(root) && error.message.includes(expectedRemedy),
    'locateLog by ID must refuse escaping events.jsonl with recovery text',
  );
  assert.deepEqual(touchedOutside, [], 'locateLog by ID must neither stat nor read the outside target');

  // 2. locateLog by marker discovers the valid sibling, deduplicates the in-home alias,
  //    records escaping and dangling links in excluded, and never stats or reads the outside target.
  const found = locateLog({ engine: 'copilot', home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, marker });
  assert.equal(found.log, validLog);
  assert.equal(found.session, validId);
  assert.deepEqual(touchedOutside, [], 'locateLog by marker must neither stat nor read the outside target');
  assert.ok(
    found.excluded.some((e) => e.log === escapingLink && e.reason.includes(expectedRemedy)),
    `expected escaping link with recovery text in excluded, got ${JSON.stringify(found.excluded)}`,
  );
  assert.ok(
    found.excluded.some((e) => e.log === danglingLink),
    `expected dangling link in excluded, got ${JSON.stringify(found.excluded)}`,
  );

  // 3. The shared resolver returns the admitted path, and currentSession resolves it once.
  assert.equal(
    resolveSessionLog('copilot', aliasLink, {
      platform: process.platform,
      home,
      env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
    }),
    validLog,
  );
  const origRealpathSync = fs.realpathSync;
  let validLogRealpaths = 0;
  t.mock.method(fs, 'realpathSync', (target, ...args) => {
    if (String(target) === validLog) validLogRealpaths += 1;
    return Reflect.apply(origRealpathSync, fs, [target, ...args]);
  });
  const resolved = currentSession({
    engine: 'copilot',
    session: validId,
    log: validLog,
    host: { home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, platform: process.platform },
  });
  assert.equal(resolved.log, validLog);
  assert.equal(validLogRealpaths, 1, 'currentSession must resolve the Copilot log path once');
});

test("Copilot discovery skips absent logs, resolves linked homes and never gives one session another session's log", () => {
  const sessionId = 'f1111111-1111-4111-8111-111111111111';
  const aliasId = 'f2222222-2222-4222-8222-222222222222';
  const absentId = 'f3333333-3333-4333-8333-333333333333';
  const marker = 'aw-coordinator-session-discovery-matrix-0001';
  const workDir = path.join(scratch, 'discovery-matrix');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const linkedHome = path.join(workDir, 'linked-copilot-home');
  const root = path.join(copilotHome, 'session-state');
  const log = path.join(root, sessionId, 'events.jsonl');
  const alias = path.join(root, aliasId, 'events.jsonl');
  for (const dir of [home, path.dirname(log), path.dirname(alias), path.join(root, absentId)]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(
    log,
    lines([
      copilotSessionStart(sessionId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Prompt ${marker}` }),
    ]),
  );
  fs.symlinkSync(log, alias);
  fs.symlinkSync(copilotHome, linkedHome, 'dir');

  // A session directory without a log is not worth reporting, and discovery
  // through a linked home returns the log's own path.
  for (const configured of [copilotHome, linkedHome]) {
    const env = { LOCALAPPDATA: home, COPILOT_HOME: configured };
    for (const by of [{ session: sessionId }, { marker }]) {
      const found = locateLog({ engine: 'copilot', home, env, ...by });
      assert.equal(found.log, log);
      assert.equal(found.session, sessionId);
      assert.deepEqual(found.excluded, []);
    }
    const host = { home, env, platform: process.platform };
    assert.equal(currentSession({ engine: 'copilot', session: sessionId, host }).log, log);
  }

  // An alias leads to another session's log, so it cannot establish its own directory's session.
  assert.throws(
    () =>
      locateLog({ engine: 'copilot', home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, session: aliasId }),
    (error) => error.message.includes(`no log is established for session ${aliasId}`) && error.message.includes(log),
  );
  assert.throws(
    () =>
      locateLog({ engine: 'copilot', home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, session: absentId }),
    (error) => /no log is established/.test(error.message) && !/excluded/.test(error.message),
  );
});

test('Copilot discovery and succession use the session spelling the log records', async () => {
  const sessionId = 'abcdef01-2345-4678-89ab-cdef01234567';
  const given = sessionId.toUpperCase();
  const workDir = path.join(scratch, 'recorded-spelling');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const log = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const start = copilotSessionStart(sessionId);
  const prompt = (n) => copilotUserMessage({ id: `u${n}`, messageId: `m${n}`, content: `Prompt ${n}` });
  fs.writeFileSync(log, lines([start, prompt(1)]));
  const env = { LOCALAPPDATA: home, COPILOT_HOME: copilotHome };

  for (const [route, options] of [
    ['flag', { env, session: given }],
    ['environment', { env: { ...env, COPILOT_AGENT_SESSION_ID: given } }],
  ]) {
    const found = locateLog({ engine: 'copilot', home, ...options });
    assert.equal(found.session, sessionId, `locateLog by ${route}`);

    const caseHome = path.join(workDir, `home-${route}`);
    const workspace = path.join(workDir, `workspace-${route}`);
    fs.mkdirSync(caseHome);
    fs.mkdirSync(workspace);
    const host = { home: caseHome, env: { ...options.env, LOCALAPPDATA: caseHome }, platform: process.platform };
    const caller = currentSession({ engine: 'copilot', session: options.session, host });
    assert.deepEqual(caller, { engine: 'copilot', session: sessionId, log }, `currentSession by ${route}`);
    assert.deepEqual(currentSession({ engine: 'copilot', session: options.session, log, host }), caller);

    fs.writeFileSync(log, lines([start, prompt(1)]));
    const chain = initialize({
      caller,
      workspace,
      task: 'Recorded spelling',
      storage: 'external',
      compactions: 3,
      turns: 9,
      host,
    });
    const input = { sessionId, timestamp: 1, cwd: workspace, prompt: 'Prompt 1' };
    const reminder = await hook('copilot', input, { host, skill: '/opt/SKILL.md', eventName: 'userPromptSubmitted' });
    assert.match(reminder.additionalContext, /1\/9 turns/);

    fs.writeFileSync(log, lines([start, prompt(1), prompt(2)]));
    update(chain.root, currentSession({ engine: 'copilot', session: options.session, host }), 'observe', {}, host);
    assert.deepEqual(
      readCounts(path.join(chain.root, 'counts.json')).sessions.map((entry) => [entry.session, entry.turns.count]),
      [[sessionId, 2]],
    );
    assert.equal(lookup('copilot', sessionId, host).root, chain.root);
    const pointers = path.join(path.dirname(chain.root), 'sessions');
    assert.deepEqual(fs.readdirSync(pointers), [`copilot-${sessionId}.json`]);
  }

  // Only the spelling may differ: another session's id is still refused.
  const other = 'ABCDEF01-2345-4678-89AB-CDEF01234568';
  const host = { home, env, platform: process.platform };
  assert.throws(() => locateLog({ engine: 'copilot', home, env, session: other }), /no log is established/);
  assert.throws(() => currentSession({ engine: 'copilot', session: other, log, host }), /cannot establish/);
});

test('Copilot refuses repeated JSON members across observation and marker scans while accepting JSON strings', () => {
  const sessionId = '12121212-1212-4121-8121-121212121212';
  const validId = '13131313-1313-4131-8131-131313131313';
  const workDir = path.join(scratch, 'repeated-json-members');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const log = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  const validLog = path.join(copilotHome, 'session-state', validId, 'events.jsonl');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.mkdirSync(path.dirname(validLog), { recursive: true });

  const startLine = JSON.stringify(copilotSessionStart(sessionId));
  const countsFile = path.join(workDir, 'counts.json');
  const seed = mergeObservation(emptyCounts(), {
    engine: 'copilot',
    log,
    observation: readSessionLog(
      'copilot',
      lines([
        copilotSessionStart(sessionId),
        copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Seed {"a":1,"a":2}' }),
      ]),
      log,
    ),
  });
  writeCounts(countsFile, seed);
  const countsBefore = fs.readFileSync(countsFile, 'utf8');

  // Control: JSON text with repeated member names inside a string value is accepted.
  assert.equal(seed.sessions[0].turns.count, 1);

  const cases = [
    [
      'version',
      'data.version',
      1,
      `{"type":"session.start","id":"s1","data":{"sessionId":"${sessionId}","version":2,"version":1,"producer":"copilot-agent","copilotVersion":"1.0.117"}}\n`,
    ],
    [
      'producer',
      'data.producer',
      1,
      `{"type":"session.start","id":"s1","data":{"sessionId":"${sessionId}","version":1,"producer":"other","producer":"copilot-agent","copilotVersion":"1.0.117"}}\n`,
    ],
    [
      'sessionId',
      'data.sessionId',
      1,
      `{"type":"session.start","id":"s1","data":{"sessionId":"${validId}","sessionId":"${sessionId}","version":1,"producer":"copilot-agent","copilotVersion":"1.0.117"}}\n`,
    ],
    [
      'type',
      'type',
      2,
      `${startLine}\n{"type":"session.start","type":"noop","id":"s2","data":{"sessionId":"${validId}","version":1,"producer":"copilot-agent"}}\n`,
    ],
    [
      'delivery',
      'data.delivery',
      2,
      `${startLine}\n{"type":"user.message","id":"u2","data":{"content":"Hi","messageId":"m2","delivery":"queued","delivery":"idle"}}\n`,
    ],
    [
      'agentId',
      'agentId',
      2,
      `${startLine}\n{"type":"user.message","agentId":"sub-1","agentId":null,"id":"u2","data":{"content":"Hi","messageId":"m2","delivery":"idle"}}\n`,
    ],
  ];

  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  for (const [label, memberPath, lineNo, text] of cases) {
    assert.throws(
      () => readSessionLog('copilot', text, log),
      (error) =>
        error.message.includes(log) && error.message.includes(`line ${lineNo}`) && error.message.includes(memberPath),
      `observation must refuse repeated ${label} naming file, line, and path`,
    );
    fs.writeFileSync(log, text);
    const cliResult = spawnSync(
      process.execPath,
      [
        cli,
        'observe',
        '--engine',
        'copilot',
        '--log',
        log,
        '--counts',
        countsFile,
        '--compaction-threshold',
        '3',
        '--turn-threshold',
        '5',
      ],
      { encoding: 'utf8', env: childEnv },
    );
    assert.equal(cliResult.status, 1, `CLI observe must refuse repeated ${label}`);
    assert.ok(cliResult.stderr.includes(memberPath), `CLI stderr must name ${memberPath}`);
    assert.equal(fs.readFileSync(countsFile, 'utf8'), countsBefore, `repeated ${label} must leave counts unchanged`);
  }

  // Marker scan: repeated-member log is skipped without the marker, and refused with it.
  const marker = 'aw-coordinator-session-dup-member-0001';
  const env = { LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  fs.writeFileSync(
    validLog,
    lines([
      copilotSessionStart(validId),
      copilotUserMessage({ id: 'uv1', messageId: 'mv1', content: `Valid ${marker}` }),
    ]),
  );
  fs.writeFileSync(
    log,
    `${startLine}\n{"type":"user.message","id":"u2","data":{"content":"No marker here","messageId":"m2","delivery":"queued","delivery":"idle"}}\n`,
  );
  const withoutHit = locateLog({ engine: 'copilot', home, env, marker });
  assert.equal(withoutHit.log, validLog);
  assert.equal(withoutHit.session, validId);

  fs.writeFileSync(
    log,
    `${startLine}\n{"type":"user.message","id":"u2","data":{"content":"Has ${marker}","messageId":"m2","delivery":"queued","delivery":"idle"}}\n`,
  );
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, marker }),
    (error) =>
      error.message.includes(log) &&
      /contains the marker/.test(error.message) &&
      error.message.includes('data.delivery') &&
      /retry|again/i.test(error.message) &&
      /new marker/i.test(error.message),
    'marker scan must refuse a repeated-member log containing the marker with recovery advice',
  );
});

test('Copilot marker scan refuses malformed JSON marker hits with recovery advice while skipping unrelated corrupt logs', () => {
  const corruptId = '21212121-2121-4212-8212-212121212121';
  const otherId = '22222222-2222-4222-8222-222222222222';
  const markerA = 'aw-coordinator-session-malformed-hit-0001';
  const markerB = 'aw-coordinator-session-malformed-hit-0002';
  const workDir = path.join(scratch, 'malformed-marker-hits');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const env = { LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const corruptLog = path.join(copilotHome, 'session-state', corruptId, 'events.jsonl');
  const otherLog = path.join(copilotHome, 'session-state', otherId, 'events.jsonl');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(corruptLog), { recursive: true });
  fs.mkdirSync(path.dirname(otherLog), { recursive: true });

  // (a) Competing complete session quoting markerA beside caller's partial JSON log containing markerA -> refused.
  fs.writeFileSync(
    corruptLog,
    `${JSON.stringify(copilotSessionStart(corruptId))}\n{"type":"user.message","data":{"content":"${markerA}","cut":`,
  );
  fs.writeFileSync(
    otherLog,
    lines([
      copilotSessionStart(otherId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Quoting ${markerA}` }),
    ]),
  );
  const checkDiagnostic = (error) =>
    error.message.includes(corruptLog) &&
    /contains the marker/.test(error.message) &&
    /unterminated|complete JSON/i.test(error.message) &&
    /retry|again/i.test(error.message) &&
    /new marker/i.test(error.message);

  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, marker: markerA }),
    checkDiagnostic,
    'competing complete session must not override a partial JSON log containing the marker',
  );

  // (b) Sole corrupt JSON log containing markerA -> refused with the same diagnostic.
  fs.rmSync(otherLog);
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, marker: markerA }),
    checkDiagnostic,
    'sole corrupt JSON log containing the marker must be refused with recovery advice',
  );

  // (c) Unrelated corrupt JSON neighbor without markerB -> skipped, valid log returned (control).
  // (d) Recovery by printing a new marker (markerB) while corruptLog remains -> valid log returned (control).
  fs.writeFileSync(
    otherLog,
    lines([
      copilotSessionStart(otherId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Recovered ${markerB}` }),
    ]),
  );
  const recovered = locateLog({ engine: 'copilot', home, env, marker: markerB });
  assert.equal(recovered.log, otherLog);
  assert.equal(recovered.session, otherId);
});

test('Copilot marker scan checks raw bytes on invalid UTF-8 and refuses marker hits with recovery advice', () => {
  const cutId = '31313131-3131-4313-8313-313131313131';
  const otherId = '32323232-3232-4323-8323-323232323232';
  const markerA = 'aw-coordinator-session-utf8-hit-0001';
  const markerB = 'aw-coordinator-session-utf8-hit-0002';
  const workDir = path.join(scratch, 'utf8-marker-hits');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const env = { LOCALAPPDATA: home, COPILOT_HOME: copilotHome };
  const cutLog = path.join(copilotHome, 'session-state', cutId, 'events.jsonl');
  const otherLog = path.join(copilotHome, 'session-state', otherId, 'events.jsonl');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(cutLog), { recursive: true });
  fs.mkdirSync(path.dirname(otherLog), { recursive: true });

  // Caller's log has markerA, then is truncated mid-character (leading byte 0xe2 of a 3-byte UTF-8 sequence).
  fs.writeFileSync(
    cutLog,
    Buffer.concat([
      Buffer.from(`${JSON.stringify(copilotSessionStart(cutId))}\n`),
      Buffer.from(`{"type":"user.message","data":{"content":"${markerA} `),
      Buffer.from([0xe2]),
    ]),
  );
  fs.writeFileSync(
    otherLog,
    lines([
      copilotSessionStart(otherId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Quoting ${markerA}` }),
    ]),
  );
  const checkUtf8Diagnostic = (error) =>
    error.message.includes(cutLog) &&
    /contains the marker/.test(error.message) &&
    /UTF-8/i.test(error.message) &&
    /retry|again/i.test(error.message) &&
    /new marker/i.test(error.message);

  // (a) Competing complete session quoting markerA beside caller's cut UTF-8 log -> refused.
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, marker: markerA }),
    checkUtf8Diagnostic,
    'competing complete session must not override a cut UTF-8 log containing the marker',
  );

  // (b) Sole cut UTF-8 log containing markerA -> refused with the same diagnostic.
  fs.rmSync(otherLog);
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, marker: markerA }),
    checkUtf8Diagnostic,
    'sole cut UTF-8 log containing the marker must be refused with recovery advice',
  );

  // (c) Unrelated cut UTF-8 log without markerB -> excluded, valid log returned (control).
  // (d) Recovery by printing markerB while cutLog remains -> valid log returned (control).
  fs.writeFileSync(
    otherLog,
    lines([
      copilotSessionStart(otherId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Recovered ${markerB}` }),
    ]),
  );
  const recovered = locateLog({ engine: 'copilot', home, env, marker: markerB });
  assert.equal(recovered.log, otherLog);
  assert.equal(recovered.session, otherId);
  assert.ok(recovered.excluded.some((e) => e.log === cutLog && /UTF-8/i.test(e.reason)));

  // Raw-byte search: a custom marker containing U+FFFD does not falsely match an unrelated
  // invalid-UTF-8 byte whose lossy decoding produces U+FFFD at the same position.
  const fffdMarker = 'aw-custom-marker-\uFFFD-0001';
  fs.writeFileSync(
    cutLog,
    Buffer.concat([
      Buffer.from(`${JSON.stringify(copilotSessionStart(cutId))}\n`),
      Buffer.from('{"type":"user.message","data":{"content":"aw-custom-marker-'),
      Buffer.from([0xff]),
      Buffer.from('-0001"}}\n'),
    ]),
  );
  fs.writeFileSync(
    otherLog,
    lines([
      copilotSessionStart(otherId),
      copilotUserMessage({ id: 'u1', messageId: 'm1', content: `Valid ${fffdMarker}` }),
    ]),
  );
  const fffdResult = locateLog({ engine: 'copilot', home, env, marker: fffdMarker });
  assert.equal(fffdResult.log, otherLog);
  assert.ok(fffdResult.excluded.some((e) => e.log === cutLog && /UTF-8/i.test(e.reason)));
});

test('Copilot discovery reports linked session directories and non-regular events.jsonl without outside stat or read', (t) => {
  const escapingDirId = 'a5555555-5555-4555-8555-555555555551';
  const danglingDirId = 'a5555555-5555-4555-8555-555555555552';
  const validId = 'a5555555-5555-4555-8555-555555555553';
  const aliasDirId = 'a5555555-5555-4555-8555-555555555554';
  const nonRegularId = 'a5555555-5555-4555-8555-555555555555';
  const absentId = 'a5555555-5555-4555-8555-555555555556';
  const marker = 'aw-coordinator-session-linked-dir-nonregular-0001';
  const workDir = path.join(scratch, 'linked-dir-nonregular-discovery');
  const home = path.join(workDir, 'home');
  const copilotHome = path.join(workDir, 'copilot-home');
  const otherHome = path.join(workDir, 'other-home');
  const root = path.join(copilotHome, 'session-state');
  const expectedRemedy =
    "If this session belongs to another Copilot home, set COPILOT_HOME to that home for this command; use the session's own home rather than a copied log.";

  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });

  const outsideDir = path.join(otherHome, 'session-state', escapingDirId);
  const outsideTarget = path.join(outsideDir, 'events.jsonl');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(
    outsideTarget,
    lines([
      copilotSessionStart(escapingDirId),
      copilotUserMessage({ id: 'u-out', messageId: 'm-out', content: `Outside ${marker}` }),
    ]),
  );
  const escapingDirLink = path.join(root, escapingDirId);
  const escapingEntryPath = path.join(escapingDirLink, 'events.jsonl');
  fs.symlinkSync(outsideDir, escapingDirLink, 'dir');

  const danglingDirLink = path.join(root, danglingDirId);
  const danglingEntryPath = path.join(danglingDirLink, 'events.jsonl');
  fs.symlinkSync(path.join(otherHome, 'missing-session-dir'), danglingDirLink, 'dir');

  const validDir = path.join(root, validId);
  const validLog = path.join(validDir, 'events.jsonl');
  fs.mkdirSync(validDir, { recursive: true });
  fs.writeFileSync(
    validLog,
    lines([
      copilotSessionStart(validId),
      copilotUserMessage({ id: 'u-ok', messageId: 'm-ok', content: `Valid ${marker}` }),
    ]),
  );

  const aliasDirLink = path.join(root, aliasDirId);
  fs.symlinkSync(validDir, aliasDirLink, 'dir');

  const nonRegularEntryPath = path.join(root, nonRegularId, 'events.jsonl');
  fs.mkdirSync(nonRegularEntryPath, { recursive: true });

  fs.mkdirSync(path.join(root, absentId), { recursive: true });

  const touchedOutside = [];
  const origStatSync = fs.statSync;
  t.mock.method(fs, 'statSync', (target, ...args) => {
    const s = String(target);
    if (s === escapingEntryPath || s === outsideTarget || s === outsideDir) {
      touchedOutside.push(`statSync:${s}`);
    }
    return Reflect.apply(origStatSync, fs, [target, ...args]);
  });
  const origLstatSync = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (target, ...args) => {
    if (String(target) === escapingEntryPath) touchedOutside.push(`lstatSync:${target}`);
    return Reflect.apply(origLstatSync, fs, [target, ...args]);
  });
  const origReadFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    const s = String(target);
    if (s === escapingEntryPath || s === outsideTarget || s === nonRegularEntryPath) {
      touchedOutside.push(`readFileSync:${s}`);
    }
    return Reflect.apply(origReadFileSync, fs, [target, ...args]);
  });

  const env = { LOCALAPPDATA: home, COPILOT_HOME: copilotHome };

  // By ID: escaping linked directory, dangling linked directory, and non-regular events.jsonl are reported with entry path.
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, session: escapingDirId }),
    (error) => error.message.includes(escapingEntryPath) && error.message.includes(expectedRemedy),
    'locateLog by ID must report escaping linked session directory with entry path and COPILOT_HOME remedy',
  );
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, session: danglingDirId }),
    (error) => error.message.includes(danglingEntryPath) && /excluded/i.test(error.message),
    'locateLog by ID must report dangling linked session directory with entry path',
  );
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, session: nonRegularId }),
    (error) => error.message.includes(nonRegularEntryPath) && error.message.includes('it is not a regular file'),
    'locateLog by ID must report non-regular events.jsonl with entry path and reason',
  );
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, session: aliasDirId }),
    (error) =>
      error.message.includes(`no log is established for session ${aliasDirId}`) && error.message.includes(validLog),
    'locateLog by ID on in-home directory alias must not establish another session',
  );
  assert.throws(
    () => locateLog({ engine: 'copilot', home, env, session: absentId }),
    (error) => /no log is established/.test(error.message) && !/excluded/.test(error.message),
    'plain session directory without events.jsonl must stay silent',
  );
  assert.deepEqual(
    touchedOutside,
    [],
    'locateLog by ID must not stat or read outside targets or read non-regular entry',
  );

  // By marker: valid sibling is found, safe alias deduplicates, all three refusals appear in excluded, absent stays silent.
  const found = locateLog({ engine: 'copilot', home, env, marker });
  assert.equal(found.log, validLog);
  assert.equal(found.session, validId);
  assert.ok(
    found.excluded.some((e) => e.log === escapingEntryPath && e.reason.includes(expectedRemedy)),
    `expected escaping linked directory in excluded, got ${JSON.stringify(found.excluded)}`,
  );
  assert.ok(
    found.excluded.some((e) => e.log === danglingEntryPath),
    `expected dangling linked directory in excluded, got ${JSON.stringify(found.excluded)}`,
  );
  assert.ok(
    found.excluded.some((e) => e.log === nonRegularEntryPath && e.reason === 'it is not a regular file'),
    `expected non-regular events.jsonl in excluded, got ${JSON.stringify(found.excluded)}`,
  );
  assert.ok(
    !found.excluded.some((e) => e.log.includes(absentId)),
    `plain absent events.jsonl must stay silent, got ${JSON.stringify(found.excluded)}`,
  );
  assert.deepEqual(
    touchedOutside,
    [],
    'locateLog by marker must not stat or read outside targets or read non-regular entry',
  );
});

// The log is only partly familiar input. A reason may name a short unfamiliar
// value, but a reminder must not carry the log's text, structure or lines.
test('Copilot reminders and counts describe unfamiliar log values without copying them, and replay ids stay whole', async () => {
  const workDir = path.join(scratch, 'bounded-values');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  const copilotHome = path.join(workDir, 'copilot-home');
  for (const dir of [home, workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, platform: process.platform };
  const payload = 'PAYLOAD'.repeat(1000);
  const unusual = [
    ['long string', payload, 'a string of 7000 characters'],
    ['object', { text: payload }, 'an object'],
    ['array', [payload], 'an array'],
    ['65 characters', 'x'.repeat(65), 'a string of 65 characters'],
    ['64 characters', 'x'.repeat(64), `"${'x'.repeat(64)}"`],
    ['newline', 'a\nb', String.raw`"a\nb"`],
    ['number', 7, '7'],
    ['null', null, 'null'],
  ];

  // Register a session from an ordinary log, replace the log, and take the reminder and the counts.
  let sessions = 0;
  const remind = async (recordsFor) => {
    sessions += 1;
    const sessionId = `b5b5b5b5-1111-4222-8333-${String(sessions).padStart(12, '0')}`;
    const log = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const first = copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First' });
    fs.writeFileSync(log, lines([copilotSessionStart(sessionId), first]));
    const caller = { engine: 'copilot', session: sessionId, log };
    const chain = initialize({ caller, workspace, task: 'Bounded values', storage: 'external', host });
    fs.writeFileSync(log, lines(recordsFor(sessionId, first)));
    const input = { sessionId, timestamp: 1, cwd: workspace, prompt: 'First' };
    const options = { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' };
    const reminder = (await hook('copilot', input, options)).additionalContext;
    const counts = fs.readFileSync(path.join(chain.root, 'counts.json'), 'utf8');
    return { reminder, counts, entry: JSON.parse(counts).sessions[0] };
  };
  const bounded = ({ reminder, counts }, label) => {
    assert.ok(!reminder.includes('PAYLOAD'), `${label}: payload in the reminder`);
    assert.ok(!counts.includes('PAYLOAD'), `${label}: payload in counts.json`);
    assert.ok(!reminder.includes('\n'), `${label}: raw newline in the reminder`);
  };

  const compaction = (data) => ({
    type: 'session.compaction_complete',
    id: 'c1',
    data: { success: true, outcome: 'applied', trigger: 'manual', compactionAttemptId: 'a1', ...data },
  });
  const fields = {
    delivery: {
      records: (id, first, value) => [
        copilotSessionStart(id),
        first,
        copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Second', delivery: value }),
      ],
      reason: (shown) => `line 3 user.message has unrecognized delivery ${shown}`,
    },
    success: {
      records: (id, first, value) => [copilotSessionStart(id), first, compaction({ success: value })],
      reason: (shown) =>
        `line 3 session.compaction_complete has unobserved result: success ${shown}, outcome "applied"`,
    },
    outcome: {
      records: (id, first, value) => [copilotSessionStart(id), first, compaction({ outcome: value })],
      reason: (shown) => `line 3 session.compaction_complete has unobserved result: success true, outcome ${shown}`,
    },
    trigger: {
      records: (id, first, value) => [copilotSessionStart(id), first, compaction({ trigger: value })],
      reason: (shown) => `line 3 session.compaction_complete has unobserved trigger ${shown}`,
    },
    version: {
      records: (id, first, value) => [copilotSessionStart(id, { data: { version: value } }), first],
      reason: (shown) => `line 1 session.start declares version ${shown} from producer "copilot-agent"`,
    },
    producer: {
      records: (id, first, value) => [copilotSessionStart(id, { data: { producer: value } }), first],
      reason: (shown) => `line 1 session.start declares version 1 from producer ${shown}`,
    },
  };
  for (const [field, { records, reason }] of Object.entries(fields)) {
    for (const [kind, value, shown] of unusual) {
      const label = `${field}, ${kind}`;
      const result = await remind((id, first) => records(id, first, value));
      bounded(result, label);
      assert.ok(result.reminder.includes(reason(shown)), `${label}: ${result.reminder.slice(0, 600)}`);
    }
  }

  // A present sessionId that is not an id is always quoted, so it cannot add lines.
  const start = (sessionId) => copilotSessionStart(sessionId);
  for (const [kind, value, shown] of [
    ['ordinary', 'not-an-id', '"not-an-id"'],
    ...unusual.filter(([, value]) => typeof value === 'string'),
  ]) {
    const result = await remind((id, first) => [start(value), first]);
    bounded(result, `sessionId, ${kind}`);
    assert.ok(result.reminder.includes(`session.start ${shown} is not a session id`), `sessionId, ${kind}`);
  }

  // Missing ids keep their own wording and never agree with one another or with a recorded value.
  const missing = async (value) => (await remind((id, first) => [start(value), first])).reminder;
  for (const value of [undefined, '', 7]) {
    assert.ok(
      (await missing(value)).includes('session.start (line 1 without sessionId) is not a session id'),
      String(value),
    );
  }
  const ownId = 'b5b5b5b5-1111-4222-8333-ffffffffffff';
  const ownLog = path.join(copilotHome, 'session-state', ownId, 'events.jsonl');
  for (const second of [undefined, ownId, '(line 1 without sessionId)']) {
    const observed = readSessionLog('copilot', lines([start(undefined), start(second)]), ownLog);
    assert.equal(observed.identity, 'contradictory', String(second));
    assert.equal(observed.reason, 'session.start records name 2 different sessions');
  }

  // An overlong producer version is left out; nothing depends on it.
  const versioned = async (copilotVersion) =>
    await remind((id, first) => [copilotSessionStart(id, { data: { copilotVersion } }), first]);
  assert.equal((await versioned('v'.repeat(64))).entry.producerVersion, 'v'.repeat(64));
  const overlong = await versioned('v'.repeat(65));
  assert.ok(!Object.hasOwn(overlong.entry, 'producerVersion'));
  assert.equal(overlong.entry.turns.count, 1);

  // Replay is recognized by whole ids, however long.
  const [left, right] = ['1', '2'].map((end) => `${'m'.repeat(300)}${end}`);
  const message = (id, messageId) => copilotUserMessage({ id, messageId, content: 'Prompt' });
  const replayed = await remind((id) => [
    start(id),
    message('u1', left),
    message('u2', right),
    message('u3', left),
    { ...message(left, undefined), id: `r${left}` },
    { ...message(right, undefined), id: `r${right}` },
    ...[left, right, left].map((attempt) => compaction({ compactionAttemptId: attempt })),
  ]);
  assert.deepEqual(replayed.entry.turns.ids, ['m1', left, right, `r${left}`, `r${right}`]);
  assert.deepEqual(replayed.entry.compactions.ids, [left, right]);
});

test('Copilot bounds and disambiguates repeated paths, escapes separators, and summarizes unfamiliar starts on prompt and stop output', async () => {
  const workDir = path.join(scratch, 'bounded-diagnostics');
  const home = path.join(workDir, 'home');
  const workspace = path.join(workDir, 'workspace');
  const copilotHome = path.join(workDir, 'copilot-home');
  for (const dir of [home, workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = { home, env: { LOCALAPPDATA: home, COPILOT_HOME: copilotHome }, platform: process.platform };
  const lineBreak = /[\r\n\u0085\u2028\u2029]/;
  let seq = 0;

  const setup = async (rawLog) => {
    seq += 1;
    const sessionId = `c6c6c6c6-1111-4222-8333-${String(seq).padStart(12, '0')}`;
    const log = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const startRec = copilotSessionStart(sessionId);
    const first = copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First' });
    fs.writeFileSync(log, lines([startRec, first]));
    const chain = initialize({
      caller: { engine: 'copilot', session: sessionId, log },
      workspace,
      task: 'Bounded diagnostics',
      storage: 'external',
      host,
    });
    const countsFile = path.join(chain.root, 'counts.json');
    const countsBefore = fs.readFileSync(countsFile, 'utf8');
    fs.writeFileSync(log, rawLog(sessionId, startRec, first));
    const promptRes = await hook(
      'copilot',
      { sessionId, timestamp: 1, cwd: workspace, prompt: 'Next' },
      { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
    );
    const stopRes = await hook(
      'copilot',
      { sessionId, timestamp: 2, cwd: workspace, transcriptPath: log, stopReason: 'end_turn', stop_hook_active: false },
      { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'agentStop' },
    );
    const countsAfter = fs.readFileSync(countsFile, 'utf8');
    return { prompt: promptRes.additionalContext, stop: stopRes, countsBefore, countsAfter };
  };

  const assertSingleBounded = (text, label) => {
    assert.equal(typeof text, 'string', `${label}: expected string`);
    assert.doesNotMatch(text, lineBreak, `${label}: raw line break in output`);
    // The messages name files here, and the host decides how long that path is.
    const measured = text.replaceAll(workDir, '<work>');
    assert.ok(measured.length < 1000, `${label}: output too long (${measured.length} chars)`);
  };

  // 1. Repeated member paths: plain, dotted, newline, U+2028, overlong, and 400-level.
  const hugeKey = 'k'.repeat(20000);
  const deepPrefix = '{"a":'.repeat(400);
  const deepSuffix = '}'.repeat(400);
  const deepLine = `{"type":"user.message","data":${deepPrefix}{"x":1,"x":2}${deepSuffix}}`;
  const repeatedCases = [
    [
      'plain path',
      (id, s) => `${JSON.stringify(s)}\n{"type":"user.message","data":{"delivery":"idle","delivery":"idle"}}\n`,
      (text, label) => assert.ok(text.includes('line 2 repeats the JSON member data.delivery;'), `${label}: ${text}`),
    ],
    [
      'dotted key',
      (id, s) => `${JSON.stringify(s)}\n{"type":"user.message","data":{"a.b":1,"a.b":2}}\n`,
      (text, label) => {
        assert.ok(text.includes('line 2 repeats the JSON member ["data","a.b"];'), `${label}: ${text}`);
        assert.ok(!text.includes('data.a.b'), `${label}: dotted key collided with nested path`);
      },
    ],
    [
      'newline key',
      (id, s) => `${JSON.stringify(s)}\n{"type":"user.message","data":{"a\\nb":1,"a\\nb":2}}\n`,
      (text, label) =>
        assert.ok(text.includes(String.raw`line 2 repeats the JSON member ["data","a\nb"];`), `${label}: ${text}`),
    ],
    [
      'U+2028 key',
      (id, s) => `${JSON.stringify(s)}\n{"type":"user.message","data":{"a\u2028b":1,"a\u2028b":2}}\n`,
      (text, label) =>
        assert.ok(text.includes(String.raw`line 2 repeats the JSON member ["data","a\u2028b"];`), `${label}: ${text}`),
    ],
    [
      '64-character path',
      (id, s) => `${JSON.stringify(s)}\n{"data":{"${'k'.repeat(59)}":1,"${'k'.repeat(59)}":2}}\n`,
      (text, label) =>
        assert.ok(text.includes(`line 2 repeats the JSON member data.${'k'.repeat(59)};`), `${label}: ${text}`),
    ],
    [
      '65-character path',
      (id, s) => `${JSON.stringify(s)}\n{"data":{"${'k'.repeat(60)}":1,"${'k'.repeat(60)}":2}}\n`,
      (text, label) =>
        assert.ok(text.includes('line 2 repeats a JSON member at character 75, 2 levels deep;'), `${label}: ${text}`),
    ],
    [
      'overlong key',
      (id, s) => `${JSON.stringify(s)}\n{"type":"user.message","data":{"${hugeKey}":1,"${hugeKey}":2}}\n`,
      (text, label) => {
        assert.match(text, /line 2 repeats a JSON member at character \d+, 2 levels deep;/, `${label}: ${text}`);
        assert.ok(!text.includes('kkkkk'), `${label}: leaked overlong key`);
      },
    ],
    [
      '400-level path',
      (id, s) => `${JSON.stringify(s)}\n${deepLine}\n`,
      (text, label) =>
        assert.match(text, /line 2 repeats a JSON member at character \d+, 402 levels deep;/, `${label}: ${text}`),
    ],
  ];

  for (const [label, rawLog, check] of repeatedCases) {
    const res = await setup(rawLog);
    assert.equal(res.countsAfter, res.countsBefore, `${label}: counts changed on refused log`);
    assertSingleBounded(res.prompt, `${label} prompt`);
    check(res.prompt, `${label} prompt`);
    assert.equal(res.stop.decision, 'block', `${label}: refused log must block on stop`);
    assertSingleBounded(res.stop.reason, `${label} stop`);
    check(res.stop.reason, `${label} stop`);
  }

  // 2. Separator escaping in shown() for delivery value (U+2028, U+2029, U+0085).
  const sepDelivery = await setup((id, s, first) =>
    lines([
      s,
      first,
      copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'S', delivery: 'a\u2028b\u2029c\u0085d' }),
    ]),
  );
  assertSingleBounded(sepDelivery.prompt, 'separator delivery prompt');
  assert.ok(
    sepDelivery.prompt.includes(String.raw`unrecognized delivery "a\u2028b\u2029c\u0085d"`),
    `separator delivery: ${sepDelivery.prompt}`,
  );

  // 3. One vs many unfamiliar session.start records (log refused on both prompt and stop).
  const oneStart = await setup((id, _s, first) => lines([copilotSessionStart(id, { data: { version: 2 } }), first]));
  assert.equal(oneStart.countsAfter, oneStart.countsBefore, 'one unfamiliar start: counts changed');
  assertSingleBounded(oneStart.prompt, 'one unfamiliar start prompt');
  assert.ok(
    oneStart.prompt.includes(
      'unrecognized Copilot log schema: line 1 session.start declares version 2 from producer "copilot-agent"',
    ),
    oneStart.prompt,
  );
  assert.doesNotMatch(oneStart.prompt, /\(and \d+ more\)/);
  assert.equal(oneStart.stop.decision, 'block', 'one unfamiliar start stop');
  assertSingleBounded(oneStart.stop.reason, 'one unfamiliar start stop');

  const manyStarts = await setup((id, _s, first) =>
    lines([...Array.from({ length: 500 }, () => copilotSessionStart(id, { data: { version: 2 } })), first]),
  );
  assert.equal(manyStarts.countsAfter, manyStarts.countsBefore, 'many unfamiliar starts: counts changed');
  assertSingleBounded(manyStarts.prompt, 'many unfamiliar starts prompt');
  assert.ok(
    manyStarts.prompt.includes(
      'unrecognized Copilot log schema: line 1 session.start declares version 2 from producer "copilot-agent" (and 499 more)',
    ),
    manyStarts.prompt,
  );
  assert.equal(manyStarts.stop.decision, 'block', 'many unfamiliar starts stop');
  assertSingleBounded(manyStarts.stop.reason, 'many unfamiliar starts stop');
  assert.ok(manyStarts.stop.reason.includes('(and 499 more)'), manyStarts.stop.reason);
});

test('Copilot session.start data.version requires exact mathematical 1, preserves counts on rounded drift, and ignores nested version keys', async () => {
  const sessionId = '44556677-8899-4aaa-8bbb-ccccddddeeee';
  const copilotHome = path.join(scratch, 'exact-version-copilot-home');
  const log = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const prompt = JSON.stringify(copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'Hello', delivery: 'idle' }));
  const startWithRawVersion = (rawVersion, extraData = '') =>
    `{"type":"session.start","id":"s1","parentId":null,"timestamp":"2026-12-21T10:00:00.000Z","data":{"sessionId":"${sessionId}","version":${rawVersion},"producer":"copilot-agent","copilotVersion":"1.0.117"${extraData}}}`;

  // Metadata that nests deeper than the call stack allows hides no version.
  const deepMeta = `,"meta":${'['.repeat(10_000)}${']'.repeat(10_000)}`;

  // Equal spellings of 1 are accepted and count turns normally, even with a nested rounded version key.
  for (const [label, rawVersion, extraData] of [
    ['canonical 1', '1', ''],
    ['decimal 1.0', '1.0', ''],
    ['exponent 1e0', '1e0', ''],
    ['exponent 10e-1', '10e-1', ''],
    ['exponent 0.1E+1', '0.1E+1', ''],
    ['nested rounded version ignored', '1', ',"meta":{"version":1.0000000000000001}'],
    ['1.0 beside deeply nested metadata', '1.0', deepMeta],
  ]) {
    const raw = `${startWithRawVersion(rawVersion, extraData)}\n${prompt}\n`;
    const observed = readSessionLog('copilot', raw, log);
    assert.equal(observed.recognized, true, label);
    assert.equal(observed.identity, 'root', label);
    assert.equal(observed.turns.length, 1, label);
  }

  // Rounded non-1 spellings and 2 are refused before counting; short raw numbers are shown, long ones described by length.
  const longRounded = `1.${'0'.repeat(80)}1`;
  for (const [label, rawVersion, expectedFragment, extraData = ''] of [
    ['rounded above 1', '1.0000000000000001', 'version 1.0000000000000001'],
    ['rounded beside deeply nested metadata', '1.0000000000000001', 'version 1.0000000000000001', deepMeta],
    ['rounded below 1', '0.99999999999999999', 'version 0.99999999999999999'],
    ['rounded exponent', '100000000000000001e-17', 'version 100000000000000001e-17'],
    ['overlong rounded', longRounded, `version a number of ${longRounded.length} characters`],
    ['unsupported 2', '2', 'version 2'],
    ['a string', '"1"', 'version "1"'],
    ['null', 'null', 'version null'],
  ]) {
    const raw = `${startWithRawVersion(rawVersion, extraData)}\n${prompt}\n`;
    const observed = readSessionLog('copilot', raw, log);
    assert.equal(observed.recognized, false, label);
    assert.equal(observed.identity, 'missing', label);
    assert.equal(observed.turns.length, 0, label);
    assert.ok(observed.reason.includes(expectedFragment), `${label}: ${observed.reason}`);
    if (rawVersion === longRounded) {
      assert.ok(!observed.reason.includes('0000000000'), `${label}: leaked overlong digits: ${observed.reason}`);
    }
  }

  // Escaped names are the same members, and a missing version is refused.
  const escaped = startWithRawVersion('1.0').replace('"data"', '"d\\u0061ta"').replace('"version"', '"versio\\u006e"');
  assert.equal(readSessionLog('copilot', `${escaped}\n${prompt}\n`, log).turns.length, 1, 'escaped names');
  const missing = readSessionLog('copilot', startWithRawVersion('1').replace('"version":1,', ''), log);
  assert.equal(missing.recognized, false, 'missing version');
  assert.match(missing.reason, /declares version undefined/);

  // A repeated version is refused as a repeat, whichever spelling comes first.
  for (const repeat of ['"version":1.0000000000000001,', '"versio\\u006e":1.0000000000000001,']) {
    const repeated = startWithRawVersion('1', deepMeta).replace('"version":1,', `${repeat}"version":1,`);
    assert.throws(
      () => readSessionLog('copilot', `${repeated}\n${prompt}\n`, log),
      /repeats the JSON member data\.version/,
    );
  }

  // End-to-end hook/observation preserves counts.json byte-for-byte when session.start drifts to a rounded version.
  const work = path.join(scratch, 'exact-version-counts');
  const home = path.join(work, 'home');
  const chome = path.join(work, 'copilot-home');
  const workspace = path.join(work, 'workspace');
  const cLog = path.join(chome, 'session-state', sessionId, 'events.jsonl');
  for (const dir of [home, path.dirname(cLog), workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = { platform: process.platform, home, env: { LOCALAPPDATA: home, COPILOT_HOME: chome } };
  fs.writeFileSync(cLog, `${startWithRawVersion('1')}\n${prompt}\n`);
  const chain = initialize({
    caller: { engine: 'copilot', session: sessionId, log: cLog },
    workspace,
    task: 'Exact version counts check',
    turns: 2,
    host,
  });
  const countsBefore = fs.readFileSync(chain.counts, 'utf8');
  const prompt2 = JSON.stringify(
    copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Second', delivery: 'idle' }),
  );
  fs.writeFileSync(cLog, `${startWithRawVersion('1.0000000000000001')}\n${prompt}\n${prompt2}\n`);
  const promptRes = await hook(
    'copilot',
    { sessionId, timestamp: 1, cwd: workspace, prompt: 'Second' },
    { host, skill: '/opt/peer/skills/successor/SKILL.md', eventName: 'userPromptSubmitted' },
  );
  assert.equal(fs.readFileSync(chain.counts, 'utf8'), countsBefore, 'counts.json must remain byte-identical');
  assert.ok(promptRes.additionalContext.includes('version 1.0000000000000001'), promptRes.additionalContext);
});

test('Copilot observer refuses malformed blank and whitespace lines while preserving saved counts, LF/CRLF controls, and other engines', () => {
  const sessionId = '55667788-99aa-4bbb-8ccc-ddddeeeeffff';
  const work = path.join(scratch, 'line-boundary-observe');
  const home = path.join(work, 'home');
  const chome = path.join(work, 'copilot-home');
  const workspace = path.join(work, 'workspace');
  const log = path.join(chome, 'session-state', sessionId, 'events.jsonl');
  for (const dir of [home, path.dirname(log), workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = { platform: process.platform, home, env: { LOCALAPPDATA: home, COPILOT_HOME: chome } };

  const start = JSON.stringify(copilotSessionStart(sessionId));
  const msg1 = JSON.stringify(copilotUserMessage({ id: 'u1', messageId: 'm1', content: 'First prompt' }));
  const msg2 = JSON.stringify(copilotUserMessage({ id: 'u2', messageId: 'm2', content: 'Second prompt' }));

  // Valid LF and CRLF controls are accepted.
  for (const [label, raw] of [
    ['LF control', `${start}\n${msg1}\n`],
    ['CRLF control', `${start}\r\n${msg1}\r\n`],
  ]) {
    const obs = readSessionLog('copilot', raw, log);
    assert.equal(obs.recognized, true, label);
    assert.equal(obs.turns.length, 1, label);
  }

  // Empty file still fails as missing session.start, not as malformed JSON.
  assert.throws(() => observationFor('copilot', log, '', emptyCounts()), /session\.start/);

  // Initialize a valid chain so saved counts exist before testing every refusal.
  fs.writeFileSync(log, `${start}\n${msg1}\n`);
  const caller = { engine: 'copilot', session: sessionId, log };
  const chain = initialize({ caller, workspace, task: 'Line boundary observation', turns: 5, host });
  const countsBefore = fs.readFileSync(chain.counts, 'utf8');

  for (const [label, raw, pattern] of [
    ['interior blank line', `${start}\n\n${msg1}\n${msg2}\n`, /line 2 is not a complete JSON record/],
    ['interior ASCII spaces', `${start}\n   \n${msg1}\n${msg2}\n`, /line 2 is not a complete JSON record/],
    ['interior U+00A0', `${start}\n\u00A0\n${msg1}\n${msg2}\n`, /line 2 is not a complete JSON record/],
    ['interior U+FEFF', `${start}\n\uFEFF\n${msg1}\n${msg2}\n`, /line 2 is not a complete JSON record/],
    ['interior U+2028', `${start}\n\u2028\n${msg1}\n${msg2}\n`, /line 2 is not a complete JSON record/],
    ['interior form feed', `${start}\n\f\n${msg1}\n${msg2}\n`, /line 2 is not a complete JSON record/],
    ['trailing unterminated U+00A0', `${start}\n${msg1}\n${msg2}\n\u00A0`, /line 4 is an unterminated final fragment/],
    ['trailing unterminated spaces', `${start}\n${msg1}\n${msg2}\n   `, /line 4 is an unterminated final fragment/],
    ['trailing unterminated bare CR', `${start}\n${msg1}\n${msg2}\n\r`, /line 4 is an unterminated final fragment/],
  ]) {
    assert.throws(() => readSessionLog('copilot', raw, log), pattern, `readSessionLog: ${label}`);
    fs.writeFileSync(log, raw);
    assert.throws(() => update(chain.root, caller, 'observe', {}, host), pattern, `observe: ${label}`);
    assert.equal(fs.readFileSync(chain.counts, 'utf8'), countsBefore, `counts.json changed on ${label}`);
  }

  // After refusals, a valid CRLF update still succeeds and counts the second prompt.
  fs.writeFileSync(log, `${start}\r\n${msg1}\r\n${msg2}\r\n`);
  update(chain.root, caller, 'observe', {}, host);
  assert.equal(readCounts(chain.counts).sessions[0].turns.count, 2);

  // Other engines preserve their existing blank/whitespace line skipping.
  const claudeLog = path.join(scratch, 'claude-blank-lines.jsonl');
  const claudeLine = JSON.stringify({ type: 'user', uuid: 'c1', sessionId: 's-claude', message: { content: 'hi' } });
  const claudeObs = readSessionLog('claude', `${claudeLine}\n\n   \n\u00A0`, claudeLog);
  assert.equal(claudeObs.turns.length, 1);

  const codexLog = path.join(scratch, 'codex-blank-lines.jsonl');
  const codexStart = JSON.stringify({ type: 'session_meta', payload: { id: 's-codex' } });
  const codexTurn = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 't-codex' } });
  const codexObs = readSessionLog('codex', `${codexStart}\n\n   \n${codexTurn}\n\u00A0`, codexLog);
  assert.equal(codexObs.turns.length, 1);

  const antigravityLine = JSON.stringify({
    step_index: 0,
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
  });
  const antigravityLog = path.join(scratch, 'antigravity-blank-lines.jsonl');
  const antigravityObs = readSessionLog('antigravity', `${antigravityLine}\n\n   \n\u00A0`, antigravityLog);
  assert.deepEqual(antigravityObs, readSessionLog('antigravity', `${antigravityLine}\n`, antigravityLog));
});
