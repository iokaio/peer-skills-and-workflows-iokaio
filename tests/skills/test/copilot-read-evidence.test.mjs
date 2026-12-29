// Copilot read evidence: `view` returns raw file content and `bash` returns
// shell output, so a same-name foreign copy (for example a personal skill
// outside the attempt) can show the candidate's text. Copilot earns body
// credit only for reads whose path resolves through the workspace or the
// materialized source to the candidate file and whose output shows it;
// other engines keep their existing read contracts.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after } from 'node:test';
import { test } from '../../../tools/test-support/links.mjs';
import { engineFor } from '../lib/engines.mjs';
import {
  CLASSIFIER,
  classifySkillReads,
  classifySourceReads,
  skillSignatures,
  sourceSignatures,
} from '../lib/inspect.mjs';
import { makeSource, temporaryDirectory } from '../test-support/fixtures.mjs';

const scratch = temporaryDirectory('copilot-read-evidence');
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const copilot = engineFor('copilot');
const SKILLS = ['clarify-artifact', 'write-for-humans', 'write-for-agents'];
const GUIDANCE = 'docs/writing-guidance.md';
const GUIDANCE_TEXT = '# Writing guidance\n\nWrite directly.\nEnd cleanly.\n';

function fixture(label) {
  const root = path.join(scratch, label);
  const sourceRoot = makeSource(path.join(root, 'source'));
  fs.writeFileSync(path.join(sourceRoot, GUIDANCE), GUIDANCE_TEXT);
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.join(workspace, '.agents', 'skills'), { recursive: true });
  for (const skill of SKILLS)
    fs.symlinkSync(
      path.join(sourceRoot, 'skills', skill),
      path.join(workspace, '.agents', 'skills', skill),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  const foreign = path.join(root, 'personal-home');
  fs.mkdirSync(path.join(foreign, '.agents', 'skills', 'clarify-artifact'), { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md'),
    path.join(foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md'),
  );
  fs.mkdirSync(path.join(foreign, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(foreign, GUIDANCE), GUIDANCE_TEXT);
  return {
    sourceRoot,
    workspace,
    foreign,
    body: fs.readFileSync(path.join(sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md'), 'utf8'),
    signatures: skillSignatures(sourceRoot, SKILLS),
    sourceSigs: sourceSignatures(sourceRoot, [GUIDANCE]),
  };
}

/** A complete Copilot trace whose only tool call is `toolName` with `args`, answered with `content`. */
function copilotEvents(toolName, args, content) {
  return copilot.events(
    [
      { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' } },
      { type: 'tool.execution_start', data: { toolCallId: 't1', toolName, arguments: args } },
      {
        type: 'tool.execution_complete',
        data: {
          toolCallId: 't1',
          success: true,
          ...(toolName === 'bash' ? { shellExecution: { exitCode: 0 } } : {}),
          result: { content: toolName === 'bash' ? `${content}<shellId: 0 completed with exit code 0>` : content },
        },
      },
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
      { type: 'result', exitCode: 0 },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n'),
  );
}

test('Copilot earns skill-body credit only for a candidate-resolved read whose output shows the body; a same-name foreign copy never does', () => {
  const f = fixture('skills');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const foreignCopy = path.join(f.foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const classify = (events) =>
    classifySkillReads(events, SKILLS, { signatures: f.signatures, workspace: f.workspace, sourceRoot: f.sourceRoot })[
      'clarify-artifact'
    ];

  // Candidate reads through the workspace link earn body credit.
  assert.equal(classify(copilotEvents('view', { path: linked }, f.body)).body, true, 'view of the linked candidate');
  assert.equal(
    classify(copilotEvents('bash', { command: `cat '${linked}'` }, f.body)).body,
    true,
    'cat of the linked candidate',
  );

  // A same-name foreign copy with matching content earns nothing, by view or by shell.
  const foreignView = classify(copilotEvents('view', { path: foreignCopy }, f.body));
  assert.equal(foreignView.body, false, 'view of a foreign copy earns no body credit');
  const foreignCat = classify(copilotEvents('bash', { command: `cat '${foreignCopy}'` }, f.body));
  assert.equal(foreignCat.body, false, 'cat of a foreign copy earns no body credit');
  // Shell output matching the signature without a candidate path argument earns nothing either.
  const unattributed = classify(copilotEvents('bash', { command: 'node print-skill.mjs' }, f.body));
  assert.equal(unattributed.body, false, 'matching output from an unattributed command earns no body credit');

  // A candidate read whose output does not show the whole body is not a body read.
  const sliced = classify(copilotEvents('view', { path: linked, view_range: [1, 2] }, '---\nname: clarify-artifact\n'));
  assert.equal(sliced.body, false, 'a sliced view earns no body credit');

  // Claude's legacy Read contract is unchanged: the same foreign path still counts there.
  const claudeRead = { kind: 'tool', tool: 'Read', input: { file_path: foreignCopy }, output: f.body };
  assert.equal(classify([claudeRead]).body, true, 'legacy Read keeps its path-based credit');
});

test('Copilot earns source-file body credit only for candidate-resolved reads; a foreign copy of a source file does not', () => {
  const f = fixture('sources');
  const candidate = path.join(f.sourceRoot, GUIDANCE);
  const foreignCopy = path.join(f.foreign, GUIDANCE);
  const classify = (events) =>
    classifySourceReads(events, [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE];

  assert.equal(classify(copilotEvents('view', { path: candidate }, GUIDANCE_TEXT)).body, true, 'candidate view');
  assert.equal(
    classify(copilotEvents('bash', { command: `cat '${candidate}'` }, GUIDANCE_TEXT)).body,
    true,
    'candidate cat',
  );
  assert.equal(classify(copilotEvents('view', { path: foreignCopy }, GUIDANCE_TEXT)).body, false, 'foreign view');
  assert.equal(
    classify(copilotEvents('bash', { command: `cat '${foreignCopy}'` }, GUIDANCE_TEXT)).body,
    false,
    'foreign cat',
  );

  const claudeRead = { kind: 'tool', tool: 'Read', input: { file_path: foreignCopy }, output: GUIDANCE_TEXT };
  assert.equal(classify([claudeRead]).body, true, 'legacy Read keeps its suffix-and-output credit');
});

test('Copilot normalized reads and shell commands name a pending candidate-path check, not a verified provenance', () => {
  const read = copilotEvents('view', { path: '/w/a.md' }, 'a').find((event) => event.tool === 'Read');
  const shell = copilotEvents('bash', { command: 'cat /w/a.md' }, 'a').find((event) => event.kind === 'command');
  for (const [label, event] of [
    ['view', read],
    ['bash', shell],
  ]) {
    assert.equal(event.readMeta.provenanceCheck, 'candidate-path', `${label} carries the pending check`);
    assert.equal(Object.hasOwn(event.readMeta, 'provenance'), false, `${label} claims no verified provenance`);
  }
});

/** A complete Copilot trace of several `view` calls, each `[args, content]`. */
function copilotViews(...calls) {
  return copilot.events(
    [
      { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' } },
      ...calls.flatMap(([args, content], index) => [
        { type: 'tool.execution_start', data: { toolCallId: `v${index}`, toolName: 'view', arguments: args } },
        { type: 'tool.execution_complete', data: { toolCallId: `v${index}`, success: true, result: { content } } },
      ]),
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
      { type: 'result', exitCode: 0 },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n'),
  );
}

test('Copilot raw reads earn body credit only for the whole candidate file; ranges, sparse anchors, disjoint excerpts and middle truncation do not', () => {
  const f = fixture('whole-file');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const skillBody = (events) =>
    classifySkillReads(events, SKILLS, { signatures: f.signatures, workspace: f.workspace, sourceRoot: f.sourceRoot })[
      'clarify-artifact'
    ].body;
  const repeated = 'docs/repeated.md';
  const repeatedText = '# Repeated\n\nFirst paragraph.\n\nSecond paragraph.\n\n# Repeated\n';
  fs.writeFileSync(path.join(f.sourceRoot, repeated), repeatedText);
  const candidate = path.join(f.sourceRoot, repeated);
  const sourceBody = (events) =>
    classifySourceReads(events, [repeated], {
      signatures: sourceSignatures(f.sourceRoot, [repeated]),
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[repeated].body;

  // Whole-file reads still count, with CRLF endings, without a trailing newline or with line-number prefixes.
  assert.equal(skillBody(copilotViews([{ path: linked }, f.body])), true, 'whole view');
  assert.equal(skillBody(copilotViews([{ path: linked }, f.body.replace(/\n/g, '\r\n')])), true, 'CRLF view');
  assert.equal(skillBody(copilotViews([{ path: linked }, f.body.trimEnd()])), true, 'no trailing newline');
  const numbered = f.body
    .trimEnd()
    .split('\n')
    .map((line, index) => `${String(index + 1).padStart(6)}\t${line}`)
    .join('\n');
  assert.equal(skillBody(copilotViews([{ path: linked }, numbered])), true, 'line-numbered view');

  // A range ending at the first heading shows the name and heading but not the body.
  const lines = f.body.split('\n');
  const headingAt = lines.findIndex((line) => line.startsWith('# '));
  const head = `${lines.slice(0, headingAt + 1).join('\n')}\n`;
  assert.equal(
    skillBody(copilotViews([{ path: linked, view_range: [1, headingAt + 1] }, head])),
    false,
    'range ending at the first heading',
  );

  // An unbounded read whose output keeps the anchors but drops the middle.
  const middleDropped = `${lines.slice(0, headingAt + 1).join('\n')}\n[... truncated ...]\n${lines.at(-2)}\n`;
  assert.equal(skillBody(copilotViews([{ path: linked }, middleDropped])), false, 'middle-truncated view');

  // Identical first and last lines: a one-line output shows both anchors but not the file.
  assert.equal(sourceBody(copilotViews([{ path: candidate }, '# Repeated\n'])), false, 'sparse anchors');

  // Two disjoint bounded excerpts never combine into body credit.
  assert.equal(
    sourceBody(
      copilotViews(
        [{ path: candidate, view_range: [1, 1] }, '# Repeated\n'],
        [{ path: candidate, view_range: [7, 7] }, '# Repeated\n'],
      ),
    ),
    false,
    'disjoint excerpts',
  );
  const guidance = path.join(f.sourceRoot, GUIDANCE);
  const guidanceLines = GUIDANCE_TEXT.split('\n');
  assert.equal(
    classifySourceReads(
      copilotViews(
        [{ path: guidance, view_range: [1, 1] }, `${guidanceLines[0]}\n`],
        [{ path: guidance, view_range: [4, 4] }, `${guidanceLines[3]}\n`],
      ),
      [GUIDANCE],
      { signatures: f.sourceSigs, workspace: f.workspace, sourceRoot: f.sourceRoot },
    )[GUIDANCE].body,
    false,
    'first-line and last-line excerpts',
  );
});

test('Copilot shell reads earn body credit only for a single zero-exit candidate read command; failed, compound/mixed, and split foreign excerpts do not', () => {
  const f = fixture('shell-rules');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const foreignSkill = path.join(f.foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const candidateGuidance = path.join(f.sourceRoot, GUIDANCE);
  const foreignGuidance = path.join(f.foreign, GUIDANCE);
  const bashTrace = (...calls) =>
    copilot.events(
      [
        { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' } },
        ...calls.flatMap(([command, content, { success = true, exitCode = 0 } = {}], index) => [
          { type: 'tool.execution_start', data: { toolCallId: `b${index}`, toolName: 'bash', arguments: { command } } },
          {
            type: 'tool.execution_complete',
            data: {
              toolCallId: `b${index}`,
              success,
              shellExecution: { exitCode },
              result: { content: `${content}<shellId: ${index} completed with exit code ${exitCode}>` },
            },
          },
        ]),
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', exitCode: 0 },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    );
  const skillRes = (events) =>
    classifySkillReads(events, SKILLS, { signatures: f.signatures, workspace: f.workspace, sourceRoot: f.sourceRoot })[
      'clarify-artifact'
    ];
  const sourceRes = (events) =>
    classifySourceReads(events, [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE];

  // (1) Nonzero exit / failed bash read earns no body credit and records failed-read.
  const failedSkill = skillRes(bashTrace([`cat '${linked}'`, f.body, { success: false, exitCode: 1 }]));
  assert.equal(failedSkill.body, false, 'failed skill bash earns no body credit');
  assert.ok(
    failedSkill.evidence.some((e) => e.result === 'failed-read' || e.basis === 'failed-read'),
    'failed skill bash records failed-read',
  );
  const failedSource = sourceRes(
    bashTrace([`cat '${candidateGuidance}'`, GUIDANCE_TEXT, { success: true, exitCode: 1 }]),
  );
  assert.equal(failedSource.body, false, 'nonzero exitCode source bash earns no body credit');
  assert.ok(
    failedSource.evidence.some((e) => e.result === 'failed-read' || e.basis === 'failed-read'),
    'nonzero exitCode source bash records failed-read',
  );

  // (2) Compound mixed command (ls candidate && cat foreign) is unresolved, not body.
  const compoundSkill = skillRes(bashTrace([`ls '${linked}' && cat '${foreignSkill}'`, f.body]));
  assert.equal(compoundSkill.body, false, 'compound mixed skill command earns no body credit');
  assert.ok(
    compoundSkill.evidence.some((e) => e.result === 'unresolved'),
    'compound mixed skill command classified unresolved',
  );
  const compoundSource = sourceRes(bashTrace([`ls '${candidateGuidance}' && cat '${foreignGuidance}'`, GUIDANCE_TEXT]));
  assert.equal(compoundSource.body, false, 'compound mixed source command earns no body credit');
  assert.ok(
    compoundSource.evidence.some((e) => e.result === 'unresolved'),
    'compound mixed source command classified unresolved',
  );

  // Mixed candidate + foreign arguments in a single command are also unresolved.
  const mixedArgs = sourceRes(bashTrace([`cat '${candidateGuidance}' '${foreignGuidance}'`, GUIDANCE_TEXT]));
  assert.equal(mixedArgs.body, false, 'mixed candidate+foreign arguments earn no body credit');

  // (3) Split excerpts across Copilot bash calls never combine into chunked-output body credit.
  const gLines = GUIDANCE_TEXT.split('\n');
  const splitShell = sourceRes(
    bashTrace(
      [`head -n 1 '${candidateGuidance}'`, `${gLines[0]}\n`],
      [`tail -n 1 '${candidateGuidance}'`, `${gLines[3]}\n`],
    ),
  );
  assert.equal(splitShell.body, false, 'split Copilot shell excerpts stay out of chunked-output pool');

  // Legacy shell command (no provenanceCheck) keeps existing behavior.
  const legacyShell = classifySourceReads(
    [{ kind: 'command', text: `cat '${foreignGuidance}'`, exitCode: 0, output: GUIDANCE_TEXT }],
    [GUIDANCE],
    { signatures: f.sourceSigs, workspace: f.workspace, sourceRoot: f.sourceRoot },
  )[GUIDANCE];
  assert.equal(legacyShell.body, true, 'legacy shell command keeps existing credit');
});

test('Copilot Skill calls set invoked only on successful completion with exact skill identity; failed, denied, and overlapping names do not', () => {
  const f = fixture('skill-tool');
  const skillTrace = (skillArg, completeData) =>
    copilot.events(
      [
        { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' } },
        { type: 'tool.execution_start', data: { toolCallId: 's1', toolName: 'skill', arguments: { skill: skillArg } } },
        { type: 'tool.execution_complete', data: { toolCallId: 's1', ...completeData } },
        { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
        { type: 'result', exitCode: 0 },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    );
  const classify = (events) =>
    classifySkillReads(events, SKILLS, { signatures: f.signatures, workspace: f.workspace, sourceRoot: f.sourceRoot })[
      'clarify-artifact'
    ];

  // Denied Skill call: not invoked, denial emitted, diagnostic observation retained.
  const deniedEvents = skillTrace('clarify-artifact', {
    success: false,
    error: { code: 'denied', message: 'permission denied' },
  });
  assert.ok(deniedEvents.some((e) => e.kind === 'denial' && e.tool === 'skill'));
  const denied = classify(deniedEvents);
  assert.equal(denied.invoked, false, 'denied Copilot Skill call does not set invoked');
  assert.ok(denied.evidence.length > 0, 'denied Copilot Skill call retains diagnostic observation');

  // Failed Skill call: not invoked, diagnostic observation retained.
  const failed = classify(
    skillTrace('clarify-artifact', { success: false, error: { code: 'not_found', message: 'missing' } }),
  );
  assert.equal(failed.invoked, false, 'failed Copilot Skill call does not set invoked');
  assert.ok(failed.evidence.length > 0, 'failed Copilot Skill call retains diagnostic observation');

  // Overlapping name: not invoked.
  const overlapping = classify(skillTrace('clarify-artifact-extra', { success: true, result: { content: 'loaded' } }));
  assert.equal(overlapping.invoked, false, 'overlapping Copilot Skill name does not set invoked');

  // Exact bare and namespaced matches on success: invoked.
  assert.equal(
    classify(skillTrace('clarify-artifact', { success: true, result: { content: 'loaded' } })).invoked,
    true,
    'exact bare Copilot Skill call sets invoked',
  );
  assert.equal(
    classify(skillTrace('peer:clarify-artifact', { success: true, result: { content: 'loaded' } })).invoked,
    true,
    'exact namespaced Copilot Skill call sets invoked',
  );

  // Legacy Claude Skill event keeps substring matching.
  const legacyClaude = classify([{ kind: 'tool', tool: 'Skill', input: { skill: 'peer:clarify-artifact-extra' } }]);
  assert.equal(legacyClaude.invoked, true, 'legacy Claude Skill substring matching stays unchanged');
});

test('Copilot view paths containing spaces preserve candidate source-read credit', () => {
  const f = fixture('space-path');
  const spaced = 'docs/my guide.md';
  const spacedText = '# My Guide\n\nSpace path content.\n';
  fs.writeFileSync(path.join(f.sourceRoot, spaced), spacedText);
  const candidate = path.join(f.sourceRoot, spaced);
  const res = classifySourceReads(copilotEvents('view', { path: candidate }, spacedText), [spaced], {
    signatures: sourceSignatures(f.sourceRoot, [spaced]),
    workspace: f.workspace,
    sourceRoot: f.sourceRoot,
  })[spaced];
  assert.equal(res.body, true, 'Copilot view of a candidate source file with spaces in its path earns body credit');
});

/** A fixture whose clarify-artifact SKILL.md and guidance are long enough that a head or first/last excerpt is visibly partial. */
function longFixture(label) {
  const f = fixture(label);
  const skillFile = path.join(f.sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md');
  const body = `---\nname: clarify-artifact\ndescription: long fake clarify-artifact\n---\n\n# clarify-artifact\n\n${Array.from(
    { length: 30 },
    (_, index) => `Rule ${index + 1}: keep going.`,
  ).join('\n')}\n\nEnd of skill.\n`;
  fs.writeFileSync(skillFile, body);
  const guidance = `# Writing guidance\n\n${Array.from({ length: 20 }, (_, index) => `Line ${index + 1}.`).join('\n')}\nEnd cleanly.\n`;
  fs.writeFileSync(path.join(f.sourceRoot, GUIDANCE), guidance);
  return {
    ...f,
    body,
    guidance,
    signatures: skillSignatures(f.sourceRoot, SKILLS),
    sourceSigs: sourceSignatures(f.sourceRoot, [GUIDANCE]),
  };
}

/** `text` as `cat -n` prints it. */
function numbered(text) {
  return text
    .replace(/\n$/, '')
    .split('\n')
    .map((line, index) => `${String(index + 1).padStart(6)}\t${line}`)
    .join('\n');
}

test('Copilot candidate-path shell reads earn body credit only when the output is the whole file; head-only and first/last-line excerpts do not', () => {
  const f = longFixture('shell-whole-file');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const candidate = path.join(f.sourceRoot, GUIDANCE);
  const skill = (events) =>
    classifySkillReads(events, SKILLS, { signatures: f.signatures, workspace: f.workspace, sourceRoot: f.sourceRoot })[
      'clarify-artifact'
    ];
  const source = (events) =>
    classifySourceReads(events, [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE];

  // Whole-file positives: plain and numbered output.
  assert.equal(skill(copilotEvents('bash', { command: `cat '${linked}'` }, f.body)).body, true, 'cat of the skill');
  assert.equal(
    skill(copilotEvents('bash', { command: `cat -n '${linked}'` }, numbered(f.body))).body,
    true,
    'cat -n of the skill',
  );
  assert.equal(
    source(copilotEvents('bash', { command: `cat '${candidate}'` }, f.guidance)).body,
    true,
    'cat of the source',
  );
  assert.equal(
    source(copilotEvents('bash', { command: `cat -n '${candidate}'` }, numbered(f.guidance))).body,
    true,
    'cat -n of the source',
  );

  // A head-only skill read and a first/last-line source read are partial.
  const head = f.body.split('\n').slice(0, 12).join('\n');
  assert.equal(
    skill(copilotEvents('bash', { command: `sed -n '1,12p' '${linked}'` }, head)).body,
    false,
    'sed head of the skill',
  );
  const lines = f.guidance.replace(/\n$/, '').split('\n');
  const ends = `${lines[0]}\n${lines.at(-1)}`;
  assert.equal(
    source(copilotEvents('bash', { command: `sed -n '1p;$p' '${candidate}'` }, ends)).body,
    false,
    'sed first/last line of the source',
  );
});

test('Copilot candidate-path shell attribution rejects outer compound wrappers, trailing wrapper arguments, unclosed quotes and command substitution', () => {
  const f = fixture('shell-wrappers');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const candidate = path.join(f.sourceRoot, GUIDANCE);
  const skill = (command) =>
    classifySkillReads(copilotEvents('bash', { command }, f.body), SKILLS, {
      signatures: f.signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })['clarify-artifact'].body;
  const source = (command) =>
    classifySourceReads(copilotEvents('bash', { command }, GUIDANCE_TEXT), [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE].body;

  // The whole outer command as one shell wrapper still unwraps and counts.
  assert.equal(skill(`bash -c 'cat "${linked}"'`), true, 'a sole bash -c wrapper');
  assert.equal(source(`/bin/zsh -lc 'cat "${candidate}"'`), true, 'a sole zsh -lc wrapper');

  for (const [label, command] of [
    ['outer compound after the wrapper', `bash -c 'cat "${linked}"' && pwd`],
    ['trailing wrapper argument', `bash -c 'cat "${linked}"' extra`],
    ['unclosed wrapper quote', `bash -c 'cat "${linked}"`],
    ['backtick substitution', `cat '${linked}' \`true\``],
    ['dollar substitution in double quotes', `cat '${linked}' "$(true)"`],
  ])
    assert.equal(skill(command), false, `${label}: skill body`);
  for (const [label, command] of [
    ['outer compound after the wrapper', `bash -c 'cat "${candidate}"' && pwd`],
    ['backtick substitution', `cat '${candidate}' \`true\``],
    ['dollar substitution in double quotes', `cat "${candidate}" "$(true)"`],
  ])
    assert.equal(source(command), false, `${label}: source body`);

  // Legacy engines keep their simpleCommands contract: a Claude Bash with an outer compound still counts.
  const claudeBash = {
    kind: 'tool',
    tool: 'Bash',
    input: { command: `bash -c 'cat "${linked}"' && pwd` },
    output: f.body,
  };
  assert.equal(
    classifySkillReads([claudeBash], SKILLS, {
      signatures: f.signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })['clarify-artifact'].body,
    true,
    'legacy Bash keeps its contract',
  );
});

test('Copilot structured view paths keep significant leading and trailing whitespace', () => {
  const f = fixture('edge-whitespace');
  const trailing = 'docs/trailing.md ';
  const text = '# Edge\n\nKeep the spaces.\n';
  fs.writeFileSync(path.join(f.sourceRoot, 'docs', 'trailing.md '), text);
  // A workspace link whose name starts with a space makes a relative path with a leading space.
  fs.symlinkSync(f.sourceRoot, path.join(f.workspace, ' src'));
  const tracked = [trailing, GUIDANCE];
  const signatures = sourceSignatures(f.sourceRoot, tracked);
  const classify = (viewPath, content) =>
    classifySourceReads(copilotEvents('view', { path: viewPath }, content), tracked, {
      signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    });
  assert.equal(
    classify(path.join(f.sourceRoot, 'docs', 'trailing.md '), text)[trailing].body,
    true,
    'an absolute view path keeps its trailing space',
  );
  assert.equal(
    classify(` src/${GUIDANCE}`, GUIDANCE_TEXT)[GUIDANCE].body,
    true,
    'a relative view path keeps its leading space',
  );
  // A blank path is still no path.
  assert.equal(classify('   ', GUIDANCE_TEXT)[GUIDANCE].body, false, 'a whitespace-only view path is absent');
});

test('Copilot candidate-path shell attribution rejects unquoted redirections while keeping quoted angle brackets literal', () => {
  const f = fixture('shell-redirections');
  const candidate = path.join(f.sourceRoot, GUIDANCE);
  const foreign = path.join(f.foreign, GUIDANCE);
  const outFile = path.join(f.workspace, 'out.txt');
  // Windows forbids angle brackets in filenames. Exercise another redirection operator there.
  const quotedRelative = process.platform === 'win32' ? 'docs/a&b.md' : 'docs/a<b>.md';
  const quotedText = '# Angle Brackets\n\nLiteral quoted path.\n';
  fs.writeFileSync(path.join(f.sourceRoot, quotedRelative), quotedText);
  const quotedCandidate = path.join(f.sourceRoot, quotedRelative);
  const tracked = [GUIDANCE, quotedRelative];
  const signatures = sourceSignatures(f.sourceRoot, tracked);
  const classify = (command, output, target = GUIDANCE) =>
    classifySourceReads(copilotEvents('bash', { command }, output), tracked, {
      signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[target];

  for (const [label, command] of [
    ['input redirection', `cat < '${candidate}'`],
    [
      'attached foreign input redirection',
      `node -e "process.stdout.write(require('fs').readFileSync(0,'utf8'))" <"${foreign}" "${candidate}"`,
    ],
    ['output redirection', `cat '${candidate}' > '${outFile}'`],
  ]) {
    const res = classify(command, GUIDANCE_TEXT);
    assert.equal(res.body, false, `${label}: earns no body credit`);
    assert.ok(
      res.evidence.some((entry) => entry.result === 'unresolved'),
      `${label}: recorded as unresolved`,
    );
  }

  const quoted = classify(`cat '${quotedCandidate}'`, quotedText, quotedRelative);
  assert.equal(quoted.body, true, 'quoted path containing shell operators stays literal and earns body credit');
});

test('Copilot candidate-path shell reads credit only bare cat and print-only sed whose every file operand is the candidate', () => {
  const f = fixture('shell-verbs');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const candidate = path.join(f.sourceRoot, GUIDANCE);
  const foreignGuidance = path.join(f.foreign, GUIDANCE);
  const sourceRead = (command, output = GUIDANCE_TEXT) =>
    classifySourceReads(copilotEvents('bash', { command }, output), [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE];
  const skillBody = (command) =>
    classifySkillReads(copilotEvents('bash', { command }, f.body), SKILLS, {
      signatures: f.signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })['clarify-artifact'].body;

  for (const [label, command, output] of [
    ['plain cat', `cat "${candidate}"`, GUIDANCE_TEXT],
    ['cat with a display-only flag', `cat -n "${candidate}"`, numbered(GUIDANCE_TEXT)],
    ['cat ending options', `cat -- "${candidate}"`, GUIDANCE_TEXT],
    ['sed with an empty script', `sed '' "${candidate}"`, GUIDANCE_TEXT],
    ['sed -n with a whole-file range', `sed -n '1,$p' "${candidate}"`, GUIDANCE_TEXT],
    ['sed -n with a bare p', `sed -n p "${candidate}"`, GUIDANCE_TEXT],
  ])
    assert.equal(sourceRead(command, output).body, true, `${label}: source body`);
  assert.equal(skillBody(`cat "${linked}"`), true, 'plain cat: skill body');
  assert.equal(skillBody(`sed -n '1,$p' "${linked}"`), true, 'sed -n range: skill body');

  for (const [label, command] of [
    [
      'node reading another file',
      `node -e "process.stdout.write(require('fs').readFileSync('/elsewhere'))" "${candidate}"`,
    ],
    ['sed reading another file', `sed -e "r ${foreignGuidance}" -e d "${candidate}"`],
    ['sed writing a file', `sed -n '1,$w /tmp/out' "${candidate}"`],
    ['sed in place', `sed -i '' "${candidate}"`],
    ['bare sed writing a file', `sed 'w /tmp/out' "${candidate}"`],
    ['bare sed reading another file', `sed '1r ${foreignGuidance}' "${candidate}"`],
    ['cat with a non-display flag', `cat -x "${candidate}"`],
    ['head', `head -n 100 "${candidate}"`],
    ['cat run from a relative path', `./cat "${candidate}"`],
    ['cat run from an absolute path', `/tmp/cat "${candidate}"`],
    ['cat after an assignment', `PATH=/tmp cat "${candidate}"`],
    ['cat under a wrapper', `env cat "${candidate}"`],
    ['cat reading stdin too', `cat - "${candidate}"`],
    ['cat with an unresolved operand', `cat "${candidate}" missing.md`],
  ]) {
    const read = sourceRead(command);
    assert.equal(read.body, false, `${label}: source body`);
    assert.ok(
      read.evidence.some((entry) => entry.result === 'unresolved'),
      `${label}: recorded as unresolved`,
    );
  }
  assert.equal(
    skillBody(`node -e "process.stdout.write(require('fs').readFileSync('/elsewhere'))" "${linked}"`),
    false,
    'node with an unused candidate argument: skill body',
  );

  assert.equal(CLASSIFIER.version, 18, 'the shell-verb restriction changes the classifier');
  assert.match(CLASSIFIER.candidateReadRule, /\bcat\b/, 'the rule names cat');
  assert.match(CLASSIFIER.candidateReadRule, /\bsed\b/, 'the rule names sed');
});

test('Copilot candidate-path shell attribution withholds credit from operands subject to shell expansion while quoted and escaped literals keep it', () => {
  const f = fixture('shell-expansion');
  const candidate = path.join(f.sourceRoot, GUIDANCE);
  const skillFile = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  // Workspace links whose literal names contain expansion syntax all point at the candidate, so an
  // operand that the shell would expand to some other file still resolves to the candidate when
  // read literally. Only the expansion rule can withhold credit from these reads. Operands are
  // workspace-relative so that no space in the scratch path splits them.
  const names = ['sample[1].md', 'star*.md', 'q?.md', '{a,b}.md', '$DOC.md', '${DOC}.md', 'tail.md'];
  // Windows forbids * and ? in a literal filename. Keep the unquoted rejection cases below.
  for (const name of names) {
    if (process.platform === 'win32' && /[?*]/.test(name)) continue;
    fs.symlinkSync(candidate, path.join(f.workspace, name));
  }
  fs.mkdirSync(path.join(f.workspace, '~'));
  fs.symlinkSync(candidate, path.join(f.workspace, '~', 'tilde.md'));
  fs.symlinkSync(skillFile, path.join(f.workspace, 'skill[1].md'));
  const sourceRead = (command) =>
    classifySourceReads(copilotEvents('bash', { command }, GUIDANCE_TEXT), [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE];
  const skillBody = (command) =>
    classifySkillReads(copilotEvents('bash', { command }, f.body), SKILLS, {
      signatures: f.signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })['clarify-artifact'].body;

  for (const [label, command] of [
    ['an unquoted bracket glob', `cat sample[1].md`],
    ['an unquoted star glob', `cat star*.md`],
    ['an unquoted question-mark glob', `cat q?.md`],
    ['unquoted brace syntax', `cat {a,b}.md`],
    ['an unquoted parameter expansion', `cat $DOC.md`],
    ['a braced parameter expansion', `cat \${DOC}.md`],
    ['a parameter expansion inside double quotes', `cat "$DOC.md"`],
    ['a leading unquoted tilde', `cat ~/tilde.md`],
    ['a trailing lone backslash', `cat tail.md\\`],
    ['an expansion inside a shell -c wrapper', `bash -c 'cat sample[1].md'`],
  ]) {
    const read = sourceRead(command);
    assert.equal(read.body, false, `${label}: source body`);
    assert.ok(
      read.evidence.some((entry) => entry.result === 'unresolved'),
      `${label}: recorded as unresolved`,
    );
  }
  assert.equal(skillBody(`cat skill[1].md`), false, 'an unquoted bracket glob: skill body');

  for (const [label, command] of [
    ['a double-quoted bracket', `cat "sample[1].md"`],
    ['a backslash-escaped bracket', `cat sample\\[1\\].md`],
    ['a double-quoted star', `cat "star*.md"`],
    ['a single-quoted question mark', `cat 'q?.md'`],
    ['a single-quoted brace', `cat '{a,b}.md'`],
    ['a single-quoted dollar', `cat '$DOC.md'`],
    ['an escaped dollar inside double quotes', `cat "\\$DOC.md"`],
    ['a backslash-escaped dollar', `cat \\$DOC.md`],
  ]) {
    if (process.platform === 'win32' && /[?*]/.test(command)) continue;
    assert.equal(sourceRead(command).body, true, `${label}: literal source body`);
  }
  assert.equal(skillBody(`cat "skill[1].md"`), true, 'a double-quoted bracket: skill body');

  assert.equal(CLASSIFIER.version, 18, 'the shell-expansion rule changes the classifier');
});

test('Copilot maps only recognized tools to shared roles; unknown Bash, command, Read and Skill names stay namespaced and earn no skill or source credit', () => {
  const f = fixture('unknown-tools');
  const linked = path.join(f.workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const foreignSkill = path.join(f.foreign, '.agents', 'skills', 'clarify-artifact', 'SKILL.md');
  const candidateSource = path.join(f.sourceRoot, GUIDANCE);
  const foreignSource = path.join(f.foreign, GUIDANCE);
  const skill = (events) =>
    classifySkillReads(events, SKILLS, { signatures: f.signatures, workspace: f.workspace, sourceRoot: f.sourceRoot })[
      'clarify-artifact'
    ];
  const source = (events) =>
    classifySourceReads(events, [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE];

  // Native bash is the control: a candidate read earns credit, a foreign copy does not.
  assert.equal(skill(copilotEvents('bash', { command: `cat '${linked}'` }, f.body)).body, true, 'native bash skill');
  assert.equal(
    source(copilotEvents('bash', { command: `cat '${candidateSource}'` }, GUIDANCE_TEXT)).body,
    true,
    'native bash source',
  );

  const unknown = [
    ['Bash', (target) => ({ command: `cat '${target}'` })],
    ['command', (target) => ({ command: `cat '${target}'` })],
    ['Read', (target) => ({ path: target })],
    ['Read', (target) => ({ file_path: target })],
  ];
  for (const [name, args] of unknown) {
    for (const [label, target] of [
      ['foreign', foreignSkill],
      ['candidate', linked],
    ]) {
      const events = copilotEvents(name, args(target), f.body);
      const tool = events.find((event) => event.kind === 'tool' || event.kind === 'command');
      assert.equal(tool?.kind, 'tool', `${name} stays a tool event`);
      assert.equal(tool.tool, `copilot:${name}`, `${name} is namespaced`);
      if (!Object.hasOwn(args(target), 'file_path'))
        assert.equal(tool.input.file_path, undefined, `${name} gets no synthesized file_path`);
      assert.equal(skill(events).body, false, `${name} ${label} skill read earns no body credit`);
    }
    for (const [label, target] of [
      ['foreign', foreignSource],
      ['candidate', candidateSource],
    ])
      assert.equal(
        source(copilotEvents(name, args(target), GUIDANCE_TEXT)).body,
        false,
        `${name} ${label} source read earns no body credit`,
      );
  }

  // An unknown Skill name is not the recognized skill tool and sets no invocation.
  const skillEvents = copilotEvents('Skill', { skill: 'clarify-artifact' }, 'loaded');
  assert.equal(skillEvents.find((event) => event.kind === 'tool').tool, 'copilot:Skill');
  assert.equal(skill(skillEvents).invoked, false, 'unknown Skill sets no invocation');
  assert.equal(
    skill(copilotEvents('skill', { skill: 'clarify-artifact' }, 'loaded')).invoked,
    true,
    'native skill sets invocation',
  );
});

test('Copilot candidate-path shell attribution rejects a backslash-newline unquoted or in double quotes, which the shell removes, while a single-quoted newline stays literal', (t) => {
  if (process.platform === 'win32') return t.skip('Windows forbids newlines in filenames');
  const f = fixture('line-continuation');
  // `x<newline>y` and `x\<newline>y` resolve to the candidate; `xy` is a distinct copy with identical content,
  // which is what the shell opens once it removes the backslash-newline.
  const skillsDir = path.join(f.workspace, '.agents', 'skills');
  fs.symlinkSync(skillsDir, path.join(f.workspace, 'x\ny'));
  fs.symlinkSync(skillsDir, path.join(f.workspace, 'x\\\ny'));
  fs.mkdirSync(path.join(f.workspace, 'xy', 'clarify-artifact'), { recursive: true });
  fs.writeFileSync(path.join(f.workspace, 'xy', 'clarify-artifact', 'SKILL.md'), f.body);
  fs.symlinkSync(f.sourceRoot, path.join(f.workspace, 's\nt'));
  fs.symlinkSync(f.sourceRoot, path.join(f.workspace, 's\\\nt'));
  fs.mkdirSync(path.join(f.workspace, 'st', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(f.workspace, 'st', GUIDANCE), GUIDANCE_TEXT);
  const skill = (command) =>
    classifySkillReads(copilotEvents('bash', { command }, f.body), SKILLS, {
      signatures: f.signatures,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })['clarify-artifact'].body;
  const source = (command) =>
    classifySourceReads(copilotEvents('bash', { command }, GUIDANCE_TEXT), [GUIDANCE], {
      signatures: f.sourceSigs,
      workspace: f.workspace,
      sourceRoot: f.sourceRoot,
    })[GUIDANCE].body;
  const ws = f.workspace;

  // Single-quoted control: the newline is literal, so the shell opens the candidate.
  assert.equal(skill(`cat '${ws}/x\ny/clarify-artifact/SKILL.md'`), true, 'single-quoted newline skill read');
  assert.equal(source(`cat '${ws}/s\nt/${GUIDANCE}'`), true, 'single-quoted newline source read');
  assert.equal(
    skill(`cat '${ws}/x\\\ny/clarify-artifact/SKILL.md'`),
    true,
    'single-quoted backslash-newline stays literal',
  );

  // Unquoted (between quoted segments, as the fixture path holds spaces) and double-quoted backslash-newline:
  // the shell reads xy/ or st/, never the candidate.
  for (const [label, command] of [
    ['unquoted skill', `cat '${ws}/x'\\\n'y/clarify-artifact/SKILL.md'`],
    ['double-quoted skill', `cat "${ws}/x\\\ny/clarify-artifact/SKILL.md"`],
    ['unquoted sed skill', `sed -n p '${ws}/x'\\\n'y/clarify-artifact/SKILL.md'`],
  ])
    assert.equal(skill(command), false, `${label} read through a line continuation earns no body credit`);
  for (const [label, command] of [
    ['unquoted source', `cat '${ws}/s'\\\n't/${GUIDANCE}'`],
    ['double-quoted source', `cat "${ws}/s\\\nt/${GUIDANCE}"`],
  ])
    assert.equal(source(command), false, `${label} read through a line continuation earns no body credit`);
  assert.equal(CLASSIFIER.version, 18, 'the line-continuation rule changes the classifier');
});
