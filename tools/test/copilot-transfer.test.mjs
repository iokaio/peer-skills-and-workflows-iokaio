// Copilot CLI end-to-end succession transfer, post-freeze amendment,
// reconfirmation, and stalled-transfer recovery tests.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { readSources } from '../lib/successor-instructions.mjs';
import { initialize, readChain, report, update } from '../lib/successor.mjs';

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-copilot-transfer-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

function writeLog(copilotHome, sessionId, messages) {
  const file = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const records = [
    {
      type: 'session.start',
      id: 'start-1',
      parentId: null,
      timestamp: '2026-12-21T10:00:00.000Z',
      data: { sessionId, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.114' },
    },
    ...messages.map((content, i) => ({
      type: 'user.message',
      id: `u-${i + 1}`,
      parentId: i === 0 ? 'start-1' : `u-${i}`,
      timestamp: `2026-12-21T10:00:0${i + 1}.000Z`,
      data: {
        content,
        transformedContent: `<current_datetime/>\n\n${content}`,
        messageId: `m-${i + 1}`,
        interactionId: `int-${i + 1}`,
        delivery: 'idle',
      },
    })),
  ];
  fs.writeFileSync(file, lines(records));
  return file;
}

test('Copilot succession completes prepare, yield, accept, amend-transfer, reconfirm, and retire with fresh counts', () => {
  const home = path.join(scratch, 'transfer-home');
  const copilotHome = path.join(scratch, 'transfer-copilot-home');
  const workspace = path.join(scratch, 'transfer-workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };

  const predId = '10000000-0000-4000-8000-000000000001';
  const succId = '10000000-0000-4000-8000-000000000002';
  const predLog = writeLog(copilotHome, predId, ['Implement feature X', 'Stop after staging']);
  const succLog = writeLog(copilotHome, succId, ['Successor launch brief']);

  const pred = { engine: 'copilot', session: predId, log: predLog };
  const succ = { engine: 'copilot', session: succId, log: succLog };

  const chain = initialize({
    caller: pred,
    workspace,
    task: 'Copilot transfer test',
    storage: 'external',
    compactions: 3,
    turns: 2,
    host,
  });
  const root = chain.root;
  assert.equal(report(chain).countsReport.due, true);

  update(root, pred, 'capture', { fromLine: 1, scope: 'Entire session belongs to task' }, host);
  fs.writeFileSync(path.join(root, 'continuation.md'), '# Continuation\nImplement feature X; stop after staging.\n');
  const prepared = update(root, pred, 'prepare', {}, host);
  const nonce = prepared.transfer.nonce;
  update(root, pred, 'yield', { nonce }, host);

  // An unaccepted transfer holds: the predecessor cannot retire before acceptance.
  assert.throws(() =>
    update(root, pred, 'retire', { nonce, retiredTitle: report(readChain(root)).titles.retired }, host),
  );
  assert.equal(readChain(root).owner.session, predId);

  // Successor confirms frozen digest and accepts.
  const handoffDir = path.dirname(prepared.transfer.handoff);
  fs.writeFileSync(
    path.join(handoffDir, 'confirmation.md'),
    `Confirmed digest ${prepared.transfer.instructions.sha256} and STARTING title.\n`,
  );
  update(root, succ, 'accept', { nonce }, host);

  // Post-freeze input arrives on predecessor -> amend-transfer + reconfirm.
  writeLog(copilotHome, predId, ['Implement feature X', 'Stop after staging', 'Also include docs']);
  const amendFile = path.join(scratch, 'amend-1.json');
  fs.writeFileSync(
    amendFile,
    JSON.stringify({
      version: 1,
      action: 'amend-transfer',
      chain: chain.id,
      nonce,
      generation: 1,
      expectedRevision: 0,
      assessment: 'Operator added docs requirement.',
      nextAction: 'Include docs before staging.',
      limitationAssessments: [],
    }),
  );
  const amended = update(root, pred, 'amend-transfer', { nonce, expectedRevision: 0, recordFile: amendFile }, host);
  assert.equal(amended.transfer.revision, 1);
  const revDir = path.join(handoffDir, 'revisions', '1');
  const newIds = amended.transfer.amendments[0].newEntryIds;
  fs.writeFileSync(
    path.join(revDir, 'confirmation.md'),
    `Reconfirmed digest ${amended.instructionSource.sha256} and entries ${newIds.join(', ')}.\n`,
  );
  update(root, succ, 'reconfirm', { nonce, revision: 1, expectedAcknowledgedRevision: 0 }, host);

  // Predecessor retires with exact RETIRED title; ownership commits to successor with fresh counts.
  const retiredTitle = report(readChain(root)).titles.retired;
  const retired = update(root, pred, 'retire', { nonce, retiredTitle }, host);
  assert.equal(retired.status, 'active');
  assert.equal(retired.generation, 2);
  assert.equal(retired.owner.session, succId);
  assert.equal(report(retired).countsReport.turns.count, 1);
  assert.equal(report(retired).countsReport.earlierSessions.length, 1);
});

test('Copilot succession supports stalled-transfer cancel-transfer and resume-cancelled recovery', () => {
  const home = path.join(scratch, 'recovery-home');
  const copilotHome = path.join(scratch, 'recovery-copilot-home');
  const workspace = path.join(scratch, 'recovery-workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };

  const predId = '20000000-0000-4000-8000-000000000001';
  const predLog = writeLog(copilotHome, predId, ['Start task']);
  const pred = { engine: 'copilot', session: predId, log: predLog };

  const chain = initialize({
    caller: pred,
    workspace,
    task: 'Copilot recovery test',
    storage: 'external',
    compactions: 3,
    turns: 5,
    host,
  });
  const root = chain.root;
  update(root, pred, 'capture', { fromLine: 1, scope: 'Entire session' }, host);
  fs.writeFileSync(path.join(root, 'continuation.md'), '# Continuation\nTask in progress.\n');
  const prepared = update(root, pred, 'prepare', {}, host);
  const nonce = prepared.transfer.nonce;
  update(root, pred, 'yield', { nonce }, host);

  const evDir = path.join(scratch, 'recovery-evidence');
  fs.mkdirSync(evDir, { recursive: true });
  const makeRecord = (action, includeUi) => {
    const evidence = ['launch', 'runtime', 'old-ui'].map((id) => {
      const file = path.join(evDir, `${action}-${id}.txt`);
      fs.writeFileSync(file, `Synthetic ${id} for ${chain.id}/${nonce}.\n`);
      return { id, path: file };
    });
    return {
      version: 1,
      action,
      chain: chain.id,
      nonce,
      generation: 1,
      reporter: { engine: 'copilot', session: predId },
      predecessor: { engine: 'copilot', session: predId, handle: 'term_pred' },
      successor: null,
      runtime: { id: 'synthetic-runtime', host: 'synthetic-host' },
      observation: { verdict: 'not-launched', at: new Date().toISOString() },
      assessment: 'Successor never launched; predecessor resumes cleanly.',
      launchEvidence: 'launch',
      runtimeEvidence: 'runtime',
      evidence,
      ...(includeUi
        ? {
            ui: {
              predecessor: {
                handle: 'term_pred',
                state: 'visible',
                title: report(readChain(root)).titles.current,
                evidence: 'old-ui',
              },
              successor: null,
            },
          }
        : {}),
    };
  };

  const cancelRecord = path.join(scratch, 'cancel.json');
  fs.writeFileSync(cancelRecord, JSON.stringify(makeRecord('cancel-transfer', false)));
  const cancelled = update(root, pred, 'cancel-transfer', { nonce, recordFile: cancelRecord }, host);
  assert.equal(cancelled.transfer.phase, 'cancelled');

  const resumeRecord = path.join(scratch, 'resume.json');
  fs.writeFileSync(resumeRecord, JSON.stringify(makeRecord('resume-cancelled', true)));
  const resumed = update(root, pred, 'resume-cancelled', { nonce, recordFile: resumeRecord }, host);
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.transfer, null);
});

test('Copilot due stop followed by capture and prepare succeeds without manual reconciliation and excludes the blocking reminder', () => {
  const home = path.join(scratch, 'due-stop-home');
  const copilotHome = path.join(scratch, 'due-stop-copilot-home');
  const workspace = path.join(scratch, 'due-stop-workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };

  const predId = '30000000-0000-4000-8000-000000000001';
  const predLog = path.join(copilotHome, 'session-state', predId, 'events.jsonl');
  fs.mkdirSync(path.dirname(predLog), { recursive: true });
  const reminder =
    'Succession 30000000-0000-4000-8000-000000000001, observed in the session log: compactions not established (threshold 3), 1/1 turns. Succession is due. Start no new work batch; prepare and transfer at the next safe checkpoint.';
  fs.writeFileSync(
    predLog,
    lines([
      {
        type: 'session.start',
        id: 'start-1',
        parentId: null,
        timestamp: '2026-12-22T10:00:00.000Z',
        data: { sessionId: predId, version: 1, producer: 'copilot-agent', copilotVersion: '1.0.117' },
      },
      {
        type: 'user.message',
        id: 'u-1',
        parentId: 'start-1',
        timestamp: '2026-12-22T10:00:01.000Z',
        data: {
          content: 'Implement feature Y and stop after verification.',
          transformedContent: '<current_datetime/>\n\nImplement feature Y and stop after verification.',
          messageId: 'm-1',
          interactionId: 'int-1',
          delivery: 'idle',
        },
      },
      {
        type: 'hook.end',
        id: 'h-1',
        parentId: 'u-1',
        timestamp: '2026-12-22T10:00:02.000Z',
        data: {
          hookInvocationId: 'inv-1',
          hookType: 'agentStop',
          success: true,
          output: { decision: 'block', reason: reminder },
        },
      },
      {
        type: 'user.message',
        __copilotOriginatingMessageId: 'm-1',
        id: 'u-2',
        parentId: 'h-1',
        timestamp: '2026-12-22T10:00:03.000Z',
        data: {
          content: reminder,
          transformedContent: `<current_datetime/>\n\n${reminder}`,
          messageId: 'm-2',
          interactionId: 'int-2',
          delivery: 'queued',
        },
      },
    ]),
  );

  const pred = { engine: 'copilot', session: predId, log: predLog };
  const chain = initialize({
    caller: pred,
    workspace,
    task: 'Copilot due-stop transfer test',
    storage: 'external',
    compactions: 3,
    turns: 1,
    host,
  });
  const root = chain.root;
  assert.equal(report(chain).countsReport.due, true);

  const captured = update(root, pred, 'capture', { fromLine: 1, scope: 'Entire session belongs to task' }, host);
  const record = JSON.parse(fs.readFileSync(captured.instructionSource.file, 'utf8'));
  const segment = record.segments[0];
  assert.deepEqual(
    segment.entries.map((e) => e.texts),
    [['Implement feature Y and stop after verification.']],
  );
  assert.deepEqual(segment.limitations, []);

  fs.writeFileSync(path.join(root, 'continuation.md'), '# Continuation\nImplement feature Y.\n');
  const prepared = update(root, pred, 'prepare', {}, host);
  assert.equal(prepared.transfer.phase, 'prepared');
});

const REWIND_REASON =
  'rewound conversation; removed prompts are absent from this log and active instruction history needs reconciliation';

/** An initialized chain whose log this test rewrites the way Copilot does. */
function markerFixture(name, sessionId, messages) {
  const home = path.join(scratch, `${name}-home`);
  const copilotHome = path.join(scratch, `${name}-copilot-home`);
  const workspace = path.join(scratch, `${name}-workspace`);
  for (const dir of [home, workspace]) fs.mkdirSync(dir, { recursive: true });
  const host = {
    platform: process.platform,
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, COPILOT_HOME: copilotHome },
  };
  const log = writeLog(copilotHome, sessionId, messages);
  const caller = { engine: 'copilot', session: sessionId, log };
  const chain = initialize({ caller, workspace, task: name, storage: 'external', compactions: 3, turns: 9, host });
  const root = chain.root;
  fs.writeFileSync(path.join(root, 'continuation.md'), '# Continuation\nKeep the surviving instructions.\n');
  return {
    chain,
    root,
    log,
    copilotHome,
    run: (action, options = {}, as = caller) => update(root, as, action, options, host),
    // Rewinding drops the removed records and appends its marker in one step.
    mark: (infoType, id, surviving) => {
      if (surviving) writeLog(copilotHome, sessionId, surviving);
      fs.appendFileSync(log, lines([{ type: 'session.info', id, parentId: 'u-1', data: { infoType } }]));
    },
    segment: () => readSources(readChain(root)).packet.segments.at(-1),
    committed: () => {
      const files = ['state.json', ...fs.readdirSync(path.join(root, 'instructions')).map((v) => `instructions/${v}`)];
      return Object.fromEntries(files.sort().map((v) => [v, fs.readFileSync(path.join(root, v), 'utf8')]));
    },
  };
}

function reconcile(f, limitation) {
  const resolutionFile = path.join(f.root, 'resolution.md');
  fs.writeFileSync(resolutionFile, 'The operator confirmed that the removed prompt gave no task instruction.\n');
  f.run('reconcile-source', { generation: 1, limitationId: limitation.id, resolutionFile });
}

for (const [label, sessionId, captureBeforeRewind] of [
  ['a first capture after a rewind', '40000000-0000-4000-8000-000000000001', false],
  ['a refresh after a rewind removed only newer prompts', '40000000-0000-4000-8000-000000000002', true],
]) {
  test(`Copilot prepare refuses ${label} until the missing prompts are reconciled`, () => {
    const kept = ['Implement feature X', 'Stop after staging'];
    const f = markerFixture(`rewind-${captureBeforeRewind}`, sessionId, kept);
    const scope = { fromLine: 1, scope: 'Entire session' };
    if (captureBeforeRewind) {
      f.run('capture', scope);
      assert.deepEqual(f.segment().limitations, []);
    }
    writeLog(f.copilotHome, sessionId, [...kept, 'Do not touch the installer']);
    f.mark('rewind', 'rewind-1', kept);
    f.run('capture', captureBeforeRewind ? {} : scope);

    const { entries, limitations } = f.segment();
    assert.deepEqual(
      entries.map((v) => v.texts),
      kept.map((v) => [v]),
    );
    assert.deepEqual(
      limitations.map(({ line, reason, entry }) => ({ line, reason, entry })),
      [{ line: 4, reason: REWIND_REASON, entry: 'rewind-1' }],
    );
    assert.throws(() => f.run('prepare'), /unsupported or ambiguous input remains; record source reconciliation/);
    reconcile(f, limitations[0]);
    assert.equal(f.run('prepare').transfer.phase, 'prepared');
  });
}

test('Copilot capture refuses a rewind that removed captured prompts and leaves state and evidence unchanged', () => {
  const sessionId = '40000000-0000-4000-8000-000000000003';
  const f = markerFixture('rewind-captured', sessionId, ['Implement feature X', 'Stop after staging']);
  f.run('capture', { fromLine: 1, scope: 'Entire session' });
  const before = f.committed();
  // The first log is shorter than the captured prefix; the second is longer but differs within it.
  for (const extra of [[], ['A much longer replacement prompt that extends past the captured prefix. '.repeat(20)]]) {
    f.mark('rewind', 'rewind-1', ['Implement feature X', ...extra]);
    for (const action of ['capture', 'prepare']) {
      assert.throws(
        () => f.run(action),
        /captured log prefix changed or was truncated; retained evidence is unchanged/,
      );
      assert.deepEqual(f.committed(), before, action);
    }
  }
});

test('Copilot yield and retire refuse a rewind after the freeze until it is assessed and reconfirmed', () => {
  const sessionId = '40000000-0000-4000-8000-000000000004';
  const kept = ['Implement feature X', 'Stop after staging'];
  const f = markerFixture('rewind-frozen', sessionId, kept);
  f.run('capture', { fromLine: 1, scope: 'Entire session' });
  const prepared = f.run('prepare');
  const { nonce } = prepared.transfer;
  const succId = '40000000-0000-4000-8000-000000000005';
  const succ = {
    engine: 'copilot',
    session: succId,
    log: writeLog(f.copilotHome, succId, ['Successor launch brief']),
  };
  const newInput = /new input arrived after the source freeze/;

  const amend = (expectedRevision) => {
    const recordFile = path.join(f.root, `amend-${expectedRevision}.json`);
    const write = (limitationAssessments) =>
      fs.writeFileSync(
        recordFile,
        JSON.stringify({
          version: 1,
          action: 'amend-transfer',
          chain: f.chain.id,
          nonce,
          generation: 1,
          expectedRevision,
          assessment: 'The conversation was rewound after the freeze.',
          nextAction: 'Ask the operator which instruction was removed.',
          limitationAssessments,
        }),
      );
    write([]);
    let limitationId;
    assert.throws(
      () => f.run('amend-transfer', { nonce, expectedRevision, recordFile }),
      (error) => {
        limitationId = error.message.match(
          /assessment is required for generation 1 line \d+ ([a-f0-9]{64}): rewound/,
        )?.[1];
        return limitationId !== undefined;
      },
    );
    write([{ limitationId, text: 'The removed prompt is unknown; the successor asks before acting.' }]);
    const amended = f.run('amend-transfer', { nonce, expectedRevision, recordFile });
    assert.deepEqual(amended.transfer.amendments.at(-1).newEntryIds, []);
    assert.deepEqual(amended.transfer.amendments.at(-1).newLimitationIds, [limitationId]);
    return { digest: amended.instructionSource.sha256, limitationId };
  };
  const handoffDir = path.dirname(prepared.transfer.handoff);
  const confirm = (dir, { digest, limitationId }) =>
    fs.writeFileSync(path.join(dir, 'confirmation.md'), `Confirmed digest ${digest} and limitation ${limitationId}.\n`);

  f.mark('rewind', 'rewind-1');
  assert.throws(() => f.run('yield', { nonce }), newInput);
  const first = amend(0);
  f.run('yield', { nonce });
  confirm(handoffDir, first);
  f.run('accept', { nonce }, succ);
  assert.equal(readChain(f.root).transfer.phase, 'confirmed');

  f.mark('rewind', 'rewind-2');
  const retire = () => f.run('retire', { nonce, retiredTitle: report(readChain(f.root)).titles.retired });
  assert.throws(retire, newInput);
  const second = amend(1);
  assert.throws(retire, /reconfirm/i);
  confirm(path.join(handoffDir, 'revisions', '2'), second);
  f.run('reconfirm', { nonce, revision: 2, expectedAcknowledgedRevision: 1 }, succ);
  assert.equal(retire().owner.session, succId);
});

test('Copilot first capture, refresh and yield accept a fork marker with complete history', () => {
  const sessionId = '40000000-0000-4000-8000-000000000006';
  const f = markerFixture('fork', sessionId, ['Implement feature X', 'Stop after staging']);
  f.mark('fork', 'fork-1');
  f.run('capture', { fromLine: 1, scope: 'Entire session' });
  assert.deepEqual(f.segment().limitations, []);
  f.mark('fork', 'fork-2');
  f.run('capture');
  assert.deepEqual(f.segment().limitations, []);
  const { nonce } = f.run('prepare').transfer;
  f.mark('fork', 'fork-3');
  assert.equal(f.run('yield', { nonce }).transfer.phase, 'yielded');
  assert.equal(f.segment().entries.length, 2);
});
