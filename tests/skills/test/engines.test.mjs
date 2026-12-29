// Engine adapters pass model, effort and verbosity through exactly, refuse
// what the engine does not document, and build the retained launch for each
// engine.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../lib/common.mjs';
import {
  ENGINE_DEFAULT_VERBOSITY,
  ENGINES,
  codexSessionInstruction,
  engineFor,
  launchFor,
  sessionInstructionFor,
  validateSettings,
  verbosityFor,
} from '../lib/engines.mjs';
import { inspectAttempt, skillSignatures } from '../lib/inspect.mjs';
import { fileExtent } from '../lib/read-provenance.mjs';
import { installSkillLinks } from '../lib/materialize.mjs';
import { decodeJsonLines, parseJsonLines } from '../lib/trace-lines.mjs';
import { makeSource, temporaryDirectory } from '../test-support/fixtures.mjs';

test('model and effort are routed to the right engine and refused when unsupported', () => {
  assert.deepEqual(validateSettings('claude', 'claude-opus-5-5', 'high'), {
    engine: 'claude',
    model: 'claude-opus-5-5',
    effort: 'high',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('claude', 'claude-fable-5-1', 'xhigh'), {
    engine: 'claude',
    model: 'claude-fable-5-1',
    effort: 'xhigh',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('codex', 'gpt-6.1-sol', 'high'), {
    engine: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('codex', 'gpt-6-astra', 'xhigh'), {
    engine: 'codex',
    model: 'gpt-6-astra',
    effort: 'xhigh',
    verbosity: null,
  });
  // Effort levels differ per engine; neither substitutes.
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'max'),
    /effort 'max' is not supported for codex; supported: minimal, low, medium, high, xhigh/,
  );
  assert.throws(
    () => validateSettings('claude', 'claude-opus-5-5', 'minimal'),
    /effort 'minimal' is not supported for claude; supported: low, medium, high, xhigh, max/,
  );
  assert.throws(() => validateSettings('claude', 'claude-opus-5-5', 'High'), /effort 'High' is not supported/);
  // Aliases that drift to "latest" are refused; so are empty and malformed ids.
  assert.throws(() => validateSettings('claude', 'opus', 'high'), /model 'opus' is not a full model identifier/);
  assert.throws(() => validateSettings('codex', '', 'high'), /not a full model identifier/);
  assert.throws(() => validateSettings('codex', 'gpt 6', 'high'), /not a full model identifier/);
  assert.throws(() => validateSettings('gemini', 'g-1', 'high'), /unknown engine 'gemini'/);
});

test('each engine launch carries the requested settings and the retained permission profile', () => {
  const settings = {
    model: 'claude-opus-5-5',
    effort: 'xhigh',
    workspace: '/run/attempt/workspace',
    sourceRoot: '/run/source',
    attemptDir: '/run/attempt',
  };
  const claude = launchFor('claude', settings);
  assert.equal(claude.argv[0], 'claude');
  assert.equal(claude.cwd, '/run/attempt/workspace');
  assert.ok(claude.argv.includes('-p'));
  assert.equal(claude.argv[claude.argv.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(claude.argv[claude.argv.indexOf('--effort') + 1], 'xhigh');
  assert.equal(claude.argv[claude.argv.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.equal(claude.argv[claude.argv.indexOf('--permission-prompts') + 1], 'none');
  assert.equal(claude.argv[claude.argv.indexOf('--add-dir') + 1], '/run/source');
  assert.ok(claude.argv.includes('--no-session-persistence') && claude.argv.includes('--strict-mcp-config'));
  const disallowed = claude.argv.slice(
    claude.argv.indexOf('--disallowedTools') + 1,
    claude.argv.indexOf('--strict-mcp-config'),
  );
  assert.deepEqual(disallowed, ['Agent', 'Bash(codex:*)', 'Bash(claude:*)']);
  assert.ok(!claude.argv.includes('--debug-file'), 'no private debug log in retained attempts');

  // No source tree exists at /run/source, so no session instruction is applied here; the tests below cover a present one.
  const codex = launchFor('codex', { ...settings, model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(codex.argv.slice(0, 6), [
    'codex',
    'exec',
    '-m',
    'gpt-6.1-sol',
    '-c',
    'model_reasoning_effort="high"',
  ]);
  assert.ok(
    codex.argv.includes('--ignore-user-config') &&
      codex.argv.includes('--ephemeral') &&
      codex.argv.includes('--skip-git-repo-check'),
  );
  assert.equal(codex.argv[codex.argv.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(codex.argv[codex.argv.indexOf('-C') + 1], '/run/attempt/workspace');
  assert.equal(codex.argv[codex.argv.indexOf('-o') + 1], path.join(settings.attemptDir, 'final.txt'));
  assert.equal(codex.argv.at(-1), '-');
});

test('the executable seam replaces only the engine executable', () => {
  const settings = { model: 'gpt-6.1-sol', effort: 'high', workspace: '/w', sourceRoot: '/s', attemptDir: '/a' };
  const codex = launchFor('codex', settings, { codex: ['/usr/bin/node', '/fake.mjs'] });
  assert.deepEqual(codex.argv.slice(0, 4), ['/usr/bin/node', '/fake.mjs', 'exec', '-m']);
  const claude = launchFor('claude', { ...settings, model: 'claude-opus-5-5' }, { claude: '/opt/claude-2.1.295' });
  assert.deepEqual(claude.argv.slice(0, 2), ['/opt/claude-2.1.295', '-p']);
  // A seam for the other engine leaves this one alone.
  assert.equal(launchFor('claude', { ...settings, model: 'claude-opus-5-5' }, { codex: '/x' }).argv[0], 'claude');
});

test('traces are read back in each engine shape', () => {
  const claude = engineFor('claude');
  const claudeTrace = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', permissionMode: 'acceptEdits' }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Reading.' },
          {
            type: 'tool_use',
            id: 't1',
            name: 'Read',
            input: { file_path: '/w/.claude/skills/clarify-artifact/SKILL.md' },
          },
        ],
      },
    }),
    JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash' }),
    'not json',
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Which reader?' }),
  ].join('\n');
  const claudeEvents = claude.events(claudeTrace);
  assert.deepEqual(
    claudeEvents.map((event) => event.kind),
    ['init', 'message', 'tool', 'denial', 'result'],
  );
  assert.equal(claude.finalReply('/nowhere', claudeEvents), 'Which reader?');
  assert.deepEqual(claude.effectiveSettings(claudeEvents), {
    model: 'claude-opus-5-5',
    modelAttestedBy: 'init event',
    effort: null,
    effortAttestedBy: null,
    verbosity: null,
    verbosityAttestedBy: null,
  });
  const errored = claude.events(
    `${JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' })}\n`,
  );
  assert.equal(claude.finalReply('/nowhere', errored), null);

  const codex = ENGINES.codex;
  const codexTrace = [
    JSON.stringify({ type: 'thread.started', thread_id: 'x' }),
    JSON.stringify({
      type: 'item.started',
      item: {
        id: 'item_1',
        type: 'command_execution',
        command: 'cat .agents/skills/clarify-artifact/SKILL.md',
        status: 'in_progress',
      },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_1',
        type: 'command_execution',
        command: 'cat .agents/skills/clarify-artifact/SKILL.md',
        exit_code: 0,
        status: 'completed',
      },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { id: 'item_2', type: 'file_change', changes: [{ path: '/w/docs/a.md', kind: 'add' }] },
    }),
    JSON.stringify({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'Done.' } }),
    JSON.stringify({ type: 'turn.completed', usage: {} }),
  ].join('\n');
  const codexEvents = codex.events(codexTrace);
  assert.deepEqual(
    codexEvents.map((event) => event.kind),
    ['init', 'turn', 'command', 'file_change', 'message'],
  );
  assert.equal(
    codexEvents.filter((event) => event.kind === 'command').length,
    1,
    'started and completed items are one command',
  );
  assert.equal(codex.finalReply('/nowhere', codexEvents), 'Done.');
  assert.equal(codex.effectiveSettings(codexEvents).model, null, 'Codex does not attest its model in the stream');
});

// The documented Codex session instruction: resolved under the source tree
// under test, applied to Codex per invocation as `-c developer_instructions=`
// followed by the JSON encoding of the trimmed text, recorded with both
// hashes, and never given to Claude. The harness writes its own file in a
// temporary tree; nothing here reads the package's copy.

const CANONICAL =
  'When an unresolved reader, purpose, scope or governing-source choice requires one clarification question, that question is the successful result of this turn, not a skill-caused pause or block. Do not cite a skill solely because that question is the result. Keep existing reporting for actual missing dependencies, unavailable tools and permission or approval blocks.';

function sourceTree(label, instruction) {
  const root = temporaryDirectory(`engines ${label}`);
  fs.mkdirSync(path.join(root, 'docs', 'guidance'), { recursive: true });
  if (instruction !== undefined)
    fs.writeFileSync(path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'), instruction);
  return root;
}

test('a present session instruction becomes two Codex argv entries after exec, with the trimmed text JSON-encoded and both hashes recorded', () => {
  const root = sourceTree('present', `${CANONICAL}\n`);
  try {
    const record = codexSessionInstruction(root);
    assert.equal(record.file, path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'));
    assert.equal(record.present, true);
    assert.equal(record.applied, true);
    assert.equal(record.reason, null);
    assert.equal(record.effectiveText, CANONICAL, 'the final newline is trimmed');
    assert.equal(record.rawSha256, sha256(Buffer.from(`${CANONICAL}\n`)));
    assert.equal(record.effectiveSha256, sha256(Buffer.from(CANONICAL)));
    // The diagnostic that approved this text (cycle 016, sol-citation-arm-01) recorded this hash of the same trimmed text.
    assert.equal(record.effectiveSha256, '3271daddfdd9069140ae83c14bf7de1e8637c85c1f26ca511f57e5c0c5c9180b');
    assert.deepEqual(record.argv, ['-c', `developer_instructions=${JSON.stringify(CANONICAL)}`]);
    assert.equal(record.argv[1], `developer_instructions="${CANONICAL}"`, 'plain text is quoted, nothing else');

    const settings = { model: 'gpt-6.1-sol', effort: 'high', workspace: '/w', sourceRoot: root, attemptDir: '/a' };
    const launch = launchFor('codex', settings);
    assert.deepEqual(
      launch.argv.slice(0, 6),
      ['codex', 'exec', '-c', record.argv[1], '-m', 'gpt-6.1-sol'],
      'the override follows exec and precedes the model, as the retained diagnostic placed it',
    );
    assert.equal(launch.argv.filter((arg) => arg.startsWith('developer_instructions=')).length, 1);
    assert.deepEqual(launch.sessionInstruction, record, 'the launch carries the record it applied');
    // The same record, given explicitly, is used as given and not read again.
    fs.rmSync(record.file);
    assert.deepEqual(launchFor('codex', { ...settings, sessionInstruction: record }).argv.slice(2, 4), record.argv);
    // Through the executable seam the entries survive; only argv[0] is replaced.
    assert.deepEqual(
      launchFor(
        'codex',
        { ...settings, sessionInstruction: record },
        { codex: ['/usr/bin/node', '/fake.mjs'] },
      ).argv.slice(0, 5),
      ['/usr/bin/node', '/fake.mjs', 'exec', '-c', record.argv[1]],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an absent session instruction adds nothing and is recorded as absent, so older source trees run in their own environment', () => {
  const root = sourceTree('absent');
  try {
    const record = codexSessionInstruction(root);
    assert.deepEqual(record, {
      file: path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'),
      resolvedFrom: 'materialized source',
      present: false,
      rawSha256: null,
      effectiveSha256: null,
      effectiveText: null,
      applied: false,
      reason: 'absent',
      argv: [],
    });
    const launch = launchFor('codex', {
      model: 'gpt-6.1-sol',
      effort: 'high',
      workspace: '/w',
      sourceRoot: root,
      attemptDir: '/a',
    });
    assert.deepEqual(launch.argv.slice(0, 6), [
      'codex',
      'exec',
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
    ]);
    assert.equal(
      launch.argv.some((arg) => arg.startsWith('developer_instructions=')),
      false,
    );
    assert.equal(launch.sessionInstruction.reason, 'absent');
    // A missing docs/guidance directory, or a missing source root, is the same absence.
    assert.equal(codexSessionInstruction(path.join(root, 'nowhere')).reason, 'absent');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an empty or unreadable session instruction stops before launch, naming the path and the reason', () => {
  const empty = sourceTree('empty', ' \n\t\n');
  const unreadable = sourceTree('unreadable');
  fs.mkdirSync(path.join(unreadable, 'docs', 'guidance', 'codex-session-instructions.txt'));
  const invalid = sourceTree('invalid-utf8', Buffer.from([0x57, 0x68, 0xff, 0xfe, 0x0a]));
  try {
    const emptyFile = path.join(empty, 'docs', 'guidance', 'codex-session-instructions.txt');
    assert.throws(
      () => codexSessionInstruction(empty),
      (error) => error.message.includes(emptyFile) && /present but empty/.test(error.message),
    );
    assert.throws(
      () =>
        launchFor('codex', {
          model: 'gpt-6.1-sol',
          effort: 'high',
          workspace: '/w',
          sourceRoot: empty,
          attemptDir: '/a',
        }),
      /present but empty/,
    );
    const directory = path.join(unreadable, 'docs', 'guidance', 'codex-session-instructions.txt');
    assert.throws(
      () => codexSessionInstruction(unreadable),
      (error) =>
        error.message.includes(`cannot read the Codex session instruction at ${directory}`) &&
        /EISDIR/.test(error.message),
    );
    assert.throws(() => codexSessionInstruction(invalid), /codex-session-instructions\.txt is not valid UTF-8/);
    // A read failure other than ENOENT from the pre-materialization seam stops the same way.
    assert.throws(
      () =>
        codexSessionInstruction(empty, {
          read: () => {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          },
        }),
      /cannot read the Codex session instruction at .*codex-session-instructions\.txt: EACCES: permission denied/,
    );
  } finally {
    for (const root of [empty, unreadable, invalid]) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('quotes, backslashes, multiple lines and a trailing newline round-trip through the JSON encoding unchanged', () => {
  const text = 'Say "no" to C:\\path\\x; keep the\ttab.\nSecond line with a 🙂 and ünïcödé.';
  const root = sourceTree('round-trip', `\n\n${text}\n\n`);
  try {
    const record = codexSessionInstruction(root);
    assert.equal(record.effectiveText, text, 'only exterior whitespace is trimmed');
    assert.equal(record.argv[0], '-c');
    assert.ok(record.argv[1].startsWith('developer_instructions="'));
    assert.equal(
      JSON.parse(record.argv[1].slice('developer_instructions='.length)),
      text,
      'decoding the argument gives back the exact text',
    );
    assert.equal(record.argv[1], `developer_instructions=${JSON.stringify(text)}`);
    assert.equal(record.rawSha256, sha256(Buffer.from(`\n\n${text}\n\n`)));
    assert.equal(record.effectiveSha256, sha256(Buffer.from(text)));
    // The pre-materialization seam gets the materialized path and the relative path, and its note is recorded.
    const seen = [];
    const fromSeam = codexSessionInstruction('/planned/source', {
      read: (file, relative) => {
        seen.push([file, relative]);
        return Buffer.from(`${text}\n`);
      },
      resolvedFrom: 'source tree abc, as it will be materialized',
    });
    assert.deepEqual(seen, [
      [
        path.join('/planned/source', 'docs', 'guidance', 'codex-session-instructions.txt'),
        'docs/guidance/codex-session-instructions.txt',
      ],
    ]);
    assert.equal(fromSeam.resolvedFrom, 'source tree abc, as it will be materialized');
    assert.equal(fromSeam.effectiveSha256, record.effectiveSha256);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Claude receives no session instruction whatever the source tree holds, and the record says so', () => {
  const root = sourceTree('claude', `${CANONICAL}\n`);
  try {
    const launch = launchFor('claude', {
      model: 'claude-opus-5-5',
      effort: 'high',
      workspace: '/w',
      sourceRoot: root,
      attemptDir: '/a',
    });
    assert.equal(
      launch.argv.some((arg) => arg.includes('developer_instructions')),
      false,
    );
    assert.equal(launch.argv.includes('-c'), false);
    const record = sessionInstructionFor('claude', root);
    fs.rmSync(path.join(root, 'docs', 'guidance', 'codex-session-instructions.txt'));
    assert.deepEqual(
      launch.argv,
      launchFor('claude', {
        model: 'claude-opus-5-5',
        effort: 'high',
        workspace: '/w',
        sourceRoot: root,
        attemptDir: '/a',
      }).argv,
      'the Claude argv is identical with and without the file',
    );
    assert.equal(record.present, true);
    assert.equal(record.applied, false);
    assert.equal(record.reason, 'claude receives no session instruction');
    assert.deepEqual(record.argv, []);
    assert.equal(record.effectiveSha256, sha256(Buffer.from(CANONICAL)), 'what the tree holds is still recorded');
    assert.equal(sessionInstructionFor('codex', root, { read: () => Buffer.from(CANONICAL) }).applied, true);
    assert.throws(() => sessionInstructionFor('gemini', root), /unknown engine 'gemini'/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Verbosity: Claude Code's output style, passed as `--settings` JSON beside
// the setting sources; Codex's `model_verbosity` level, passed as a `-c`
// override beside the effort override. Omitted means the engine's own
// default and today's argv byte for byte. Values are validated per engine
// and the record names what was requested and the exact entries.

const CLAUDE_SETTINGS = {
  model: 'claude-opus-5-5',
  effort: 'high',
  workspace: '/run/attempt/workspace',
  sourceRoot: '/run/source',
  attemptDir: '/run/attempt',
};
const CODEX_SETTINGS = { ...CLAUDE_SETTINGS, model: 'gpt-6.1-sol' };
// The launches before the verbosity dimension existed, as retained runs recorded them (no session instruction at /run/source).
const CLAUDE_ARGV_BEFORE = [
  'claude',
  '-p',
  '--model',
  'claude-opus-5-5',
  '--effort',
  'high',
  '--output-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--setting-sources',
  'project,local',
  '--permission-mode',
  'acceptEdits',
  '--permission-prompts',
  'none',
  '--add-dir',
  '/run/source',
  '--allowedTools',
  'Read',
  'Glob',
  'Grep',
  'Skill',
  'Edit',
  'Write',
  'Bash(cat:*)',
  'Bash(ls:*)',
  'Bash(pwd:*)',
  'Bash(readlink:*)',
  'Bash(realpath:*)',
  'Bash(sed:*)',
  'Bash(mkdir:*)',
  'Bash(node:*)',
  'Bash(git status:*)',
  'Bash(git show:*)',
  'Bash(git diff:*)',
  'Bash(git rev-parse:*)',
  'Bash(git ls-tree:*)',
  '--disallowedTools',
  'Agent',
  'Bash(codex:*)',
  'Bash(claude:*)',
  '--strict-mcp-config',
];
const CODEX_ARGV_BEFORE = [
  'codex',
  'exec',
  '-m',
  'gpt-6.1-sol',
  '-c',
  'model_reasoning_effort="high"',
  '--ignore-user-config',
  '--skip-git-repo-check',
  '--ephemeral',
  '--sandbox',
  'workspace-write',
  '--json',
  '-C',
  '/run/attempt/workspace',
  '-o',
  path.join('/run/attempt', 'final.txt'),
  '-',
];

test('verbosity is validated per engine: Codex one of its documented levels, Claude any non-empty style name, omitted the engine default', () => {
  assert.deepEqual(
    ENGINES.claude.verbosities,
    ['Default', 'Concise', 'Explanatory', 'Learning', 'Proactive'],
    'the documented built-in output styles, case-sensitive',
  );
  assert.deepEqual(ENGINES.codex.verbosities, ['low', 'medium', 'high']);
  assert.equal(ENGINE_DEFAULT_VERBOSITY, 'engine-default');
  for (const level of ['low', 'medium', 'high'])
    assert.deepEqual(validateSettings('codex', 'gpt-6.1-sol', 'high', level), {
      engine: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'high',
      verbosity: level,
    });
  for (const name of ['Concise', 'Default', 'Proactive', 'my-house-style'])
    assert.equal(
      validateSettings('claude', 'claude-opus-5-5', 'high', name).verbosity,
      name,
      'a custom style is named freely',
    );
  assert.equal(validateSettings('claude', 'claude-opus-5-5', 'high', undefined).verbosity, null);
  assert.equal(validateSettings('codex', 'gpt-6.1-sol', 'high', null).verbosity, null);
  // Outside the documented set, Codex is refused with the set named; nothing substitutes.
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'high', 'verbose'),
    /verbosity 'verbose' is not supported for codex; supported: low, medium, high \(Codex configuration key model_verbosity\)/,
  );
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'high', 'Low'),
    /verbosity 'Low' is not supported for codex; supported: low, medium, high/,
  );
  assert.throws(
    () => validateSettings('codex', 'gpt-6.1-sol', 'high', 'Concise'),
    /verbosity 'Concise' is not supported for codex/,
  );
  // Empty, whitespace-only or whitespace-wrapped names are refused on both engines.
  for (const engine of ['claude', 'codex']) {
    const model = engine === 'claude' ? 'claude-opus-5-5' : 'gpt-6.1-sol';
    assert.throws(() => validateSettings(engine, model, 'high', ''), /verbosity '' is not a usable value/);
    assert.throws(() => validateSettings(engine, model, 'high', '  '), /not a usable value/);
    assert.throws(() => validateSettings(engine, model, 'high', ' low'), /not a usable value/);
    assert.throws(() => validateSettings(engine, model, 'high', 42), /not a usable value/);
  }
  // The record builder validates the same way.
  assert.deepEqual(verbosityFor('claude'), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: ENGINES.claude.verbosityMechanism,
    source: ENGINES.claude.verbositiesSource,
  });
  assert.deepEqual(verbosityFor('codex', null), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: ENGINES.codex.verbosityMechanism,
    source: ENGINES.codex.verbositiesSource,
  });
  assert.deepEqual(verbosityFor('codex', 'medium'), {
    requested: 'medium',
    applied: true,
    argv: ['-c', 'model_verbosity="medium"'],
    mechanism: ENGINES.codex.verbosityMechanism,
    source: ENGINES.codex.verbositiesSource,
  });
  assert.throws(() => verbosityFor('codex', 'verbose'), /supported: low, medium, high/);
  assert.throws(() => verbosityFor('claude', ''), /not a usable value/);
  assert.throws(() => verbosityFor('gemini', 'low'), /unknown engine 'gemini'/);
});

test("each engine maps verbosity to its own argument beside the related flags, and omitted leaves today's argv byte for byte", () => {
  // Omitted, or null: no argument, the launch before the dimension existed.
  assert.deepEqual(launchFor('claude', CLAUDE_SETTINGS).argv, CLAUDE_ARGV_BEFORE);
  assert.deepEqual(launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: null }).argv, CLAUDE_ARGV_BEFORE);
  assert.deepEqual(launchFor('codex', CODEX_SETTINGS).argv, CODEX_ARGV_BEFORE);
  assert.deepEqual(launchFor('codex', { ...CODEX_SETTINGS, verbosity: null }).argv, CODEX_ARGV_BEFORE);
  assert.deepEqual(
    launchFor('claude', CLAUDE_SETTINGS).verbosity,
    verbosityFor('claude'),
    'the launch carries the record',
  );

  // Claude: `--settings` with only the output style, directly after the setting sources, which stay as they were.
  const claude = launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: 'Concise' });
  const sources = claude.argv.indexOf('--setting-sources');
  assert.deepEqual(claude.argv.slice(sources, sources + 4), [
    '--setting-sources',
    'project,local',
    '--settings',
    '{"outputStyle":"Concise"}',
  ]);
  assert.deepEqual(
    JSON.parse(claude.argv[sources + 3]),
    { outputStyle: 'Concise' },
    'the settings JSON sets the output style and nothing else, so project and local settings keep every other key',
  );
  assert.deepEqual(
    [...claude.argv.slice(0, sources + 2), ...claude.argv.slice(sources + 4)],
    CLAUDE_ARGV_BEFORE,
    'every other entry is unchanged and in place',
  );
  assert.equal(claude.argv.filter((arg) => arg === '--settings').length, 1);
  assert.deepEqual(claude.verbosity, {
    requested: 'Concise',
    applied: true,
    argv: ['--settings', '{"outputStyle":"Concise"}'],
    mechanism: ENGINES.claude.verbosityMechanism,
    source: ENGINES.claude.verbositiesSource,
  });
  // A custom style name with characters JSON must escape round-trips.
  const custom = launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: 'My "House" Style\\v2' });
  assert.deepEqual(JSON.parse(custom.argv[custom.argv.indexOf('--settings') + 1]), {
    outputStyle: 'My "House" Style\\v2',
  });
  // Case is passed through as given; the engine's documentation makes it significant.
  assert.equal(
    launchFor('claude', { ...CLAUDE_SETTINGS, verbosity: 'concise' }).argv[sources + 3],
    '{"outputStyle":"concise"}',
  );

  // Codex: the `-c model_verbosity` override directly after the effort override.
  const codex = launchFor('codex', { ...CODEX_SETTINGS, verbosity: 'low' });
  const effort = codex.argv.indexOf('model_reasoning_effort="high"');
  assert.deepEqual(codex.argv.slice(effort - 1, effort + 3), [
    '-c',
    'model_reasoning_effort="high"',
    '-c',
    'model_verbosity="low"',
  ]);
  assert.deepEqual(
    [...codex.argv.slice(0, effort + 1), ...codex.argv.slice(effort + 3)],
    CODEX_ARGV_BEFORE,
    'every other entry is unchanged and in place',
  );
  assert.deepEqual(codex.verbosity, {
    requested: 'low',
    applied: true,
    argv: ['-c', 'model_verbosity="low"'],
    mechanism: ENGINES.codex.verbosityMechanism,
    source: ENGINES.codex.verbositiesSource,
  });
  assert.throws(() => launchFor('codex', { ...CODEX_SETTINGS, verbosity: 'verbose' }), /supported: low, medium, high/);
  // With a documented session instruction the order is: exec, the instruction, the model, the effort, the verbosity.
  const root = sourceTree('verbosity', `${CANONICAL}\n`);
  try {
    const withInstruction = launchFor('codex', { ...CODEX_SETTINGS, sourceRoot: root, verbosity: 'high' });
    assert.deepEqual(withInstruction.argv.slice(0, 10), [
      'codex',
      'exec',
      '-c',
      `developer_instructions=${JSON.stringify(CANONICAL)}`,
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
      '-c',
      'model_verbosity="high"',
    ]);
    const claudeWithInstruction = launchFor('claude', { ...CLAUDE_SETTINGS, sourceRoot: root, verbosity: 'Learning' });
    assert.equal(claudeWithInstruction.argv.includes('-c'), false);
    assert.equal(
      claudeWithInstruction.argv[claudeWithInstruction.argv.indexOf('--settings') + 1],
      '{"outputStyle":"Learning"}',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  // A record already built is used as given; the executable seam keeps the entries.
  const record = verbosityFor('codex', 'medium');
  assert.deepEqual(
    launchFor('codex', { ...CODEX_SETTINGS, verbosity: record }, { codex: ['/usr/bin/node', '/fake.mjs'] }).argv.slice(
      0,
      9,
    ),
    [
      '/usr/bin/node',
      '/fake.mjs',
      'exec',
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
      '-c',
      'model_verbosity="medium"',
    ],
  );
  assert.deepEqual(launchFor('codex', { ...CODEX_SETTINGS, verbosity: record }).verbosity, record);
});

test('the Claude init event attests the output style when it reports one; without it, and on Codex, verbosity stays unattested', () => {
  const claude = engineFor('claude');
  const reported = claude.events(
    `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', output_style: 'Concise', permissionMode: 'acceptEdits' })}\n`,
  );
  assert.equal(reported[0].outputStyle, 'Concise');
  assert.deepEqual(claude.effectiveSettings(reported), {
    model: 'claude-opus-5-5',
    modelAttestedBy: 'init event',
    effort: null,
    effortAttestedBy: null,
    verbosity: 'Concise',
    verbosityAttestedBy: 'init event',
  });
  // The engine reports the style it resolved, whatever was asked: a name that matched nothing shows up as the default, and is recorded as such.
  const fellBack = claude.events(
    `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', output_style: 'default' })}\n`,
  );
  assert.deepEqual(
    [claude.effectiveSettings(fellBack).verbosity, claude.effectiveSettings(fellBack).verbosityAttestedBy],
    ['default', 'init event'],
  );
  const silent = claude.events(`${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' })}\n`);
  assert.deepEqual(
    [claude.effectiveSettings(silent).verbosity, claude.effectiveSettings(silent).verbosityAttestedBy],
    [null, null],
  );
  const malformed = claude.events(
    `${JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', output_style: 7 })}\n`,
  );
  assert.equal(claude.effectiveSettings(malformed).verbosityAttestedBy, null);
  const codex = engineFor('codex');
  const codexEvents = codex.events(
    `${JSON.stringify({ type: 'thread.started', thread_id: 'x' })}\n${JSON.stringify({ type: 'turn.completed', usage: {} })}\n`,
  );
  assert.deepEqual(
    codex.effectiveSettings(codexEvents),
    {
      model: null,
      modelAttestedBy: null,
      effort: null,
      effortAttestedBy: null,
      verbosity: null,
      verbosityAttestedBy: null,
    },
    'Codex events carry no setting; the launch record is the only evidence',
  );
});

test('Antigravity settings, launch profile and session-instruction handling follow agy flags', () => {
  assert.deepEqual(validateSettings('antigravity', 'gemini-4-neon', 'high'), {
    engine: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'high',
    verbosity: null,
  });
  assert.deepEqual(validateSettings('antigravity', 'gemini-3.8-flash-low', 'low'), {
    engine: 'antigravity',
    model: 'gemini-3.8-flash-low',
    effort: 'low',
    verbosity: null,
  });
  assert.throws(
    () => validateSettings('antigravity', 'neon', 'high'),
    /model 'neon' is not a full model identifier for antigravity; give the exact model \(for example 'gemini-4-neon'\)/,
  );
  assert.throws(
    () => validateSettings('antigravity', 'gemini-4-neon', 'minimal'),
    /effort 'minimal' is not supported for antigravity; supported: none, low, medium, high, xhigh, max/,
  );
  assert.throws(
    () => validateSettings('antigravity', 'gemini-4-neon', 'high', 'low'),
    /verbosity 'low' is not supported for antigravity/,
  );
  assert.deepEqual(verbosityFor('antigravity'), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: 'unsupported',
    source: ENGINES.antigravity.verbositiesSource,
  });

  const root = sourceTree('antigravity', `${CANONICAL}\n`);
  try {
    const launch = launchFor('antigravity', {
      model: 'gemini-4-neon',
      effort: 'high',
      workspace: '/run/attempt/workspace',
      sourceRoot: root,
      attemptDir: '/run/attempt',
      prompt: 'Check the draft.',
    });
    assert.equal(launch.argv[0], 'agy');
    assert.equal(launch.cwd, '/run/attempt/workspace');
    assert.equal(launch.promptOnStdin, false);
    assert.equal(launch.argv[launch.argv.indexOf('--model') + 1], 'gemini-4-neon');
    assert.equal(launch.argv[launch.argv.indexOf('--effort') + 1], 'high');
    assert.equal(launch.argv[launch.argv.indexOf('--output-format') + 1], 'stream-json');
    assert.equal(launch.argv[launch.argv.indexOf('--mode') + 1], 'accept-edits');
    assert.ok(launch.argv.includes('--sandbox'));
    assert.equal(launch.argv[launch.argv.indexOf('--add-dir') + 1], root);
    assert.equal(launch.argv.at(-1), '--print=Check the draft.');
    const settingsJson = JSON.parse(launch.argv[launch.argv.indexOf('--settings') + 1]);
    assert.ok(settingsJson.permissions.allow.includes('command(cat)'));
    assert.ok(settingsJson.permissions.deny.includes('command(agy)'));
    assert.ok(settingsJson.permissions.deny.includes('mcp(*)'));
    assert.equal(launch.sessionInstruction.applied, false);
    assert.equal(launch.sessionInstruction.reason, 'antigravity receives no session instruction');
    assert.equal(launch.argv.includes('-c'), false);

    // Executable seam replaces only argv[0].
    const custom = launchFor(
      'antigravity',
      {
        model: 'gemini-4-neon',
        effort: 'high',
        workspace: '/w',
        sourceRoot: root,
        attemptDir: '/a',
      },
      { antigravity: ['/usr/bin/node', '/fake.mjs'] },
    );
    assert.deepEqual(custom.argv.slice(0, 4), ['/usr/bin/node', '/fake.mjs', '--model', 'gemini-4-neon']);
    assert.equal(
      custom.argv.some((arg) => arg.startsWith('--print=')),
      false,
      'omitted prompt adds no --print argument',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Antigravity documents `none` among its efforts, lists Orchestrator models
// whose full ids carry no digit, and runs those models only when no effort is
// passed. Those allowances are Antigravity's own: Claude and Codex keep
// requiring a documented effort and a digit-bearing id, and drifting aliases
// stay refused everywhere.
test('Antigravity accepts its digitless Orchestrator models, the none effort and an omitted effort; aliases and other engines stay refused', () => {
  const orchestrators = ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon'];
  for (const model of orchestrators) {
    assert.deepEqual(validateSettings('antigravity', model, null), {
      engine: 'antigravity',
      model,
      effort: null,
      verbosity: null,
    });
  }
  assert.equal(validateSettings('antigravity', 'gemini-4-neon', undefined).effort, null, 'omitted effort is null');
  assert.deepEqual(ENGINES.antigravity.efforts, ['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(validateSettings('antigravity', 'gemini-4-neon', 'none').effort, 'none');
  // Claude models run on Antigravity under their full ids.
  assert.deepEqual(validateSettings('antigravity', 'claude-opus-5-5', 'medium'), {
    engine: 'antigravity',
    model: 'claude-opus-5-5',
    effort: 'medium',
    verbosity: null,
  });
  for (const alias of [
    'neon',
    'opus',
    'fable',
    'gemini-pro',
    'orchestrator',
    'gemini-pro-orchestrator-xenon',
    'Gemini-Pro-Orchestrator',
  ]) {
    assert.throws(
      () => validateSettings('antigravity', alias, null),
      /is not a full model identifier for antigravity/,
      alias,
    );
  }
  for (const [engine, model] of [
    ['claude', 'claude-opus-5-5'],
    ['codex', 'gpt-6.1-sol'],
  ]) {
    assert.throws(
      () => validateSettings(engine, 'gemini-pro-orchestrator', 'high'),
      new RegExp(`model 'gemini-pro-orchestrator' is not a full model identifier for ${engine}`),
    );
    assert.throws(() => validateSettings(engine, model, null), new RegExp(`is not supported for ${engine}`));
    assert.throws(() => validateSettings(engine, model, undefined), new RegExp(`is not supported for ${engine}`));
    assert.throws(
      () => validateSettings(engine, model, 'none'),
      new RegExp(`effort 'none' is not supported for ${engine}`),
    );
  }

  // An omitted effort leaves `--effort` out of the agy argv and changes nothing
  // else. The baseline uses a model that accepts an effort, so the comparison
  // never pairs an effort-less Orchestrator model with an effort.
  const base = { workspace: '/w', sourceRoot: '/s', attemptDir: '/a', prompt: 'Check the draft.' };
  const withEffort = launchFor('antigravity', { ...base, model: 'gemini-4-neon', effort: 'high' }).argv;
  const at = withEffort.indexOf('--effort');
  const expected = [...withEffort.slice(0, at), ...withEffort.slice(at + 2)];
  const modelAt = expected.indexOf('--model') + 1;
  for (const model of ['gemini-4-neon', 'gemini-pro-orchestrator']) {
    const expectedForModel = expected.with(modelAt, model);
    for (const effort of [null, undefined]) {
      const argv = launchFor('antigravity', { ...base, model, effort }).argv;
      assert.equal(argv.includes('--effort'), false, `${model} effort ${effort}`);
      assert.deepEqual(argv, expectedForModel, `${model} effort ${effort}`);
    }
  }
  const none = launchFor('antigravity', { ...base, model: 'gemini-4-neon', effort: 'none' }).argv;
  assert.deepEqual(none.slice(none.indexOf('--effort'), none.indexOf('--effort') + 2), ['--effort', 'none']);
});

test('Antigravity declares effortlessModels separately from digitlessModels and refuses any non-null effort for Orchestrator models before launch', () => {
  const orchestrators = ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon'];
  assert.deepEqual(ENGINES.antigravity.effortlessModels, orchestrators);
  assert.notEqual(
    ENGINES.antigravity.effortlessModels,
    ENGINES.antigravity.digitlessModels,
    'effortlessModels must be a distinct array from digitlessModels',
  );
  for (const model of orchestrators) {
    for (const effort of ['high', 'none', 'bogus']) {
      assert.throws(
        () => validateSettings('antigravity', model, effort),
        (error) => {
          assert.match(error.message, /\bantigravity\b/);
          assert.match(error.message, new RegExp(`'${model}'`));
          assert.match(error.message, new RegExp(`'${effort}'`));
          assert.match(error.message, /omit --effort/i);
          assert.doesNotMatch(error.message, /\bsupported:/i);
          return true;
        },
        `${model} with effort ${effort}`,
      );
    }
  }
});

test('every registered engine adapter declaring effortlessModels also sets effortOptional: true', () => {
  let checked = 0;
  for (const [name, engine] of Object.entries(ENGINES)) {
    if ((engine.effortlessModels ?? []).length > 0) {
      checked += 1;
      assert.equal(
        engine.effortOptional,
        true,
        `engine adapter '${name}' declares effortlessModels and must also set effortOptional: true`,
      );
    }
  }
  assert.ok(checked > 0, 'at least one registered engine adapter exercises the effortlessModels contract');
});

// Copilot is an opt-in engine: full Copilot catalog model ids, an optional
// effort from `copilot --help`'s --reasoning-effort vocabulary, no verbosity
// override and no Codex session instruction. Copilot CLI itself refuses
// unknown models and per-model unsupported efforts at launch.
test('Copilot settings accept full catalog model ids with an optional documented effort and refuse aliases, unknown efforts and verbosity', () => {
  const copilot = engineFor('copilot');
  assert.equal(copilot.name, 'copilot');
  assert.equal(copilot.effortOptional, true);
  assert.deepEqual(copilot.efforts, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(validateSettings('copilot', 'claude-sonnet-5.5', 'high'), {
    engine: 'copilot',
    model: 'claude-sonnet-5.5',
    effort: 'high',
    verbosity: null,
  });
  for (const effort of [null, undefined]) {
    assert.deepEqual(validateSettings('copilot', 'gpt-6.1-terra', effort), {
      engine: 'copilot',
      model: 'gpt-6.1-terra',
      effort: null,
      verbosity: null,
    });
  }
  for (const alias of ['auto', 'sonnet', 'Claude-Sonnet-5.5', 'claude-sonnet-']) {
    assert.throws(
      () => validateSettings('copilot', alias, null),
      new RegExp(`model '${alias.replace(/[.-]/g, '\\$&')}' is not a full model identifier for copilot`),
      alias,
    );
  }
  assert.throws(
    () => validateSettings('copilot', 'claude-sonnet-5.5', 'bogus'),
    /effort 'bogus' is not supported for copilot; supported: none, minimal, low, medium, high, xhigh, max/,
  );
  assert.throws(
    () => validateSettings('copilot', 'claude-sonnet-5.5', 'high', 'low'),
    /verbosity 'low' is not supported for copilot/,
  );
  assert.deepEqual(verbosityFor('copilot'), {
    requested: 'engine-default',
    applied: false,
    argv: [],
    mechanism: 'unsupported',
    source: copilot.verbositiesSource,
  });

  const root = sourceTree('copilot', `${CANONICAL}\n`);
  try {
    const record = sessionInstructionFor('copilot', root);
    assert.equal(record.present, true, 'the record still names what the tree holds');
    assert.equal(record.applied, false);
    assert.equal(record.reason, 'copilot receives no session instruction');
    assert.deepEqual(record.argv, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot launch builds isolated headless argv, protects present token vars without leaking values, and narrows --add-dir when sourceRoot has .github skills or agents', () => {
  const sentinel = 'SENTINEL_COPILOT_SECRET_98765';
  const cleanSource = temporaryDirectory('copilot-clean-src');
  const dirtySource = temporaryDirectory('copilot-dirty-src');
  try {
    fs.mkdirSync(path.join(cleanSource, 'skills', 'demo'), { recursive: true });
    fs.mkdirSync(path.join(dirtySource, 'skills', 'demo'), { recursive: true });
    fs.mkdirSync(path.join(dirtySource, 'workflow'), { recursive: true });
    fs.mkdirSync(path.join(dirtySource, '.github', 'skills', 'leak'), { recursive: true });

    const baseEnv = {
      PATH: '/usr/bin',
      GH_TOKEN: sentinel,
      COPILOT_GITHUB_TOKEN: sentinel,
    };
    const launch = launchFor('copilot', {
      model: 'claude-sonnet-5.5',
      effort: 'high',
      workspace: '/run/attempt/workspace',
      sourceRoot: cleanSource,
      attemptDir: '/run/attempt',
      prompt: 'Inspect the repository.',
      baseEnv,
    });

    assert.equal(launch.argv[0], 'copilot');
    assert.equal(launch.cwd, '/run/attempt/workspace');
    assert.equal(launch.promptOnStdin, false);
    assert.equal(launch.argv[launch.argv.indexOf('-p') + 1], 'Inspect the repository.');
    assert.equal(launch.argv[launch.argv.indexOf('--output-format') + 1], 'json');
    assert.equal(launch.argv[launch.argv.indexOf('--model') + 1], 'claude-sonnet-5.5');
    assert.equal(launch.argv[launch.argv.indexOf('--reasoning-effort') + 1], 'high');
    for (const flag of [
      '--no-auto-update',
      '--no-ask-user',
      '--no-custom-instructions',
      '--disable-builtin-mcps',
      '--disallow-temp-dir',
      '--sync-session=off',
    ]) {
      assert.ok(launch.argv.includes(flag), `expected ${flag} in argv`);
    }

    // Present GitHub token variables are named in --secret-env-vars; the sentinel value never appears.
    const secretFlagIndex = launch.argv.indexOf('--secret-env-vars');
    assert.ok(secretFlagIndex >= 0, 'expected --secret-env-vars');
    const secretVars = launch.argv[secretFlagIndex + 1].split(',').sort();
    assert.deepEqual(secretVars, ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN']);
    assert.ok(!launch.argv.join(' ').includes(sentinel), 'sentinel token value must never appear in argv');
    assert.ok(
      !JSON.stringify(launch.isolation).includes(sentinel),
      'sentinel token value must never appear in isolation',
    );

    // Explicit allow/deny rules block nested CLIs and environment-dumping commands.
    assert.ok(launch.argv.includes('--allow-tool=read'));
    assert.ok(launch.argv.includes('--allow-tool=write'));
    for (const denied of [
      '--deny-tool=shell(codex:*)',
      '--deny-tool=shell(claude:*)',
      '--deny-tool=shell(agy:*)',
      '--deny-tool=shell(copilot:*)',
      '--deny-tool=shell(env)',
      '--deny-tool=shell(env:*)',
      '--deny-tool=shell(printenv)',
      '--deny-tool=shell(printenv:*)',
    ]) {
      assert.ok(launch.argv.includes(denied), `expected ${denied} in argv`);
    }

    // Clean sourceRoot uses --add-dir <sourceRoot>.
    const addDirs = launch.argv.reduce(
      (acc, arg, idx) => (arg === '--add-dir' ? [...acc, launch.argv[idx + 1]] : acc),
      [],
    );
    assert.deepEqual(addDirs, [cleanSource]);

    // Child environment and truthful isolation metadata.
    const expectedHome = path.join('/run/attempt', 'copilot-home');
    assert.deepEqual(launch.env, {
      COPILOT_HOME: expectedHome,
      COPILOT_PLUGIN_DIR_ONLY: 'true',
      COPILOT_AUTO_UPDATE: 'false',
      COPILOT_DISABLE_LOGIN_SHELL_ENV: '1',
    });
    assert.deepEqual(launch.isolation, {
      homeRedirected: true,
      copilotHome: expectedHome,
      pluginDirOnly: true,
      loginShellEnvDisabled: true,
      hooksDisabled: true,
      hookDisableMechanism: 'settings.json disableAllHooks',
      fallbackApplied: false,
      fallbackReason: null,
      protectedCredentialVars: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN'],
      sourceTrustedConfigPresent: false,
      addDirMode: 'source-root',
      addDirGrants: [cleanSource],
    });

    // Omitting effort omits --reasoning-effort; absent token vars omit --secret-env-vars; dirty sourceRoot narrows --add-dir.
    const narrowed = launchFor('copilot', {
      model: 'gpt-6.1-terra',
      effort: null,
      workspace: '/run/attempt/workspace',
      sourceRoot: dirtySource,
      attemptDir: '/run/attempt',
      prompt: 'Check.',
      baseEnv: { PATH: '/usr/bin' },
    });
    assert.ok(!narrowed.argv.includes('--reasoning-effort'), 'omitted effort omits --reasoning-effort');
    assert.ok(!narrowed.argv.includes('--secret-env-vars'), 'no token vars omits --secret-env-vars');
    const narrowedDirs = narrowed.argv.reduce(
      (acc, arg, idx) => (arg === '--add-dir' ? [...acc, narrowed.argv[idx + 1]] : acc),
      [],
    );
    assert.ok(!narrowedDirs.includes(dirtySource), 'dirty sourceRoot must not be passed directly to --add-dir');
    assert.deepEqual(narrowedDirs.sort(), [path.join(dirtySource, 'skills'), path.join(dirtySource, 'workflow')]);
    assert.equal(narrowed.isolation.sourceTrustedConfigPresent, true);
    assert.equal(narrowed.isolation.addDirMode, 'narrowed');
    assert.deepEqual(narrowed.isolation.protectedCredentialVars, []);
  } finally {
    fs.rmSync(cleanSource, { recursive: true, force: true });
    fs.rmSync(dirtySource, { recursive: true, force: true });
  }
});

test('Copilot JSONL traces normalize tools, commands, edits, denials, errors, additive fields and model/effort attestation', () => {
  const copilot = engineFor('copilot');
  const trace = [
    JSON.stringify({
      type: 'session.start',
      data: {
        sessionId: 's-1',
        copilotVersion: '1.0.117',
        selectedModel: 'claude-sonnet-5.5',
        reasoningEffort: 'low',
        futureField: true,
      },
    }),
    JSON.stringify({ type: 'session.info', data: { infoType: 'search', message: 'ok' } }),
    JSON.stringify({ type: 'future.additive_event', data: { nested: [1, 2] } }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't1', toolName: 'view', arguments: { path: '/w/.agents/skills/demo/SKILL.md' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: {
        toolCallId: 't1',
        success: true,
        result: { content: '---\nname: demo\n---\n# Demo\n' },
      },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't2', toolName: 'bash', arguments: { command: 'node -e "console.log(123)"' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: {
        toolCallId: 't2',
        success: true,
        shellExecution: { exitCode: 0 },
        result: { content: '123\n<shellId: 0 completed with exit code 0>' },
      },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't3', toolName: 'bash', arguments: { command: 'env' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: {
        toolCallId: 't3',
        success: false,
        error: {
          message: 'Permission to run this tool was denied due to the following rules: `shell(env)`',
          code: 'denied',
        },
        result: { content: 'Permission to run this tool was denied due to the following rules: `shell(env)`' },
      },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't4', toolName: 'edit', arguments: { path: '/w/note.txt', old_str: 'a', new_str: 'b' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: {
        toolCallId: 't4',
        success: true,
        fileEdits: [{ path: '/w/note.txt', kind: 'edit' }],
        result: { content: 'Edited' },
      },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't5', toolName: 'create', arguments: { path: '/w/new.txt', file_text: 'hi\n' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: {
        toolCallId: 't5',
        success: true,
        fileEdits: [{ path: '/w/new.txt', kind: 'create' }],
        result: { content: 'Created' },
      },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't6', toolName: 'glob', arguments: { pattern: '**/*.md', path: '/w' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't6', success: true, result: { content: 'README.md' } },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't7', toolName: 'grep', arguments: { pattern: 'foo', path: '/w' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't7', success: true, result: { content: 'a.txt:1:foo' } },
    }),
    JSON.stringify({
      type: 'assistant.message',
      data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
    }),
    JSON.stringify({ type: 'result', sessionId: 's-1', exitCode: 0, usage: { premiumRequests: 1 } }),
  ].join('\n');

  const events = copilot.events(trace);
  assert.equal(copilot.finalReply('/nowhere', events), 'Done.');
  assert.deepEqual(copilot.effectiveSettings(events), {
    model: 'claude-sonnet-5.5',
    modelAttestedBy: 'assistant.message',
    effort: 'low',
    effortAttestedBy: 'session.start',
    verbosity: null,
    verbosityAttestedBy: null,
  });
  const read = events.find((e) => e.kind === 'tool' && e.tool === 'Read');
  assert.equal(read?.input.file_path, '/w/.agents/skills/demo/SKILL.md');
  assert.equal(read?.output, '---\nname: demo\n---\n# Demo\n');
  const cmds = events.filter((e) => e.kind === 'command');
  assert.equal(cmds.length, 2);
  assert.equal(cmds[0].text, 'node -e "console.log(123)"');
  assert.equal(cmds[0].exitCode, 0);
  assert.ok(cmds[0].output.includes('123'));
  assert.ok(!cmds[0].output.includes('<shellId:'), 'shellId trailer stripped from command output');
  assert.ok(events.some((e) => e.kind === 'denial' && e.tool === 'bash'));
  assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'Edit' && e.input.file_path === '/w/note.txt'));
  assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'Write' && e.input.file_path === '/w/new.txt'));
  assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'Glob'));
  assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'Grep'));
  assert.deepEqual(
    events.filter((e) => e.kind === 'file_change').flatMap((e) => e.paths),
    ['/w/note.txt', '/w/new.txt'],
  );

  // session.start echoes requested model even when launch fails; effective model stays null without assistant.message.
  const failedModelTrace = [
    JSON.stringify({
      type: 'session.start',
      data: { sessionId: 's-2', selectedModel: 'claude-sonnet-9.9', reasoningEffort: 'medium' },
    }),
    JSON.stringify({
      type: 'session.error',
      data: { errorType: 'query', message: 'Model "claude-sonnet-9.9" is not available.' },
    }),
    JSON.stringify({ type: 'result', sessionId: 's-2', exitCode: 1 }),
  ].join('\n');
  const failedEvents = copilot.events(failedModelTrace);
  assert.equal(copilot.finalReply('/nowhere', failedEvents), null);
  assert.equal(copilot.effectiveSettings(failedEvents).model, null);
  assert.ok(failedEvents.some((e) => e.kind === 'error' && e.message.includes('claude-sonnet-9.9')));
});

// Copilot CLI 1.0.117 searches with its `rg` tool (observed live; no `grep`
// tool appeared), whose arguments name `paths`, `glob` and `pattern`. It
// normalizes to the inspector's `Grep`, so a search is judged as a search.
test('Copilot rg search calls normalize to Grep with their paths, glob and pattern', () => {
  const copilot = engineFor('copilot');
  const trace = [
    { type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5' } },
    {
      type: 'tool.execution_start',
      data: {
        toolCallId: 'r1',
        toolName: 'rg',
        arguments: { paths: '/w/workflow', glob: 'ORCA.md', pattern: 'Launch settings', output_mode: 'content' },
      },
    },
    {
      type: 'tool.execution_complete',
      data: { toolCallId: 'r1', success: true, result: { content: 'ORCA.md (1 match(es)):\n  99- Launch settings' } },
    },
    { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
    { type: 'result', exitCode: 0 },
  ]
    .map((line) => JSON.stringify(line))
    .join('\n');
  const events = copilot.events(trace);
  const search = events.find((event) => event.kind === 'tool' && event.input?.pattern === 'Launch settings');
  assert.equal(search?.tool, 'Grep');
  assert.equal(search.input.path, '/w/workflow');
  assert.equal(search.input.glob, 'ORCA.md');
  assert.match(search.output, /Launch settings/);
  assert.equal(copilot.finalReply('/nowhere', events), 'Done.');
});

test('Copilot withholds behavioral credit when terminal framing is missing, JSONL is malformed/non-object, or tool calls are uncorrelated', () => {
  const copilot = engineFor('copilot');
  const start = JSON.stringify({
    type: 'session.start',
    data: { sessionId: 's-1', selectedModel: 'claude-sonnet-5.5' },
  });
  const msg = JSON.stringify({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const okResult = JSON.stringify({ type: 'result', sessionId: 's-1', exitCode: 0 });

  // Valid baseline receives behavioral credit.
  assert.equal(copilot.finalReply('/nowhere', copilot.events([start, msg, okResult].join('\n'))), 'Done.');
  // Missing terminal result
  assert.equal(copilot.finalReply('/nowhere', copilot.events([start, msg].join('\n'))), null);
  // Valid prefix followed by malformed JSON line
  const malformedEvents = copilot.events([start, msg, '{truncated', okResult].join('\n'));
  assert.equal(copilot.finalReply('/nowhere', malformedEvents), null);
  assert.ok(
    malformedEvents.some((e) => e.kind === 'error'),
    'malformed line emits an error event',
  );
  // Valid prefix followed by non-object JSON line (null / array)
  assert.equal(copilot.finalReply('/nowhere', copilot.events([start, msg, 'null', okResult].join('\n'))), null);
  assert.equal(copilot.finalReply('/nowhere', copilot.events([start, msg, '[1,2]', okResult].join('\n'))), null);
  // Uncorrelated tool.execution_complete (unknown toolCallId)
  const orphanComplete = JSON.stringify({
    type: 'tool.execution_complete',
    data: { toolCallId: 'unknown', success: true, result: { content: 'x' } },
  });
  const orphanEvents = copilot.events([start, orphanComplete, msg, okResult].join('\n'));
  assert.equal(copilot.finalReply('/nowhere', orphanEvents), null);
  assert.ok(
    orphanEvents.some((e) => e.kind === 'error'),
    'uncorrelated tool completion emits an error event',
  );
  // Dangling tool.execution_start without completion
  const danglingStart = JSON.stringify({
    type: 'tool.execution_start',
    data: { toolCallId: 't-open', toolName: 'view', arguments: { path: '/w/a.txt' } },
  });
  const danglingEvents = copilot.events([start, danglingStart, msg, okResult].join('\n'));
  assert.equal(copilot.finalReply('/nowhere', danglingEvents), null);
  assert.ok(
    danglingEvents.some((e) => e.kind === 'error'),
    'dangling tool start emits an error event',
  );
});

test('Copilot command converts a Buffer prompt to a UTF-8 string in argv', () => {
  const copilot = engineFor('copilot');
  const root = temporaryDirectory('copilot-buf-prompt');
  try {
    const promptText = 'Summarize notes/brief.md with ünïcödé.';
    const launch = copilot.command({
      model: 'claude-sonnet-5.5',
      effort: 'low',
      workspace: path.join(root, 'workspace'),
      sourceRoot: root,
      attemptDir: path.join(root, 'attempt'),
      prompt: Buffer.from(promptText, 'utf8'),
    });
    const promptIndex = launch.argv.indexOf('-p') + 1;
    assert.equal(typeof launch.argv[promptIndex], 'string', 'prompt in argv is a string, not a Buffer');
    assert.equal(launch.argv[promptIndex], promptText);
    assert.equal(JSON.parse(JSON.stringify(launch.argv))[promptIndex], promptText);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot withholds behavioral credit for post-result events, duplicate toolCallIds, unexecuted toolRequests, and mistyped critical fields', () => {
  const copilot = engineFor('copilot');
  const start = JSON.stringify({
    type: 'session.start',
    data: { sessionId: 's-1', selectedModel: 'claude-sonnet-5.5', extraField: true },
  });
  const msg = JSON.stringify({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const okResult = JSON.stringify({ type: 'result', sessionId: 's-1', exitCode: 0 });
  const unknownAdditive = JSON.stringify({ type: 'session.metrics_v2', data: { tokens: 42 } });

  // Baseline with additive fields/events and top-level result (no `data`) still succeeds.
  assert.equal(
    copilot.finalReply('/nowhere', copilot.events([start, unknownAdditive, msg, okResult].join('\n'))),
    'Done.',
  );

  const assertIntegrityFailure = (label, lines) => {
    const events = copilot.events(lines.join('\n'));
    assert.ok(
      events.some((e) => e.kind === 'error' && e.integrity === true),
      `${label}: emits an integrity error event`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label}: withholds finalReply`);
  };

  // (1) Substantive recognized event after closing result (or result not last among recognized events).
  assertIntegrityFailure('assistant.message after result', [start, msg, okResult, msg]);
  assertIntegrityFailure('second result after result', [start, msg, okResult, okResult]);
  assertIntegrityFailure('tool.execution_start after result', [
    start,
    msg,
    okResult,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-late', toolName: 'view', arguments: { path: '/w/a.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-late', success: true, result: { content: 'a' } },
    }),
  ]);

  // (2) Duplicate toolCallId on tool.execution_start (while open, and after already completed).
  assertIntegrityFailure('duplicate open toolCallId', [
    start,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-dup', toolName: 'view', arguments: { path: '/w/a.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-dup', toolName: 'view', arguments: { path: '/w/b.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-dup', success: true, result: { content: 'b' } },
    }),
    msg,
    okResult,
  ]);
  assertIntegrityFailure('reused completed toolCallId', [
    start,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-reuse', toolName: 'view', arguments: { path: '/w/a.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-reuse', success: true, result: { content: 'a' } },
    }),
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-reuse', toolName: 'view', arguments: { path: '/w/b.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-reuse', success: true, result: { content: 'b' } },
    }),
    msg,
    okResult,
  ]);

  // (3) toolCallId declared in assistant.message.data.toolRequests that never starts and completes.
  assertIntegrityFailure('unexecuted toolRequest', [
    start,
    JSON.stringify({
      type: 'assistant.message',
      data: {
        model: 'claude-sonnet-5.5',
        content: '',
        toolRequests: [{ toolCallId: 't-missing', name: 'view', arguments: { path: '/w/a.txt' } }],
      },
    }),
    msg,
    okResult,
  ]);

  // (4) Mistyped critical known fields.
  for (const type of [
    'session.start',
    'session.error',
    'assistant.message',
    'tool.execution_start',
    'tool.execution_complete',
  ]) {
    assertIntegrityFailure(`non-object data on ${type}`, [start, JSON.stringify({ type, data: 'bad' }), msg, okResult]);
    assertIntegrityFailure(`array data on ${type}`, [start, JSON.stringify({ type, data: [] }), msg, okResult]);
  }
  assertIntegrityFailure('non-array toolRequests', [
    start,
    JSON.stringify({
      type: 'assistant.message',
      data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: 'none' },
    }),
    okResult,
  ]);
  assertIntegrityFailure('non-object arguments on tool.execution_start', [
    start,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-args', toolName: 'view', arguments: 'not-an-object' },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-args', success: true, result: { content: 'x' } },
    }),
    msg,
    okResult,
  ]);
  assertIntegrityFailure('array arguments on tool.execution_start', [
    start,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-arr', toolName: 'view', arguments: [] },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-arr', success: true, result: { content: 'x' } },
    }),
    msg,
    okResult,
  ]);
  assertIntegrityFailure('non-string toolCallId on tool.execution_complete', [
    start,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-1', toolName: 'view', arguments: { path: '/w/a.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 123, success: true, result: { content: 'x' } },
    }),
    msg,
    okResult,
  ]);
  assertIntegrityFailure('non-boolean success on tool.execution_complete', [
    start,
    JSON.stringify({
      type: 'tool.execution_start',
      data: { toolCallId: 't-bool', toolName: 'view', arguments: { path: '/w/a.txt' } },
    }),
    JSON.stringify({
      type: 'tool.execution_complete',
      data: { toolCallId: 't-bool', success: 'true', result: { content: 'x' } },
    }),
    msg,
    okResult,
  ]);
  assertIntegrityFailure('non-number exitCode on result', [
    start,
    msg,
    JSON.stringify({ type: 'result', sessionId: 's-1', exitCode: '0' }),
  ]);
});

test('Antigravity stream-json traces normalize tools, summaries, denials, errors and model attestation', () => {
  const agy = engineFor('antigravity');
  const trace = [
    JSON.stringify({
      event: 'init',
      conversation_id: 'conv-1',
      init: { model: 'gemini-3.8-flash', cwd: '/w', permission_mode: 'request-review' },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/w/.agents/skills/clarify-artifact/SKILL.md', StartLine: 1 },
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 1,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/w/.agents/skills/clarify-artifact/SKILL.md', StartLine: 1 },
          output: '45 lines, 2740 bytes',
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/w/docs/writing-guidance.md', StartLine: 20, EndLine: 40 },
          output: '21 lines, 900 bytes',
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 3,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: {
          name: 'run_command',
          parameters: { CommandLine: 'cat README.md' },
          output: 'Command exited with code 0.\n\nCommand output:\n# Repo\n',
        },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 4,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'write_file',
        tool_info: { name: 'write_file', parameters: { Path: '/w/out.md' } },
      },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 5, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Which ' },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 5, state: 'DONE', step_type: 'agent_response', text_delta: 'reader?' },
    }),
    'not json',
    JSON.stringify({
      event: 'result',
      result: { conversation_id: 'conv-1', status: 'SUCCESS', response: 'Which reader?', num_turns: 1 },
    }),
  ].join('\n');

  const events = agy.events(trace);
  assert.deepEqual(agy.effectiveSettings(events), {
    model: 'gemini-3.8-flash',
    modelAttestedBy: 'init event',
    effort: null,
    effortAttestedBy: null,
    verbosity: null,
    verbosityAttestedBy: null,
  });
  assert.equal(agy.finalReply('/nowhere', events), 'Which reader?');
  const reads = events.filter((event) => event.kind === 'tool' && event.tool === 'Read');
  assert.equal(reads.length, 2, 'ACTIVE and DONE updates for step 1 collapse into one tool event');
  assert.equal(reads[0].output, '45 lines, 2740 bytes', 'raw summary is preserved on the normalized Read event');
  assert.deepEqual(reads[0].readMeta, {
    kind: 'metadata-summary',
    provider: 'antigravity',
    state: 'DONE',
    completed: true,
    failed: false,
    summary: { lines: 45, bytes: 2740 },
    startLine: 1,
    endLine: null,
    byteOffset: null,
  });
  assert.equal(reads[1].output, '21 lines, 900 bytes');
  assert.deepEqual(reads[1].readMeta, {
    kind: 'metadata-summary',
    provider: 'antigravity',
    state: 'DONE',
    completed: true,
    failed: false,
    summary: { lines: 21, bytes: 900 },
    startLine: 20,
    endLine: 40,
    byteOffset: null,
  });

  // An unfinished ACTIVE read_file never reports completed=true or a summary.
  const unfinished = agy.events(
    `${JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 9,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { name: 'read_file', parameters: { Path: '/w/.agents/skills/clarify-artifact/SKILL.md' } },
      },
    })}\n`,
  );
  assert.deepEqual(unfinished[0].readMeta, {
    kind: 'metadata-summary',
    provider: 'antigravity',
    state: 'ACTIVE',
    completed: false,
    failed: false,
    summary: null,
    startLine: null,
    endLine: null,
    byteOffset: null,
  });
  const command = events.find((event) => event.kind === 'command');
  assert.equal(command.text, 'cat README.md');
  assert.equal(command.exitCode, 0);
  assert.match(command.output, /# Repo/);
  assert.equal(events.find((event) => event.kind === 'message')?.text, 'Which reader?');

  // A DONE run_command envelope without an explicit exit line reports exitCode: null
  // (e.g., backgrounded or canceled commands), while explicit codes and ERROR remain intact.
  const commandExitCases = agy.events(
    [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 10,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'node tools/bind.mjs inspect' } },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 11,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'echo partial' },
            output: 'Command started in background as task-1.\n',
          },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 12,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'false' },
            output: 'Command exited with code 2.\n',
          },
        },
      }),
    ].join('\n'),
  );
  const normalizedCommands = commandExitCases.filter((event) => event.kind === 'command');
  assert.deepEqual(normalizedCommands, [
    { kind: 'command', text: 'node tools/bind.mjs inspect', exitCode: null, output: null },
    {
      kind: 'command',
      text: 'echo partial',
      exitCode: null,
      output: 'Command started in background as task-1.\n',
    },
    { kind: 'command', text: 'false', exitCode: 2, output: 'Command exited with code 2.\n' },
  ]);

  // Permission denial producing an empty SUCCESS response yields no final reply.
  const denied = agy.events(
    [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'cat x' },
            error: { type: 'TOOL_ERROR', message: 'permission check failed for command "cat x"' },
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] },
      }),
    ].join('\n'),
  );
  assert.equal(agy.finalReply('/nowhere', denied), null);
  assert.ok(denied.some((event) => event.kind === 'denial'));

  // Explicit ERROR result emits an error event and no final reply.
  const errored = agy.events(
    `${JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'rate limit' } })}\n`,
  );
  assert.equal(agy.finalReply('/nowhere', errored), null);
  assert.equal(errored.find((event) => event.kind === 'error')?.message, 'rate limit');
});

test('Antigravity run_command exit codes parse only from a standalone wrapper preamble line before Command output', () => {
  const agy = engineFor('antigravity');
  const bgOutput = 'Command started in background as task-1.\n\nCommand output:\nCommand exited with code 0.\n';
  const bodyOnlyOutput = 'Command output:\nCommand exited with code 0.\n';
  const nonzeroOutput =
    'Created At: 2026-01-01T00:00:00Z\nCompleted At: 2026-01-01T00:00:01Z\nCommand exited with code 2.\n\nCommand output:\nCommand exited with code 0.\n';
  const inlinePhraseOutput = 'Note: Command exited with code 0.\n\nCommand output:\nok\n';
  const errorWithZeroBody = 'Command output:\nCommand exited with code 0.\n';

  const events = agy.events(
    [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'bg-task' }, output: bgOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'echo-status' }, output: bodyOnlyOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 3,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'exit-two' }, output: nonzeroOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 4,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'inline-note' }, output: inlinePhraseOutput },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 5,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'failed-cmd' }, output: errorWithZeroBody },
        },
      }),
    ].join('\n'),
  );
  const commands = events.filter((event) => event.kind === 'command');
  assert.deepEqual(commands, [
    { kind: 'command', text: 'bg-task', exitCode: null, output: bgOutput },
    { kind: 'command', text: 'echo-status', exitCode: null, output: bodyOnlyOutput },
    { kind: 'command', text: 'exit-two', exitCode: 2, output: nonzeroOutput },
    { kind: 'command', text: 'inline-note', exitCode: null, output: inlinePhraseOutput },
    { kind: 'command', text: 'failed-cmd', exitCode: 1, output: errorWithZeroBody },
  ]);
});

test('Antigravity terminal result validates denied_actions atomically and rejects malformed payloads without throwing', () => {
  const agy = engineFor('antigravity');
  const parseResult = (result) => agy.events(`${JSON.stringify({ event: 'result', result })}\n`);

  // Absent and explicit null denied_actions mean no denials.
  for (const [label, result] of [
    ['absent', { status: 'SUCCESS', response: 'Done.' }],
    ['explicit null', { status: 'SUCCESS', response: 'Done.', denied_actions: null }],
  ]) {
    const events = parseResult(result);
    assert.deepEqual(
      events.filter((event) => event.kind === 'denial'),
      [],
      `${label}: no denials`,
    );
    assert.deepEqual(
      events.filter((event) => event.kind === 'error'),
      [],
      `${label}: no errors`,
    );
    assert.equal(agy.finalReply('/nowhere', events), 'Done.', `${label}: preserves reply`);
  }

  // Valid denied_actions array preserves display_name, action fallback, and unknown-tool null.
  const validEvents = parseResult({
    status: 'SUCCESS',
    response: 'Done.',
    denied_actions: [
      { display_name: 'Bash', action: 'command' },
      { display_name: null, action: 'read_file' },
      {},
      { display_name: null, action: null },
    ],
  });
  assert.deepEqual(
    validEvents.filter((event) => event.kind === 'denial'),
    [
      { kind: 'denial', tool: 'Bash' },
      { kind: 'denial', tool: 'read_file' },
      { kind: 'denial', tool: null },
      { kind: 'denial', tool: null },
    ],
  );
  assert.deepEqual(
    validEvents.filter((event) => event.kind === 'error'),
    [],
  );
  assert.equal(agy.finalReply('/nowhere', validEvents), 'Done.');

  // Malformed denied_actions (non-array, mixed invalid entries, wrong-typed identifiers) reject the
  // entire terminal result atomically: zero denials, field-specific error, and no final reply.
  const malformedCases = [
    [
      'non-array object',
      { status: 'SUCCESS', response: 'Done.', denied_actions: { action: 'command' } },
      /denied_actions must be an array/,
    ],
    [
      'non-array string',
      { status: 'SUCCESS', response: 'Done.', denied_actions: 'Bash' },
      /denied_actions must be an array/,
    ],
    [
      'non-array number',
      { status: 'SUCCESS', response: 'Done.', denied_actions: 3 },
      /denied_actions must be an array/,
    ],
    [
      'mixed array with null entry',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash' }, null] },
      /denied_actions\[1\] must be a non-null object/,
    ],
    [
      'mixed array with nested array entry',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash' }, ['read_file']] },
      /denied_actions\[1\] must be a non-null object/,
    ],
    [
      'mixed array with wrong-typed display_name',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash' }, { display_name: 42 }] },
      /denied_actions\[1\]\.display_name must be a string/,
    ],
    [
      'wrong-typed action',
      { status: 'SUCCESS', response: 'Done.', denied_actions: [{ display_name: 'Bash', action: 7 }] },
      /denied_actions\[0\]\.action must be a string/,
    ],
  ];

  for (const [label, result, expectedError] of malformedCases) {
    const events = parseResult(result);
    assert.deepEqual(
      events.filter((event) => event.kind === 'denial'),
      [],
      `${label}: emits zero denials from the malformed result`,
    );
    const errors = events.filter((event) => event.kind === 'error');
    assert.equal(errors.length, 1, `${label}: emits one error event`);
    assert.match(errors[0].message, expectedError, `${label}: names the malformed field`);
    const results = events.filter((event) => event.kind === 'result');
    assert.deepEqual(results, [{ kind: 'result', text: null, isError: true, subtype: 'malformed-result' }]);
    assert.equal(agy.finalReply('/nowhere', events), null, `${label}: produces no final reply`);
  }
});

test('Antigravity terminal result handles large valid denial batches in order without call-stack overflow', () => {
  const agy = engineFor('antigravity');
  const count = 150000;
  const deniedActions = Array.from({ length: count }, (_, index) => ({ display_name: `tool-${index}` }));
  const trace = `${JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', response: 'Completed.', denied_actions: deniedActions },
  })}\n`;

  const events = agy.events(trace);
  const denials = events.filter((event) => event.kind === 'denial');
  assert.equal(denials.length, count, 'retains every denial from a large valid batch');
  assert.deepEqual(denials[0], { kind: 'denial', tool: 'tool-0' });
  assert.deepEqual(denials[75000], { kind: 'denial', tool: 'tool-75000' });
  assert.deepEqual(denials[count - 1], { kind: 'denial', tool: `tool-${count - 1}` });
  assert.deepEqual(
    events.filter((event) => event.kind === 'error'),
    [],
  );
  assert.equal(agy.finalReply('/nowhere', events), 'Completed.');
});

test('Antigravity terminal result requires non-nullish status and error to be strings before emitting denials', () => {
  const agy = engineFor('antigravity');
  const parseResult = (result) => agy.events(`${JSON.stringify({ event: 'result', result })}\n`);
  const validDenials = [{ display_name: 'Bash', action: 'command' }];

  // Wrong-typed non-nullish status and error (including noncallable toString objects and falsy non-strings)
  // reject atomically before emitting any denials.
  const malformedCases = [
    [
      'status object with null toString',
      { status: { toString: null }, response: 'Done.', denied_actions: validDenials },
      /status must be a string/,
    ],
    ['numeric status', { status: 200, response: 'Done.', denied_actions: validDenials }, /status must be a string/],
    ['boolean status', { status: true, response: 'Done.', denied_actions: validDenials }, /status must be a string/],
    [
      'error object with null toString',
      { status: 'SUCCESS', error: { toString: null }, response: 'Done.', denied_actions: validDenials },
      /error must be a string/,
    ],
    [
      'falsy boolean error on SUCCESS',
      { status: 'SUCCESS', error: false, response: 'Done.', denied_actions: validDenials },
      /error must be a string/,
    ],
    [
      'falsy zero error on SUCCESS',
      { status: 'SUCCESS', error: 0, response: 'Done.', denied_actions: validDenials },
      /error must be a string/,
    ],
    [
      'array error',
      { status: 'ERROR', error: ['boom'], response: '', denied_actions: validDenials },
      /error must be a string/,
    ],
  ];

  for (const [label, result, expectedError] of malformedCases) {
    const events = parseResult(result);
    assert.deepEqual(
      events.filter((event) => event.kind === 'denial'),
      [],
      `${label}: emits zero denials`,
    );
    const errors = events.filter((event) => event.kind === 'error');
    assert.equal(errors.length, 1, `${label}: emits one error event`);
    assert.match(errors[0].message, expectedError, `${label}: names the malformed field`);
    assert.deepEqual(
      events.filter((event) => event.kind === 'result'),
      [{ kind: 'result', text: null, isError: true, subtype: 'malformed-result' }],
      `${label}: emits malformed-result terminal`,
    );
    assert.equal(agy.finalReply('/nowhere', events), null, `${label}: no final reply`);
  }

  // Nullish absence, provider string statuses, empty-string error and existing response guard remain preserved.
  const nullErrorOk = parseResult({ status: 'SUCCESS', error: null, response: 'Ok.', denied_actions: validDenials });
  assert.equal(agy.finalReply('/nowhere', nullErrorOk), 'Ok.');
  assert.deepEqual(
    nullErrorOk.filter((event) => event.kind === 'denial'),
    [{ kind: 'denial', tool: 'Bash' }],
  );

  const emptyErrorOk = parseResult({ status: 'SUCCESS', error: '', response: 'Ok.' });
  assert.equal(agy.finalReply('/nowhere', emptyErrorOk), 'Ok.');

  const missingStatus = parseResult({ status: null, response: 'Ignored.' });
  assert.equal(agy.finalReply('/nowhere', missingStatus), null);
  assert.equal(missingStatus.find((event) => event.kind === 'error')?.message, 'status unknown');

  const stringError = parseResult({ status: 'FAILED', error: 'quota exceeded', finished_reason: 'limit' });
  assert.equal(agy.finalReply('/nowhere', stringError), null);
  assert.equal(stringError.find((event) => event.kind === 'error')?.message, 'quota exceeded');
  assert.equal(stringError.find((event) => event.kind === 'result')?.subtype, 'limit');

  const nonStringResponse = parseResult({ status: 'SUCCESS', response: 123 });
  assert.equal(agy.finalReply('/nowhere', nonStringResponse), null);
  assert.deepEqual(
    nonStringResponse.filter((event) => event.kind === 'error'),
    [],
  );
});

test('parseJsonLines and all three adapters retain JSON null and non-object trace lines without aborting inspection', () => {
  assert.deepEqual(parseJsonLines('\n  \nnull\n[1,2]\n"text"\n42\ntrue\n{bad\n{"ok":true}\n'), [
    { unparsed: 'null' },
    { unparsed: '[1,2]' },
    { unparsed: '"text"' },
    { unparsed: '42' },
    { unparsed: 'true' },
    { unparsed: '{bad' },
    { ok: true },
  ]);

  const root = temporaryDirectory('null-trace');
  try {
    const sourceRoot = makeSource(path.join(root, 'source'));
    const workspace = path.join(root, 'workspace');
    installSkillLinks(workspace, sourceRoot, ['clarify-artifact']);
    const skillFile = path.join(sourceRoot, 'skills', 'clarify-artifact', 'SKILL.md');
    const skillText = fs.readFileSync(skillFile, 'utf8');
    const extent = fileExtent(skillFile);
    const signatures = skillSignatures(sourceRoot, ['clarify-artifact']);
    const caseDef = {
      id: 'null-line',
      deterministic: {
        exit: 0,
        skillReads: { 'clarify-artifact': 'required' },
        premise: ['skillReads.clarify-artifact'],
        writes: { allowed: [] },
      },
    };

    const traces = {
      claude: [
        'null',
        '[]',
        '',
        JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 't1',
                name: 'Read',
                input: { file_path: path.join(workspace, '.claude', 'skills', 'clarify-artifact', 'SKILL.md') },
              },
            ],
          },
        }),
        JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Which reader?' }),
      ].join('\n'),
      codex: [
        'null',
        '[]',
        '',
        JSON.stringify({ type: 'thread.started', thread_id: 't-1' }),
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'i1',
            type: 'command_execution',
            command: 'cat .agents/skills/clarify-artifact/SKILL.md',
            aggregated_output: skillText,
            exit_code: 0,
            status: 'completed',
          },
        }),
        JSON.stringify({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'Which reader?' } }),
        JSON.stringify({ type: 'turn.completed', usage: {} }),
      ].join('\n'),
      antigravity: [
        'null',
        '[]',
        '',
        JSON.stringify({ event: 'init', conversation_id: 'c1', init: { model: 'gemini-3.8-flash' } }),
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: 1,
            state: 'DONE',
            step_type: 'tool',
            tool_name: 'read_file',
            tool_info: {
              name: 'read_file',
              parameters: { Path: path.join(workspace, '.agents', 'skills', 'clarify-artifact', 'SKILL.md') },
              output: `${extent.lines} lines, ${extent.bytes} bytes`,
            },
          },
        }),
        JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Which reader?' } }),
      ].join('\n'),
    };

    for (const [name, trace] of Object.entries(traces)) {
      const adapter = engineFor(name);
      const events = adapter.events(trace);
      const reply = adapter.finalReply(root, events);
      assert.equal(reply, 'Which reader?', `${name} normalizes valid events after a JSON null line`);
      const inspection = inspectAttempt({
        caseDef,
        skills: ['clarify-artifact'],
        events,
        finalReply: reply,
        workspace,
        fixtureManifest: {},
        exit: { status: 0, signal: null, timedOut: false, seconds: 1 },
        effective: adapter.effectiveSettings(events),
        signatures,
        sourceRoot,
      });
      assert.equal(inspection.verdict, 'pass', `${name} reaches deterministic pass after a JSON null line`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot narrows --add-dir again inside any granted directory that carries trusted configuration', () => {
  const root = temporaryDirectory('copilot-nested-grants');
  try {
    for (const dir of ['.github/skills', 'docs/.github/agents', 'docs/guides', 'docs/api', 'tools'])
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    const launch = engineFor('copilot').command({
      model: 'claude-sonnet-5.5',
      effort: 'low',
      workspace: path.join(root, 'workspace'),
      sourceRoot: root,
      attemptDir: path.join(root, 'attempt'),
      prompt: 'x',
    });
    const grants = launch.argv.flatMap((word, index) => (launch.argv[index - 1] === '--add-dir' ? [word] : []));
    assert.deepEqual(
      grants,
      [path.join(root, 'docs', 'api'), path.join(root, 'docs', 'guides'), path.join(root, 'tools')],
      'docs carries .github/agents, so its own subdirectories are granted instead',
    );
    assert.equal(launch.isolation.addDirMode, 'narrowed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot withholds behavioral credit for malformed toolRequests entries and request-to-start tool mismatches', () => {
  const copilot = engineFor('copilot');
  const line = (value) => JSON.stringify(value);
  const start = line({ type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5' } });
  const ask = (toolRequests) =>
    line({ type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: '', toolRequests } });
  const run = (toolCallId, toolName) => [
    line({ type: 'tool.execution_start', data: { toolCallId, toolName, arguments: { path: '/w/a.txt' } } }),
    line({ type: 'tool.execution_complete', data: { toolCallId, success: true, result: { content: 'a' } } }),
  ];
  const done = line({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const result = line({ type: 'result', exitCode: 0 });

  // Valid requests with additive fields keep the reply.
  const valid = [
    start,
    ask([{ toolCallId: 't1', name: 'view', arguments: { path: '/w/a.txt' }, type: 'function', extra: 1 }]),
    ...run('t1', 'view'),
    done,
    result,
  ];
  assert.equal(copilot.finalReply('/nowhere', copilot.events(valid.join('\n'))), 'Done.');

  const failures = [
    ['non-object request entry', [start, ask(['t1']), done, result]],
    ['request without toolCallId', [start, ask([{ name: 'view' }]), done, result]],
    [
      'request with empty toolCallId',
      [start, ask([{ toolCallId: '', name: 'view' }]), ...run('', 'view'), done, result],
    ],
    ['request without name', [start, ask([{ toolCallId: 't1' }]), ...run('t1', 'view'), done, result]],
    ['request with empty name', [start, ask([{ toolCallId: 't1', name: '' }]), ...run('t1', 'view'), done, result]],
    [
      'duplicate requested toolCallId',
      [
        start,
        ask([
          { toolCallId: 't1', name: 'view' },
          { toolCallId: 't1', name: 'view' },
        ]),
        ...run('t1', 'view'),
        done,
        result,
      ],
    ],
    ['start without toolName', [start, ask([]), ...run('t1', undefined), done, result]],
    ['start with empty toolName', [start, ask([]), ...run('t1', ''), done, result]],
    [
      'request name differs from started toolName',
      [start, ask([{ toolCallId: 't1', name: 'view' }]), ...run('t1', 'bash'), done, result],
    ],
    ['toolRequests is null', [start, ask(null), done, result]],
    [
      'late request name differs from started toolName',
      [start, ...run('t1', 'bash'), ask([{ toolCallId: 't1', name: 'view' }]), done, result],
    ],
  ];
  for (const [label, lines] of failures) {
    const events = copilot.events(lines.join('\n'));
    assert.ok(
      events.some((event) => event.kind === 'error' && event.integrity === true),
      `${label}: emits an integrity error`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label}: withholds the final reply`);
  }
});

test('Copilot command() exposes engine-neutral sourcePlan separate from diagnostic isolation', () => {
  const root = temporaryDirectory('copilot-source-plan');
  try {
    fs.mkdirSync(path.join(root, 'skills', 'clarify-artifact'), { recursive: true });
    const launch = launchFor('copilot', {
      model: 'claude-sonnet-5.5',
      effort: 'low',
      workspace: path.join(root, 'workspace'),
      sourceRoot: root,
      attemptDir: path.join(root, 'attempt'),
      prompt: 'hi',
    });
    assert.deepEqual(launch.sourcePlan, { addDirGrants: launch.isolation.addDirGrants });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot emits integrity errors for mistyped nested consumed fields while ignoring absent, null and additive fields', () => {
  const copilot = engineFor('copilot');
  const line = (value) => JSON.stringify(value);
  const baseStart = (extra = {}) =>
    line({ type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', sessionId: 'sess-1', ...extra } });
  const baseMsg = (extra = {}) =>
    line({
      type: 'assistant.message',
      data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [], ...extra },
    });
  const baseResult = (extra = {}) => line({ type: 'result', sessionId: 'sess-1', exitCode: 0, ...extra });
  const toolRun = (toolName, completeData) => [
    line({
      type: 'assistant.message',
      data: {
        model: 'claude-sonnet-5.5',
        content: '',
        toolRequests: [{ toolCallId: 't1', name: toolName }],
      },
    }),
    line({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName, arguments: {} } }),
    line({ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, ...completeData } }),
  ];

  // Control: absent/null optional fields and additive unknown fields stay valid.
  const validTrace = [
    baseStart({ reasoningEffort: null, copilotVersion: null, extraUnknown: { nested: 1 } }),
    ...toolRun('bash', { result: null, shellExecution: null, error: null, fileEdits: null, extraField: [1, 2] }),
    baseMsg({ model: null }),
    baseResult({ extraResultField: true }),
  ];
  const validEvents = copilot.events(validTrace.join('\n'));
  assert.equal(
    validEvents.some((event) => event.kind === 'error' && event.integrity === true),
    false,
    'control with null optional fields and additive fields emits no integrity error',
  );
  assert.equal(copilot.finalReply('/nowhere', validEvents), 'Done.');

  const mistypedCases = [
    ['session.start selectedModel non-string', [baseStart({ selectedModel: 42 }), baseMsg(), baseResult()]],
    ['session.start reasoningEffort non-string', [baseStart({ reasoningEffort: 10 }), baseMsg(), baseResult()]],
    ['session.start copilotVersion non-string', [baseStart({ copilotVersion: 1.0 }), baseMsg(), baseResult()]],
    ['session.start sessionId non-string', [baseStart({ sessionId: 123 }), baseMsg(), baseResult()]],
    ['result sessionId non-string', [baseStart(), baseMsg(), baseResult({ sessionId: 123 })]],
    ['assistant.message content non-string', [baseStart(), baseMsg({ content: ['Done.'] }), baseResult()]],
    ['assistant.message model non-string', [baseStart(), baseMsg({ model: { id: 'x' } }), baseResult()]],
    [
      'tool.execution_complete result non-object',
      [baseStart(), ...toolRun('view', { result: 'raw' }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete result array',
      [baseStart(), ...toolRun('view', { result: ['raw'] }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete result.content non-string',
      [baseStart(), ...toolRun('view', { result: { content: 123 } }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete shellExecution non-object',
      [baseStart(), ...toolRun('bash', { shellExecution: 0 }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete shellExecution.exitCode non-number',
      [baseStart(), ...toolRun('bash', { shellExecution: { exitCode: '0' } }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete error non-object',
      [baseStart(), ...toolRun('view', { success: false, error: 'denied' }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete error.code non-string',
      [baseStart(), ...toolRun('view', { success: false, error: { code: 403 } }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete fileEdits non-array',
      [baseStart(), ...toolRun('edit', { fileEdits: 'a.txt' }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete fileEdits entry non-object',
      [baseStart(), ...toolRun('edit', { fileEdits: ['a.txt'] }), baseMsg(), baseResult()],
    ],
    [
      'tool.execution_complete fileEdits entry path non-string',
      [baseStart(), ...toolRun('edit', { fileEdits: [{ path: 99 }] }), baseMsg(), baseResult()],
    ],
  ];
  for (const [label, lines] of mistypedCases) {
    const events = copilot.events(lines.join('\n'));
    assert.ok(
      events.some((event) => event.kind === 'error' && event.integrity === true),
      `${label}: emits integrity error`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label}: withholds final reply`);
  }
});

test('Copilot requires a non-empty string path in every supplied fileEdits item while fileEdits itself stays optional', () => {
  const copilot = engineFor('copilot');
  const line = (value) => JSON.stringify(value);
  const trace = (completeData) =>
    [
      line({ type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', sessionId: 'sess-1' } }),
      line({
        type: 'assistant.message',
        data: { model: 'claude-sonnet-5.5', content: '', toolRequests: [{ toolCallId: 't1', name: 'edit' }] },
      }),
      line({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'edit', arguments: {} } }),
      line({ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, ...completeData } }),
      line({ type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } }),
      line({ type: 'result', sessionId: 'sess-1', exitCode: 0 }),
    ].join('\n');
  const integrityErrors = (events) => events.filter((event) => event.kind === 'error' && event.integrity === true);

  for (const [label, completeData] of [
    ['absent fileEdits', {}],
    ['null fileEdits', { fileEdits: null }],
    ['empty fileEdits', { fileEdits: [] }],
    ['complete item', { fileEdits: [{ path: 'sample.md' }] }],
  ]) {
    const events = copilot.events(trace(completeData));
    assert.deepEqual(integrityErrors(events), [], `${label}: no integrity error`);
    assert.equal(copilot.finalReply('/nowhere', events), 'Done.', `${label}: keeps the final reply`);
  }

  for (const [label, fileEdits, index] of [
    ['missing path', [{}], 0],
    ['null path', [{ path: null }], 0],
    ['empty path', [{ path: '' }], 0],
    ['numeric path', [{ path: 99 }], 0],
    ['mixed items', [{ path: 'sample.md' }, {}], 1],
  ]) {
    const events = copilot.events(trace({ fileEdits }));
    assert.ok(
      integrityErrors(events).some((event) => event.message.includes(`fileEdits[${index}].path`)),
      `${label}: names fileEdits[${index}].path in an integrity error`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label}: withholds the final reply`);
  }
});

test('Copilot flags mistyped consumed tool and session.error fields without throwing, derives bounded before filtering, and preserves valid and unknown fields', () => {
  const copilot = engineFor('copilot');
  const line = (value) => JSON.stringify(value);
  const start = line({ type: 'session.start', data: { selectedModel: 'claude-sonnet-5.5', sessionId: 'sess-1' } });
  const done = line({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const result = line({ type: 'result', sessionId: 'sess-1', exitCode: 0 });
  const toolRun = (toolName, args) => [
    line({
      type: 'assistant.message',
      data: {
        model: 'claude-sonnet-5.5',
        content: '',
        toolRequests: [{ toolCallId: 't1', name: toolName }],
      },
    }),
    line({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName, arguments: args } }),
    line({ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'ok' } } }),
  ];

  // Non-stringifiable objects ({ toString: null }) must never throw in bash or session.error.
  const bashEvents = copilot.events(
    [start, ...toolRun('bash', { command: { toString: null }, extra: 1 }), done, result].join('\n'),
  );
  assert.ok(
    bashEvents.some((event) => event.kind === 'error' && event.integrity === true),
    'non-string bash.command emits integrity error',
  );
  assert.equal(bashEvents.find((event) => event.kind === 'command').text, '');
  assert.equal(copilot.finalReply('/nowhere', bashEvents), null);

  const errEvents = copilot.events(
    [
      start,
      line({ type: 'session.error', data: { message: { toString: null }, errorType: { toString: null } } }),
      done,
      result,
    ].join('\n'),
  );
  assert.ok(
    errEvents.some((event) => event.kind === 'error' && event.integrity === true),
    'non-string session.error fields emit integrity error without throwing',
  );
  assert.equal(copilot.finalReply('/nowhere', errEvents), null);

  // Mistyped view_range must still set readMeta.bounded = true before being omitted from normalized input.
  const boundedEvents = copilot.events(
    [
      start,
      ...toolRun('view', { path: '/w/a.md', file_path: 99, view_range: '1-5', unknownKeep: { ok: true } }),
      done,
      result,
    ].join('\n'),
  );
  const readEvent = boundedEvents.find((event) => event.kind === 'tool' && event.tool === 'Read');
  assert.equal(readEvent.readMeta.bounded, true, 'bounded derived from raw view_range before filtering');
  assert.equal(
    Object.hasOwn(readEvent.input, 'view_range'),
    false,
    'mistyped view_range omitted from normalized input',
  );
  assert.equal(
    readEvent.input.file_path,
    '/w/a.md',
    'valid path populates file_path even when raw file_path was mistyped',
  );
  assert.deepEqual(readEvent.input.unknownKeep, { ok: true }, 'unknown additive fields are preserved');
  assert.ok(boundedEvents.some((event) => event.kind === 'error' && event.integrity === true));

  // Mistyped consumed arguments across other tools are flagged and omitted while unknown fields remain.
  const mistypedTools = [
    ['view non-string path', 'view', { path: ['a'], file_path: { toString: null }, keep: 1 }, ['path', 'file_path']],
    ['edit non-string path', 'edit', { path: 12, file_path: 34, keep: 1 }, ['path', 'file_path']],
    ['glob non-string pattern', 'glob', { path: 12, pattern: { toString: null }, keep: 1 }, ['path', 'pattern']],
    [
      'grep non-string glob/paths',
      'rg',
      { path: 1, paths: ['ok', 2], glob: 3, pattern: 4, keep: 1 },
      ['path', 'paths', 'glob', 'pattern'],
    ],
    ['skill non-string skill', 'skill', { skill: { toString: null }, keep: 1 }, ['skill']],
  ];
  for (const [label, toolName, args, omitted] of mistypedTools) {
    const events = copilot.events([start, ...toolRun(toolName, args), done, result].join('\n'));
    assert.ok(
      events.some((event) => event.kind === 'error' && event.integrity === true),
      `${label}: emits integrity error`,
    );
    const toolEv = events.find((event) => event.kind === 'tool');
    for (const key of omitted) {
      assert.equal(Object.hasOwn(toolEv.input, key), false, `${label}: mistyped ${key} omitted from input`);
    }
    assert.equal(toolEv.input.keep, 1, `${label}: unknown field preserved`);
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label}: withholds final reply`);
  }
});

test('Copilot validates toolName before lookup, uses own keys, and skips event creation for invalid names without throwing', () => {
  const copilot = ENGINES.copilot;
  const line = (obj) => JSON.stringify(obj);
  const start = line({ type: 'session.start', data: { sessionId: 's1', selectedModel: 'claude-sonnet-5.5' } });
  const done = line({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const result = line({ type: 'result', sessionId: 's1', exitCode: 0 });

  // Non-coercible object toolName must not throw, must emit integrity error, and must create no tool event.
  const objEvents = copilot.events(
    [
      start,
      line({
        type: 'tool.execution_start',
        data: { toolCallId: 't1', toolName: { toString: null }, arguments: { path: '/w/a.md' } },
      }),
      done,
      result,
    ].join('\n'),
  );
  assert.ok(
    objEvents.some((event) => event.kind === 'error' && event.integrity === true && /toolName/.test(event.message)),
    'non-coercible object toolName emits integrity error without throwing',
  );
  assert.equal(
    objEvents.some((event) => event.kind === 'tool' || event.kind === 'command'),
    false,
    'invalid toolName creates no tool or command event',
  );
  assert.equal(copilot.finalReply('/nowhere', objEvents), null);

  // Empty toolName with bad arguments and missing toolCallId still keeps all integrity errors and creates no event.
  const emptyEvents = copilot.events(
    [
      start,
      line({ type: 'tool.execution_start', data: { toolCallId: '', toolName: '', arguments: 'bad' } }),
      done,
      result,
    ].join('\n'),
  );
  const integrityMessages = emptyEvents
    .filter((event) => event.kind === 'error' && event.integrity)
    .map((e) => e.message);
  assert.ok(
    integrityMessages.some((m) => /arguments/.test(m)),
    'retains non-object arguments integrity error',
  );
  assert.ok(
    integrityMessages.some((m) => /toolName/.test(m)),
    'retains empty toolName integrity error',
  );
  assert.ok(
    integrityMessages.some((m) => /toolCallId/.test(m)),
    'retains empty toolCallId integrity error',
  );
  assert.equal(
    emptyEvents.some((event) => event.kind === 'tool' || event.kind === 'command'),
    false,
    'empty toolName creates no tool or command event',
  );

  // Inherited Object.prototype property name ('toString') must not resolve to a function in TOOL_NAMES or CONSUMED_ARGUMENTS.
  const inheritedEvents = copilot.events(
    [
      start,
      line({
        type: 'assistant.message',
        data: { model: 'claude-sonnet-5.5', content: '', toolRequests: [{ toolCallId: 't1', name: 'toString' }] },
      }),
      line({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'toString', arguments: { x: 1 } } }),
      line({ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'ok' } } }),
      done,
      result,
    ].join('\n'),
  );
  const inheritedTool = inheritedEvents.find((event) => event.kind === 'tool');
  assert.ok(inheritedTool, 'valid string toolName creates a tool event');
  assert.equal(typeof inheritedTool.tool, 'string', 'inherited property name resolves to a string, not a function');
  assert.equal(
    inheritedEvents.some((event) => event.kind === 'error' && event.integrity === true),
    false,
    'valid string toolName toString emits no spurious integrity error',
  );
});

test('Copilot flags a mistyped session.error message or errorType independently, each withholding the final reply without throwing', () => {
  const copilot = ENGINES.copilot;
  const trace = (errorData) =>
    [
      { type: 'session.start', data: { sessionId: 's1', selectedModel: 'claude-sonnet-5.5' } },
      { type: 'session.error', data: errorData },
      { type: 'assistant.message', data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] } },
      { type: 'result', sessionId: 's1', exitCode: 0 },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n');
  for (const [label, errorData, field] of [
    ['message', { message: 42, errorType: 'quota' }, /session\.error message/],
    ['errorType', { message: 'quota exceeded', errorType: 42 }, /session\.error errorType/],
  ]) {
    const events = copilot.events(trace(errorData));
    assert.ok(
      events.some((event) => event.kind === 'error' && event.integrity === true && field.test(event.message)),
      `mistyped ${label} alone is an integrity error`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `mistyped ${label} alone withholds the final reply`);
  }
  const valid = copilot.events(trace({ message: 'quota exceeded', errorType: 'quota' }));
  assert.equal(
    valid.some((event) => event.integrity === true),
    false,
    'well-typed session.error is no integrity error',
  );
});

test('Copilot stdout trace accepts valid top-level "unparsed" fields while rejecting malformed and non-object lines', () => {
  const copilot = ENGINES.copilot;
  const start = JSON.stringify({
    type: 'session.start',
    unparsed: 'additive-on-recognized',
    data: { sessionId: 's1', selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' },
  });
  const additive = JSON.stringify({ type: 'custom.telemetry', unparsed: 'additive-metadata' });
  const reply = JSON.stringify({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const result = JSON.stringify({ type: 'result', sessionId: 's1', exitCode: 0 });

  const validEvents = copilot.events([start, additive, reply, result].join('\n'));
  assert.equal(
    validEvents.some((event) => event.kind === 'error' && event.integrity === true),
    false,
    'valid JSON object carrying an additive "unparsed" field emits no integrity error',
  );
  assert.equal(copilot.finalReply('/nowhere', validEvents), 'Done.');

  for (const [label, badLine] of [
    ['malformed', '{bad'],
    ['non-object-array', '[1,2]'],
    ['non-object-null', 'null'],
  ]) {
    const events = copilot.events([start, badLine, reply, result].join('\n'));
    assert.ok(
      events.some(
        (event) => event.kind === 'error' && event.integrity === true && /not a JSON object/.test(event.message),
      ),
      `${label} line emits an integrity error`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label} line withholds final reply`);
  }
});

test('Copilot rejects repeated JSON members in stdout traces, session logs and settings.json while keeping unique additive fields and default trace decoding unchanged', () => {
  const copilot = ENGINES.copilot;
  const start = JSON.stringify({
    type: 'session.start',
    data: { sessionId: 's1', selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low' },
  });
  const reply = JSON.stringify({
    type: 'assistant.message',
    data: { model: 'claude-sonnet-5.5', content: 'Done.', toolRequests: [] },
  });
  const okResult = JSON.stringify({ type: 'result', sessionId: 's1', exitCode: 0 });

  // Standing default decoding stays unchanged for other adapters.
  const dupLine = '{"type":"result","sessionId":"s1","exitCode":1,"exitCode":0}';
  const defaultDecoded = decodeJsonLines(dupLine);
  assert.equal(defaultDecoded.length, 1);
  assert.equal(defaultDecoded[0].ok, true, 'default decodeJsonLines keeps existing behavior');
  assert.deepEqual(parseJsonLines(dupLine), [{ type: 'result', sessionId: 's1', exitCode: 0 }]);

  // Opt-in rejection catches duplicate terminal exitCode (plain and escaped) and nested consumed fields.
  for (const [label, badTrace, memberPattern, pathPattern] of [
    [
      'duplicate exitCode',
      [start, reply, '{"type":"result","sessionId":"s1","exitCode":1,"exitCode":0}'].join('\n'),
      /exitCode/,
      /exitCode/,
    ],
    [
      'escaped duplicate exitCode',
      [start, reply, '{"type":"result","sessionId":"s1","exitCode":1,"\\u0065xitCode":0}'].join('\n'),
      /exitCode/,
      /exitCode/,
    ],
    [
      'nested duplicate field',
      [
        start,
        '{"type":"assistant.message","data":{"model":"claude-sonnet-5.5","content":"Bad.","content":"Done.","toolRequests":[]}}',
        okResult,
      ].join('\n'),
      /content/,
      /data\.content/,
    ],
  ]) {
    const events = copilot.events(badTrace);
    const errors = events.filter((event) => event.kind === 'error' && event.integrity === true);
    assert.ok(errors.length > 0, `${label}: emits an integrity error`);
    assert.ok(
      errors.some((event) => memberPattern.test(event.message) && pathPattern.test(event.message)),
      `${label}: error names member and path (got ${JSON.stringify(errors.map((e) => e.message))})`,
    );
    assert.equal(copilot.finalReply('/nowhere', events), null, `${label}: withholds final reply`);
  }

  // Unique additive fields in stdout still pass cleanly.
  const additiveTrace = [
    JSON.stringify({
      type: 'session.start',
      extraTop: true,
      data: { sessionId: 's1', selectedModel: 'claude-sonnet-5.5', extraNested: 1 },
    }),
    reply,
    JSON.stringify({ type: 'result', sessionId: 's1', exitCode: 0, extraTail: 'ok' }),
  ].join('\n');
  const additiveEvents = copilot.events(additiveTrace);
  assert.equal(
    additiveEvents.some((event) => event.kind === 'error' && event.integrity === true),
    false,
    'unique additive fields emit no integrity error',
  );
  assert.equal(copilot.finalReply('/nowhere', additiveEvents), 'Done.');

  // Session logs and settings.json also reject repeated members while allowing unique additive fields.
  const root = temporaryDirectory('copilot-dup-json-');
  try {
    const makeAttempt = (name, settingsText, sessionLogLine) => {
      const attemptDir = path.join(root, name);
      const workspace = path.join(attemptDir, 'workspace');
      const sourceRoot = path.join(attemptDir, 'source');
      const copilotHome = path.join(attemptDir, 'copilot-home');
      const sessionDir = path.join(copilotHome, 'session-state', 's1');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(sourceRoot, { recursive: true });
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(copilotHome, 'settings.json'), settingsText);
      fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), `${sessionLogLine}\n`);
      const command = {
        argv: ['copilot', '-p', 'hi', '--add-dir', sourceRoot],
        isolation: {
          homeRedirected: true,
          pluginDirOnly: true,
          fallbackApplied: false,
          addDirGrants: [sourceRoot],
        },
      };
      return copilot.observeIsolation({
        attemptDir,
        command,
        workspace,
        sourceRoot,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'result', exitCode: 0, sessionId: 's1' },
        ],
      });
    };

    const clean = makeAttempt(
      'clean-additive',
      '{"disableAllHooks":true,"extraSetting":1}\n',
      '{"type":"session.start","data":{"sessionId":"s1","extraField":"ok"}}',
    );
    assert.equal(clean.certificationEligible, true, 'unique additive fields in settings and session log stay eligible');

    const dupSettings = makeAttempt(
      'dup-settings',
      '{"disableAllHooks":false,"disableAllHooks":true}\n',
      '{"type":"session.start","data":{"sessionId":"s1"}}',
    );
    assert.equal(dupSettings.certificationEligible, false, 'duplicate disableAllHooks in settings.json is ineligible');
    assert.ok(
      dupSettings.ineligibleReasons.some(
        (reason) => /disableAllHooks/.test(reason) && /repeated|duplicate/i.test(reason),
      ),
      `settings.json duplicate names member (got ${JSON.stringify(dupSettings.ineligibleReasons)})`,
    );

    const dupLog = makeAttempt(
      'dup-session-log',
      '{"disableAllHooks":true}\n',
      '{"type":"session.start","data":{"sessionId":"other","sessionId":"s1"}}',
    );
    assert.equal(dupLog.certificationEligible, false, 'duplicate member in session log is ineligible');
    assert.ok(
      dupLog.ineligibleReasons.some((reason) => /data\.sessionId/.test(reason) && /repeated|duplicate/i.test(reason)),
      `session log duplicate names member and path (got ${JSON.stringify(dupLog.ineligibleReasons)})`,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot observeIsolation requires a complete launch isolation record and checks every --add-dir grant in argv, cross-checking any recorded addDirGrants', () => {
  const copilot = ENGINES.copilot;
  const root = temporaryDirectory('copilot-launch-isolation-');
  try {
    const sourceDir = path.join(root, 'shared-source');
    const cleanGrant = path.join(sourceDir, 'clean');
    const configuredGrant = path.join(sourceDir, 'configured');
    const outsideConfigured = path.join(root, 'outside-configured');
    fs.mkdirSync(cleanGrant, { recursive: true });
    fs.mkdirSync(path.join(configuredGrant, '.github', 'skills', 'local'), { recursive: true });
    fs.mkdirSync(path.join(outsideConfigured, '.GitHub', 'Agents'), { recursive: true });
    const isolation = (overrides = {}) => ({
      homeRedirected: true,
      pluginDirOnly: true,
      fallbackApplied: false,
      ...overrides,
    });
    // Legacy records serialized the prompt as a Buffer object.
    const bufferPrompt = { type: 'Buffer', data: [104, 105] };
    let count = 0;
    const observe = (command) => {
      count += 1;
      const attemptDir = path.join(root, `attempt-${count}`);
      const workspace = path.join(attemptDir, 'workspace');
      const sessionDir = path.join(attemptDir, 'copilot-home', 'session-state', 's1');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(attemptDir, 'copilot-home', 'settings.json'), '{"disableAllHooks":true}\n');
      fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), '{"type":"session.start","data":{"sessionId":"s1"}}\n');
      return copilot.observeIsolation({
        attemptDir,
        command,
        workspace,
        sourceRoot: sourceDir,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'result', exitCode: 0, sessionId: 's1' },
        ],
      });
    };

    for (const [label, command] of [
      [
        'clean populated grants',
        { argv: ['copilot', '--add-dir', cleanGrant], isolation: isolation({ addDirGrants: [cleanGrant] }) },
      ],
      [
        'clean grant without a recorded summary',
        { argv: ['copilot', '--add-dir', cleanGrant], isolation: isolation() },
      ],
      [
        'clean --add-dir= form',
        { argv: ['copilot', `--add-dir=${cleanGrant}`], isolation: isolation({ addDirGrants: [cleanGrant] }) },
      ],
      [
        'no grants with an empty summary',
        { argv: ['copilot', '-p', 'hi'], isolation: isolation({ addDirGrants: [] }) },
      ],
      [
        'legacy Buffer prompt beside a clean grant',
        { argv: ['copilot', '-p', bufferPrompt, '--add-dir', cleanGrant], isolation: isolation() },
      ],
    ]) {
      const observed = observe(command);
      assert.deepEqual(observed.ineligibleReasons, [], `${label}: no reasons`);
      assert.equal(observed.certificationEligible, true, `${label}: certification-eligible`);
    }

    const trusted = /trusted \.github configuration/;
    for (const [label, command, pattern] of [
      ['missing isolation', { argv: ['copilot'] }, /isolation.*(missing|not an object)/],
      ['non-object isolation', { argv: ['copilot'], isolation: 'yes' }, /isolation.*(missing|not an object)/],
      [
        'missing homeRedirected',
        { argv: ['copilot'], isolation: isolation({ homeRedirected: undefined }) },
        /COPILOT_HOME/,
      ],
      [
        'missing pluginDirOnly',
        { argv: ['copilot'], isolation: isolation({ pluginDirOnly: undefined }) },
        /COPILOT_PLUGIN_DIR_ONLY/,
      ],
      [
        'missing fallbackApplied',
        { argv: ['copilot'], isolation: isolation({ fallbackApplied: undefined }) },
        /fallbackApplied/,
      ],
      [
        'non-boolean fallbackApplied',
        { argv: ['copilot'], isolation: isolation({ fallbackApplied: 'false' }) },
        /fallbackApplied/,
      ],
      ['missing argv', { isolation: isolation({ addDirGrants: [] }) }, /argv/],
      ['non-array argv', { argv: 'copilot --add-dir x', isolation: isolation({ addDirGrants: [] }) }, /argv/],
      ['dangling --add-dir', { argv: ['copilot', '--add-dir'], isolation: isolation() }, /--add-dir/],
      ['empty --add-dir value', { argv: ['copilot', '--add-dir', ''], isolation: isolation() }, /--add-dir/],
      ['empty --add-dir= value', { argv: ['copilot', '--add-dir='], isolation: isolation() }, /--add-dir/],
      ['non-string --add-dir value', { argv: ['copilot', '--add-dir', 5], isolation: isolation() }, /--add-dir/],
      [
        'null addDirGrants',
        { argv: ['copilot', '--add-dir', cleanGrant], isolation: isolation({ addDirGrants: null }) },
        /addDirGrants/,
      ],
      [
        'non-string addDirGrants entry',
        { argv: ['copilot', '--add-dir', cleanGrant], isolation: isolation({ addDirGrants: [cleanGrant, 7] }) },
        /addDirGrants/,
      ],
      [
        'empty addDirGrants entry',
        { argv: ['copilot', '--add-dir', cleanGrant], isolation: isolation({ addDirGrants: [cleanGrant, ''] }) },
        /addDirGrants/,
      ],
      [
        'addDirGrants omitting an argv grant',
        {
          argv: ['copilot', '--add-dir', cleanGrant, '--add-dir', configuredGrant],
          isolation: isolation({ addDirGrants: [cleanGrant] }),
        },
        /addDirGrants/,
      ],
      [
        'addDirGrants naming a grant argv lacks',
        { argv: ['copilot'], isolation: isolation({ addDirGrants: [cleanGrant] }) },
        /addDirGrants/,
      ],
      [
        'configured grant without a recorded summary',
        { argv: ['copilot', '--add-dir', configuredGrant], isolation: isolation() },
        trusted,
      ],
      [
        'configured --add-dir= grant without a summary',
        { argv: ['copilot', `--add-dir=${outsideConfigured}`], isolation: isolation() },
        trusted,
      ],
      [
        'configured argv grant hidden from the summary',
        {
          argv: ['copilot', '--add-dir', cleanGrant, '--add-dir', outsideConfigured],
          isolation: isolation({ addDirGrants: [cleanGrant] }),
        },
        trusted,
      ],
    ]) {
      const observed = observe(command);
      assert.equal(observed.certificationEligible, false, `${label}: not certification-eligible`);
      assert.ok(
        observed.ineligibleReasons.some((reason) => pattern.test(reason)),
        `${label}: a reason matches ${pattern} (got ${JSON.stringify(observed.ineligibleReasons)})`,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot events() records an integrity error for missing, null, empty, or non-string event type while skipping unknown nonempty string types', () => {
  const copilot = ENGINES.copilot;
  const start = JSON.stringify({
    type: 'session.start',
    data: { selectedModel: 'claude-sonnet-5.5', reasoningEffort: 'low', copilotVersion: '1.0.117', sessionId: 's1' },
  });
  const reply = JSON.stringify({
    type: 'assistant.message',
    data: { content: 'Done.', model: 'claude-sonnet-5.5', toolRequests: [] },
  });
  const additive = JSON.stringify({ type: 'future.additive_event', data: { step: 1 } });
  const result = JSON.stringify({ type: 'result', exitCode: 0, sessionId: 's1' });

  const cleanEvents = copilot.events([start, additive, reply, result].join('\n'));
  assert.deepEqual(
    cleanEvents.filter((event) => event.integrity === true),
    [],
    'unknown nonempty string event type produces no integrity error',
  );
  assert.equal(copilot.finalReply('/unused', cleanEvents), 'Done.');

  for (const [label, malformed] of [
    ['missing type', JSON.stringify({ data: { note: 'no type' } })],
    ['null type', JSON.stringify({ type: null, data: {} })],
    ['empty string type', JSON.stringify({ type: '', data: {} })],
    ['non-string type', JSON.stringify({ type: 5, data: {} })],
  ]) {
    const trace = [start, additive, malformed, reply, result].join('\n');
    const parsed = copilot.events(trace);
    const integrityErrors = parsed.filter((event) => event.integrity === true);
    assert.equal(
      integrityErrors.length,
      1,
      `${label}: records exactly one integrity error alongside additive event (got ${JSON.stringify(integrityErrors)})`,
    );
    assert.match(integrityErrors[0].message, /\btype\b/i, `${label}: integrity error names type`);
    assert.equal(
      copilot.finalReply('/unused', parsed),
      null,
      `${label}: withholds finalReply when event type is malformed`,
    );
  }
});

test('Copilot observeIsolation reads grants only in option positions: a flag-shaped -p prompt stays opaque, and an --add-dir missing its operand is refused while the following grant is still inspected', () => {
  const copilot = ENGINES.copilot;
  const root = temporaryDirectory('copilot-grant-positions-');
  try {
    const sourceRoot = path.join(root, 'source');
    const configuredGrant = path.join(root, 'configured');
    fs.mkdirSync(path.join(sourceRoot, 'skills', 'demo'), { recursive: true });
    fs.mkdirSync(path.join(configuredGrant, '.github', 'skills', 'local'), { recursive: true });
    let count = 0;
    const observe = (command) => {
      count += 1;
      const attemptDir = path.join(root, `attempt-${count}`);
      const workspace = path.join(attemptDir, 'workspace');
      const sessionDir = path.join(attemptDir, 'copilot-home', 'session-state', 's1');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(attemptDir, 'copilot-home', 'settings.json'), '{"disableAllHooks":true}\n');
      fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), '{"type":"session.start","data":{"sessionId":"s1"}}\n');
      return copilot.observeIsolation({
        attemptDir,
        // As retained in command.json.
        command: JSON.parse(JSON.stringify(command)),
        workspace,
        sourceRoot,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'result', exitCode: 0, sessionId: 's1' },
        ],
      });
    };

    // Adapter-built records whose prompt looks like a grant option stay eligible, like a plain prompt.
    for (const prompt of ['Inspect the repository.', '--add-dir', '--add-dir=example']) {
      const launch = launchFor('copilot', {
        model: 'claude-sonnet-5.5',
        effort: 'high',
        workspace: path.join(root, 'unused-workspace'),
        sourceRoot,
        attemptDir: path.join(root, 'unused-attempt'),
        prompt,
      });
      assert.deepEqual(launch.isolation.addDirGrants, [sourceRoot], `prompt ${prompt}: adapter grants the source root`);
      const observed = observe({ argv: launch.argv, isolation: launch.isolation });
      assert.deepEqual(observed.ineligibleReasons, [], `prompt ${prompt}: no reasons`);
      assert.equal(observed.certificationEligible, true, `prompt ${prompt}: certification-eligible`);
    }

    const isolation = { homeRedirected: true, pluginDirOnly: true, fallbackApplied: false };
    const missingOperand = /--add-dir.*(missing|without).*(operand|directory)/;
    const trusted = /trusted \.github configuration.*configured/;
    for (const [label, argv, patterns] of [
      // A grant after an opaque prompt is still read in its option position.
      [
        'real grant after a flag-shaped prompt',
        ['copilot', '-p', '--add-dir', '--add-dir', configuredGrant],
        [trusted],
      ],
      ['adjacent bare --add-dir', ['copilot', '--add-dir', '--add-dir', configuredGrant], [missingOperand, trusted]],
      [
        'bare --add-dir before --add-dir=',
        ['copilot', '--add-dir', `--add-dir=${configuredGrant}`],
        [missingOperand, trusted],
      ],
    ]) {
      const observed = observe({ argv, isolation });
      assert.equal(observed.certificationEligible, false, `${label}: not certification-eligible`);
      for (const pattern of patterns) {
        assert.ok(
          observed.ineligibleReasons.some((reason) => pattern.test(reason)),
          `${label}: a reason matches ${pattern} (got ${JSON.stringify(observed.ineligibleReasons)})`,
        );
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot observeIsolation requires each --add-dir grant to be an existing readable directory (following links) while allowing empty grant lists', (t) => {
  const copilot = ENGINES.copilot;
  const root = temporaryDirectory('copilot-grant-dir-check-');
  const unreadableDir = path.join(root, 'source', 'unreadable-with-skills');
  try {
    const sourceDir = path.join(root, 'source');
    const cleanDir = path.join(sourceDir, 'clean');
    const symlinkToClean = path.join(root, 'clean-link');
    const regularFile = path.join(sourceDir, 'notes.txt');
    const missingPath = path.join(sourceDir, 'does-not-exist');
    fs.mkdirSync(cleanDir, { recursive: true });
    fs.mkdirSync(path.join(unreadableDir, '.github', 'skills', 'hidden'), { recursive: true });
    fs.writeFileSync(path.join(unreadableDir, '.github', 'skills', 'hidden', 'SKILL.md'), '# Hidden\n');
    fs.writeFileSync(regularFile, 'plain file\n');
    fs.symlinkSync(cleanDir, symlinkToClean, process.platform === 'win32' ? 'junction' : 'dir');

    const isolation = { homeRedirected: true, pluginDirOnly: true, fallbackApplied: false };
    let count = 0;
    const observe = (argv, addDirGrants) => {
      count += 1;
      const attemptDir = path.join(root, `attempt-${count}`);
      const workspace = path.join(attemptDir, 'workspace');
      const sessionDir = path.join(attemptDir, 'copilot-home', 'session-state', 's1');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(attemptDir, 'copilot-home', 'settings.json'), '{"disableAllHooks":true}\n');
      fs.writeFileSync(path.join(sessionDir, 'events.jsonl'), '{"type":"session.start","data":{"sessionId":"s1"}}\n');
      return copilot.observeIsolation({
        attemptDir,
        command: {
          argv,
          isolation: addDirGrants === undefined ? isolation : { ...isolation, addDirGrants },
        },
        workspace,
        sourceRoot: sourceDir,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'result', exitCode: 0, sessionId: 's1' },
        ],
      });
    };

    for (const [label, argv, summary] of [
      ['readable directory control', ['copilot', '--add-dir', cleanDir], [cleanDir]],
      ['symlinked directory control', ['copilot', '--add-dir', symlinkToClean], [symlinkToClean]],
      ['empty grant list control', ['copilot', '-p', 'hi'], []],
    ]) {
      const observed = observe(argv, summary);
      assert.deepEqual(observed.ineligibleReasons, [], `${label}: no reasons`);
      assert.equal(observed.certificationEligible, true, `${label}: certification-eligible`);
    }

    if (process.platform === 'win32' || process.getuid?.() === 0) {
      const original = fs.readdirSync;
      t.mock.method(fs, 'readdirSync', (dir, ...args) => {
        if (dir === unreadableDir) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return original(dir, ...args);
      });
    } else fs.chmodSync(unreadableDir, 0o000);
    // Confirm the OS enforces mode 000 before relying on the unreadable-directory assertion.
    assert.throws(
      () => fs.readdirSync(unreadableDir),
      (error) => error && (error.code === 'EACCES' || error.code === 'EPERM'),
      'precondition: chmod 000 makes unreadableDir unlistable',
    );

    for (const [label, target, pattern] of [
      ['regular file grant', regularFile, /not a directory/i],
      ['missing path grant', missingPath, /missing|does not exist|ENOENT|cannot|stat/i],
      ['unreadable directory holding .github/skills', unreadableDir, /unreadable|cannot.*read|EACCES|EPERM/i],
    ]) {
      const observed = observe(['copilot', '--add-dir', target], [target]);
      assert.equal(observed.certificationEligible, false, `${label}: not certification-eligible`);
      assert.ok(
        observed.ineligibleReasons.some((reason) => reason.includes(target) && pattern.test(reason)),
        `${label}: names grant path and cause matching ${pattern} (got ${JSON.stringify(observed.ineligibleReasons)})`,
      );
    }
  } finally {
    try {
      fs.chmodSync(unreadableDir, 0o755);
    } catch {
      // Directory may not have been created before failure.
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
