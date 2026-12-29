# Behavioral skill suites

Use `run.mjs` to exercise a skill against a pinned source tree, retain each
attempt and grade its result. Real engine runs are paid calls started by hand.
`node --test` and `node tools/verify.mjs` use a fake engine and make no paid or
network calls.

The suite files own case definitions and criteria:

| Suite | Focus |
| --- | --- |
| [clarify-artifact](suites/clarify-artifact/suite.json) | Consequential clarification and settled requests |
| [write-for-humans](suites/write-for-humans/suite.json) | Useful prose, fidelity, editing scope and delivery receipts |
| [write-for-agents](suites/write-for-agents/suite.json) | Executable briefs, dependencies, authority and completion |
| [maintain-glossary](suites/maintain-glossary/suite.json) | Project meanings, scoped edits and migration |
| [record-decision](suites/record-decision/suite.json) | ADR selection, standing, revisions and information-preserving migration |
| [write-issue](suites/write-issue/suite.json) | Bugs, agreed changes and bounded investigations |
| [write-pr](suites/write-pr/suite.json) | Full-change descriptions, issue criteria and verification evidence |
| [successor](suites/successor/suite.json) | Continuation writing, source fidelity and authority boundaries |

The peer skills, the paired responsible party, review adjudication and live
succession also have [acceptance scenarios](scenarios). A prose suite, offline helper test and live
Orca or hook exercise establish different evidence; none substitutes for another.
[AW-SK-EV4](../../docs/qualities/skill-evidence.md#aw-sk-ev4) defines this
repository's required behavioral proof.

## Running a suite

The header of [run.mjs](run.mjs) documents commands and options. Give a run
directory outside every checkout; the runner refuses one inside. Omitted model
and effort come from [defaults.json](defaults.json) for standing engines
(`claude` and `codex`), along with the default replicate count. Opt-in
`antigravity` has no entry in `defaults.json`: pass explicit `--model <id>`
(including its digitless Orchestrator IDs `gemini-pro-orchestrator`,
`gemini-pro-orchestrator-neon` and `gemini-pro-orchestrator-argon`), optionally
`--effort <level>` (`none`, `low`, `medium`, `high`, `xhigh`, `max`; omitting
`--effort` runs `agy` without `--effort`, recorded as `effort: null` in JSON
and shown as `engine-default` in logs and Markdown reports, which effort-less
models require), and omit `--verbosity` (`antigravity` accepts no verbosity
override). Opt-in `copilot` likewise has no entry: pass a full Copilot catalog
model ID with `--model` (for example `claude-sonnet-5.5` or `gpt-6.1-terra`;
`auto` and other aliases are refused), optionally `--effort` from Copilot's
`--reasoning-effort` levels (`none`, `minimal`, `low`, `medium`, `high`,
`xhigh`, `max`), and omit `--verbosity`. The runner rejects missing required
options, unsupported efforts and model aliases such as `opus` or `neon` before
launch, rather than substituting a model. Copilot CLI itself refuses an unknown
model or an effort the model does not support at launch, and the attempt is
then a transport failure.

```sh
# Inspect a standing-engine plan without launching or writing.
node tests/skills/run.mjs run --suite clarify-artifact --engine claude \
  --source-tree <tree-ish> --run-dir "<run directory>" --dry-run

# Inspect an opt-in Antigravity plan (explicit full model id, optional effort, no --verbosity).
node tests/skills/run.mjs run --suite clarify-artifact --engine antigravity \
  --model gemini-4-neon --effort medium \
  --source-tree <tree-ish> --run-dir "<run directory>" --dry-run

# Inspect an effort-less Antigravity Orchestrator plan (omit --effort).
node tests/skills/run.mjs run --suite clarify-artifact --engine antigravity \
  --model gemini-pro-orchestrator \
  --source-tree <tree-ish> --run-dir "<run directory>" --dry-run

# Inspect an opt-in Copilot plan (explicit catalog model id, optional effort, no --verbosity).
node tests/skills/run.mjs run --suite clarify-artifact --engine copilot \
  --model claude-sonnet-5.5 --effort low \
  --source-tree <tree-ish> --run-dir "<run directory>" --dry-run

# Run each standing engine into the same directory.
node tests/skills/run.mjs run --suite clarify-artifact --engine claude \
  --source-tree <tree-ish> --run-dir "<run directory>"
node tests/skills/run.mjs run --suite clarify-artifact --engine codex \
  --source-tree <tree-ish> --run-dir "<run directory>"
```

`--source-tree` names a Git tree-ish in this checkout or `--repo`; it never reads
the working tree. `--source-dir` takes a materialized source directory. The
runner preserves vendored runtime packages, skips Git metadata and development
dependencies, and compares content digests before resuming a directory run.
The dry run shows source identity, settings, per-attempt commands and expected
checks. `--case <id>`, `--replicates`, `--timeout-seconds`, `--model`, `--effort`
and `--executable <engine>=<path>` narrow or override the run.

A run directory may add the other engine or cases not yet run. Recorded attempts
are skipped, never overwritten. Changed source, suite or verbosity requires a
new directory; model and effort comparison arms also use separate directories.

The runner links the selected skills into each fixture's project skill
directories. Each fixture workspace is a Git repository with its initial state
committed. Checkout-specific Git environment variables are removed and temporary
output stays within the attempt. The [engine adapters](lib/engines.mjs) own the
exact launch arguments: Claude runs in print mode with an explicit tool
allowlist and no delegation or MCP servers; Codex runs ephemerally in the
`workspace-write` sandbox, ignoring user configuration; Antigravity (`agy`,
in [engine-antigravity.mjs](lib/engine-antigravity.mjs)) runs in headless
`stream-json` print mode (`--print=<prompt>`) with `--sandbox` requested,
`accept-edits`, `--add-dir` for the materialized source tree, and explicit
`permissions.allow` / `permissions.deny` rules via `--settings` (allowing the
safe read/git/node commands and denying `command(codex)`, `command(claude)`,
`command(agy)` and `mcp(*)`). Copilot (`copilot`, in
[engine-copilot.mjs](lib/engine-copilot.mjs)) runs `-p <prompt>` with
`--output-format json`, without auto-update, user questions, custom
instructions, built-in MCP servers, temporary-directory access or session sync,
with explicit `--allow-tool` and `--deny-tool` rules (denying nested engine CLIs
and `env`/`printenv`) and `--add-dir` grants for the materialized source tree.

Copilot harness isolation and inspection rules, as observed with GitHub Copilot
CLI `1.0.117` on macOS:

- **Isolation:** each attempt gets its own `COPILOT_HOME` (`copilot-home/` in
  the attempt) whose `settings.json` sets `disableAllHooks`, plus
  `COPILOT_PLUGIN_DIR_ONLY=true`. Authentication still comes from the macOS
  Keychain or a token variable, personal skills, hooks, plugins and MCP servers
  are not loaded, and session state stays under the attempt's `copilot-home/`.
  Copilot also searches each parent of the working directory up to the
  repository root for project skills, so the workspace is its own Git
  repository. The adapter applies this environment on every attempt and
  retry. `command.json` records the configured isolation under `isolation`
  and lists the variable names in `environment.adapterVariables`.
- **Observed isolation:** after the run, and again on every reinspection, the
  adapter checks that `command.json` holds a complete isolation record
  (`homeRedirected` and `pluginDirOnly` true, `fallbackApplied` false), that
  every `--add-dir` grant in its `argv` names an existing directory that can
  be listed, following links (any recorded
  `isolation.addDirGrants` must list exactly those grants), that
  `copilot-home/settings.json` still disables hooks and repeats no member, that
  session state stays under `copilot-home/` with real, unlinked session
  directories and `events.jsonl` logs (requiring the traced session's own log
  to carry a matching `session.start` and rejecting any sibling log with a
  conflicting identity; Copilot's `.session-operation-locks` directory is
  excluded only when it is a real, unlinked, confined directory distinct from
  the traced session and containing no `events.jsonl`), that no granted
  directory carries trusted configuration, present or possible under the
  lookup rules below, and that every skill the session
  recorded loading came from the workspace, the source or `copilot-home/` (or
  is one of the built-in skills below). These checks fail closed: missing,
  unreadable, linked, escaping, empty or malformed session logs, including a
  log line that repeats a member, make the attempt ineligible. The result is in `attempt.json` and `inspection.json`
  under `observedIsolation`. A behavioral attempt that fails any check gets
  status `diagnostic-only`, with the reasons: it keeps its verdict, the report
  shows it apart, and it never counts toward certification or a transport
  retry. Fix the isolation cause and rerun the case in a new cell or run.
- **Credentials and environment:** the Copilot child does not inherit the
  runner's environment. It receives only `PATH`, `HOME`, `USER`, `LOGNAME`,
  `SHELL`, `LANG`, `LC_*`, `TERM`, the attempt's temporary directories, the
  adapter's variables (including `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`) and any
  present `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN`. Every other
  variable, including other credentials and `COPILOT_*` or `OTEL_*` settings,
  is dropped and named, without its value, in
  `environment.droppedVariables`, which leaves out the `GIT_*` variables
  (always removed, as `gitVariablesRemoved` records), the temporary
  directories and the adapter's own variables. Each present token variable is named, never
  valued, in `--secret-env-vars` and in `isolation.protectedCredentialVars`.
  The `env` and `printenv` deny rules block only those commands; an allowed
  interpreter such as `node` can still read what the child received, so the
  allow-list is what keeps other secrets out. Copilot masks token values in
  only some output, so scan retained traces for a sentinel value set for the
  run before promoting them into review records.
- **Source-tree configuration:** `--add-dir` loads the granted directory's
  `.github/skills/` and `.github/agents/` as trusted configuration. Trusted-path
  lookup and `.git`/`.github` grant exclusions match path components ASCII
  case-insensitively (`A`–`Z` only, without Unicode case folding or
  normalization) on every host, including in-source link targets. Relative
  symbolic links climbing above the source root count as configuration present
  even when their target is absent, dangling in-source links stay absent, and
  absolute links resolve on the host filesystem. Each lookup follows up to 40
  symlink hops per path, prunes revisited `(directory, remaining)` states at
  equal or higher hop counts, and caps total lookup steps (each component lookup
  and each examined matching entry) at 4,096; if the
  overall limit stops traversal with entries or branches still unexplored,
  trusted configuration counts as present so grants narrow conservatively. A
  positive lookup therefore means configuration is present or possible, not
  that a file was found, and the isolation reason names all three causes:
  ASCII case-insensitive presence, an escaping relative link and the lookup
  limit. When the
  source tree triggers any of these conditions, grants narrow to the source's
  other top-level directories (narrowing again inside any granted directory
  that triggers them). A dry run plans these grants from the selected
  directory or Git tree before anything is materialized, showing them as
  `--add-dir` arguments in each attempt's `argv` without writing files; launch
  records `isolation.sourceTrustedConfigPresent: true` and
  `isolation.addDirMode: narrowed` in `command.json`, and refuses to launch if
  the materialized source would grant differently. Copilot also loads three
  built-in skills (`customize-cloud-agent`, `github-pr-media` and
  `pr-stack`) in every session; they ship with the CLI and are not personal
  configuration. A recorded invocation is exempt only when it names one of
  these, has source `builtin` and carries no path; the record Copilot `1.0.117`
  writes when one is actually invoked is unobserved, so a path-bearing
  built-in record goes through the origin check and fails closed. The loaded
  skills and their locations appear only in the session's
  `copilot-home/session-state/<id>/events.jsonl`, not in `trace.jsonl`; each
  session-log record must be a JSON object with no repeated members and a
  non-empty string `type` (unknown non-empty string types are ignored as
  compatible additions, while missing, `null`, empty or non-string types mark
  the attempt `diagnostic-only`).
- **Trace and attestation:** `trace.jsonl` is Copilot's JSONL event stream.
  `tool.execution_start` and `tool.execution_complete` events are paired by
  `toolCallId`; `view`, `edit`, `create`, `glob`, `grep`, `rg` and `skill`
  normalize to `Read`, `Edit`, `Write`, `Glob`, `Grep` and `Skill`, and `bash`
  to a command with Copilot's trailing `<shellId: …>` line removed. A `skill`
  call counts as an invocation only when its completion succeeded and its
  `skill` argument is exactly the skill's name or `<namespace>:<name>`; a
  failed or denied call is recorded without counting. Its result only
  confirms loading, so it records an invocation, not a visible body.
  `session.start` repeats the requested model even when the model is
  unavailable, so the model is attested by `assistant.message`; the effort is
  the one `session.start` reports, which is the engine default (observed
  `medium`) when `--effort` is omitted.
- **Credit withholding:** the attempt has no final reply, and is a transport
  failure, when `trace.jsonl` contains invalid UTF-8 bytes (decoded strictly
  from raw bytes without partial parsing, withholding `final.txt` while
  keeping `trace.jsonl` verbatim; a valid literal U+FFFD stays reply text),
  lacks a closing `result` event with exit code 0,
  holds a line that is not a JSON object or that repeats a member name
  (whose last value a JSON parser would silently keep), has a recognized event after the
  closing `result`, has a tool completion without a matching start, a start
  without a completion, a call started twice or a requested call that never
  ran, carries a known field of the wrong type, or holds an event whose
  `type` is missing, `null`, empty or not a string. Events of an unknown
  non-empty string type are compatible additions and are ignored.
- **Read evidence:** `view` returns the file's raw text. A Copilot `view`
  earns body credit only when its path resolves through the workspace links
  or the materialized source to the candidate file, it is unbounded and
  succeeded, and its output is the whole file (allowing line-ending,
  trailing-newline and line-number differences). A shell read earns body
  credit only when it exited 0, is a single simple command (unwrapping a
  shell `-c` wrapper only when it is the entire outer command with balanced
  quotes and no trailing wrapper arguments, and rejecting outer operators,
  unescaped `$` or backtick expansion outside single quotes, unquoted glob
  (`*`, `?`, `[`, `]`) or brace (`{`, `}`) syntax, a leading unquoted `~`, a
  trailing lone backslash, backslash-newline continuations outside single
  quotes, unquoted `<` or `>` redirections, leading variable
  assignments and command wrappers while keeping quoted and escaped literal
  paths) invoking bare `cat` (display-only flags and optional `--`, rejecting `-`) or safe
  print-only `sed` (`sed ''` or `sed -n '<range>p'` / `sed -n p` with optional
  `--`, rejecting `-i`, `-e`, `-f` and `r`/`e`/`w` commands) whose every file
  operand resolves solely to the candidate, and its output matches the whole
  file under the same normalizations; a failed command is recorded as
  `failed-read`, a compound, mixed, other-verb or unattributed command as
  `unresolved`, and a partial shell excerpt as non-counting `partial`. A
  same-named copy elsewhere, a ranged or truncated `view`, and shell output
  without a verified candidate read earn no credit, and partial Copilot
  outputs never combine into a whole-file read.

Antigravity harness limits and inspection rules:

- **User configuration visibility, candidate provenance and signature limits:**
  `agy` currently offers no equivalent of `--ignore-user-config`, so personal
  `~/.agents/skills/` and `~/.gemini/config/` customizations remain visible to
  live `agy` runs. To prevent a personal copy from earning candidate credit,
  normalized `metadata-summary` `Read` evidence counts only when the path
  resolves to the expected materialized candidate file (directly under the
  materialized source root or through a candidate-owned workspace link or
  non-stale skill-local alias). Matching paths that resolve to a foreign copy,
  escape through a non-candidate link or cannot be resolved are recorded visibly
  in `inspection.json` (`foreign` / `escaping` / `unresolved`) and never earn
  body credit. Separately, automatic content-based skill body checks (such as
  `run_command` or raw read output) match the skill's frontmatter `name:` line
  and first heading; that signature alone cannot prove candidate skill identity
  if a same-named personal copy exists on the host. For live review claims of
  candidate skill coverage, check for same-named personal copies (or record
  unresolved visibility) and require separate evidence of candidate identity and
  body coverage before relying on a signature-only match, or report candidate
  coverage as unverified; the automatic classifier and standing certification
  rules stay unchanged.
- **Metadata-only `read_file` summaries:** `agy` emits `read_file` results as
  metadata summaries (`N lines, B bytes`) rather than raw file text. For both
  skill reads and source reads, normalized `metadata-summary` body credit
  requires a completed, successful step (`state: "DONE"`, no error) with a
  recognized summary, starting at the beginning (`StartLine` absent or `1`,
  `ByteOffset` absent or `0`), no `EndLine` limit, and summary line and byte counts
  matching the resolved candidate file. Bounded head or mid-file reads, shorter
  or contradictory extents, failed reads and unfinished (`ACTIVE`) steps are
  preserved in inspection evidence without earning body credit.
- **Terminal confinement (unverified):** Passing `--sandbox` requests
  Antigravity's terminal sandbox, but the flag alone does not verify terminal
  confinement. In live observation, terminal access to the materialized source
  outside the workspace failed initially inside the sandbox, a retry succeeded,
  and the agent reported running outside the sandbox while the trace did not
  establish how that departure was authorized or enforced. Treat
  sandbox-sensitive proof as inconclusive whenever a terminal departure cannot
  be attributed.
- **Advertised delegation and web tools and parent-trace limits:** The `agy`
  `init` event still advertises built-in delegation and network/browser tool
  classes (`invoke_subagent`, `define_subagent`, `run_workflow`,
  `browser_subagent`, `send_message`, `search_web`, `read_url_content` and
  browser actions); the launch `--settings` rules explicitly deny `mcp(*)` and
  nested CLI commands, not those built-in tools. Advertised capability does not
  establish successful use or enforcement, and the parent `trace.jsonl` records
  only parent-level tool calls (reads performed inside a subagent or external
  web fetches do not appear as parent `read_file` or `run_command` steps,
  though workspace writes still appear in the filesystem diff). Where a proof
  depends on a local, single-agent run, inspect the parent trace for delegation
  or web tool calls, identify activity attributable to that run and report any
  unresolved provenance when grading.
- **Unreported `run_command` exits, headless guide-read grants, Apple `diff` temp behavior and pre-launch preparation limits:** A
  `DONE` `run_command` envelope without an explicit `Command exited with code N.`
  line (such as a backgrounded or canceled command) normalizes to
  `exitCode: null` rather than `0`. In tested headless `agy 1.5.20`
  (`--mode accept-edits`), reading the installed `orchestration` skill
  (`~/.agents/skills/orchestration/SKILL.md`) via `read_file` required an
  explicit `--add-dir` grant for that skill directory (containing only
  `SKILL.md` and no `peer` skills); without that grant, headless `agy` returned
  `status: "SUCCESS"` with an empty `response` and a recorded `denied_actions`
  entry (`read_file`), which is an **incomplete** outcome rather than a
  completed preparation or hold (scoped to the tested headless setup and
  version). On macOS, Apple `diff` may attempt to create a temporary file in
  a fixed system temporary directory during stdin (`diff -`) or
  process-substitution (`diff <(...) <(...)`) comparisons even when `TMPDIR`
  points into assigned scratch; under fixed-temp guards and existing Scratch
  guidance, compare named files in assigned scratch rather than using stdin or
  process-substitution `diff`. At the tested macOS, `/bin/zsh` and Claude
  (`2.1.330`) scope under the amended Phase 01 coordinator preparation
  instructions, two further
  temporary-file behaviors were observed under a fixed-temp guard despite
  scratch-directed `TMPDIR` and `CLAUDE_CODE_TMPDIR`: (a) Claude explicitly
  passed `--out /tmp/pc-srccheck.json` to `tools/bind.mjs sources --compare`,
  which the guard refused (`EPERM`), and recovered by running the source check
  directly to stdout (or writing to a named file inside assigned scratch when
  file output is needed); and (b) a zsh here-document (`cat >> ... <<'EOF'`)
  failed with `can't create temp file for here document: operation not permitted`
  (exact attempted path unemitted in trace, consistent with zsh's documented
  `TMPPREFIX` default `/tmp/zsh` ignoring `TMPDIR`), and recovered via direct
  `Edit` rather than a shell here-document (or named files in assigned
  scratch). In live paired-RP coordinator trials prior to
  the shared coordinator preparation rules in
  [skills/plan-coordinator/SKILL.md](../../skills/plan-coordinator/SKILL.md)
  and the Paired RP boundary in [workflow/ORCA.md](../../workflow/ORCA.md#paired-rp),
  `agy 1.5.20` prepared resolved briefs without loading the orchestration guide
  or listing unchecked Run readiness prerequisites ahead of launch, Codex
  unmapped drafts could tie local finalization to live runtime checks, and
  unguarded Claude Bash sessions could write temporary resolver files to fixed
  `/tmp` paths despite `TMPDIR` pointing into assigned scratch; pre-launch
  proof therefore verifies actual guide use, readiness wording,
  local-finalization isolation and actual write destinations from retained
  traces and controls rather than defaults alone.

When the pinned source includes
[Codex session instructions](../../docs/guidance/codex-session-instructions.txt),
the Codex adapter reads them from that source and passes them as a per-invocation
`developer_instructions` override. `run.json` and `command.json` retain the text,
hashes and exact argument. An absent file is recorded as absent; an empty,
unreadable or non-UTF-8 file stops launch. Claude, Antigravity and Copilot
receive no such argument.
The runner never edits user configuration.

### Verbosity and attestation

`--verbosity` has no default override. Omitted, the engine uses its own default
and the records say `engine-default`. A run without a verbosity record is also
read as `engine-default`.

| Engine | Override | Accepted values |
| --- | --- | --- |
| Claude | `--settings` with `outputStyle` | Any nonempty, case-sensitive style name |
| Codex | `-c model_verbosity=…` | `low`, `medium`, `high` |
| Antigravity | unsupported (`agy --help` documents none) | omit `--verbosity` (`engine-default` only) |
| Copilot | unsupported (`copilot --help` documents none) | omit `--verbosity` (`engine-default` only) |

Claude can silently resolve an unknown style to its default. When its init event
includes `output_style`, the attempt records the effective style and its
attestation source; otherwise effective verbosity is null. A mismatch is
recorded rather than failed. Antigravity's `init` event attests `model` while
leaving `effort` and `verbosity` unattested (`null`). Copilot's
`assistant.message` attests the model and `session.start` the effort, with
verbosity unattested. Codex's event stream does
not attest verbosity, model or effort; its launch arguments establish only what
was requested.
Fake-engine tests prove argument construction and recording, not whether a
real engine honors a setting or produces shorter replies.

### Transport retries

A transport failure is retained and retried only by an explicit command, under
the cooldown, serial execution and retry cap in `defaults.json`:

```sh
node tests/skills/run.mjs retry --run-dir "<run directory>" --cell purpose-unsettled/codex/002
```

Retries keep the same settings and preserve earlier attempts as `retry-01`,
`retry-02`. An attempt that produced a behavioral reply is never retried, whatever its
verdict.

## Grading and certification

Each case declares deterministic checks, semantic criteria and any observe-only
criteria. Deterministic checks assess exit status, bounded writes, required reads
and artifact claims from the retained trace and workspace. Semantic criteria
need a named grader who inspects `final.txt`, `trace.jsonl`, `inspection.json`
and the workspace. An ungraded criterion never passes. Observe-only criteria
are reported but do not affect certification; they do not waive skill obligations.

A failed premise, such as the named skill not being loaded, is `premise-not-met`.
The engine did not reach the behavior under test, so it is neither a behavioral
pass nor failure. A timeout, crash, missing reply or substituted model is a
transport failure, also neither. A behavioral failure remains a failure.

Supply judgments by cell (`<case>/<engine>/<replicate>`):

```json
{
  "grader": "name or agent identity",
  "graded": "2026-10-27",
  "judgments": {
    "purpose-unsettled/claude/001": {
      "attempt": "001",
      "criteria": {
        "one-question": { "pass": true, "note": "Asks for the unresolved purpose." }
      }
    }
  }
}
```

`attempt` is optional; when supplied it must match the effective attempt or the
judgment is ungraded. Use `{ "applicable": false, "note": "…" }` for a criterion
whose condition the attempt never reached. Not-applicable is neither a pass nor
a failure and does not leave the cell ungraded.

```sh
node tests/skills/run.mjs report --run-dir "<run directory>" --judgments <file>
```

Each report is a new numbered JSON/Markdown pair under `reports/`. Without
judgments, it still reports deterministic results and ungraded semantic criteria.
`--engines` and `--replicates` override the report's default certification bar.
Specify at least one supported engine and a positive replicate count.

| Cell status | Meaning |
| --- | --- |
| `certified` | The required replicate count is met; all applicable certifying checks and criteria pass |
| `unstable` | At least one replicate failed a certifying check or criterion |
| `blocked` | A replicate has no behavioral result because a premise or transport failed |
| `diagnostic-only` | A replicate's observed isolation failed (reasons in its attempt record); fix the cause and rerun in a new cell or run |
| `ungraded` | Nothing failed, but a semantic judgment is missing |
| `incomplete` | Fewer replicates than required |

A case is certified only on every standing engine; a suite only when every case
is certified. Certification is scoped to that suite, source and recorded run
conditions, not a general reliability claim.

### Recomputing inspections and re-grading

Recompute from retained traces, exits and workspaces without launching engines:

```sh
node tests/skills/run.mjs inspect --run-dir "<run directory>" [--cell <cell>]
node tests/skills/run.mjs report --run-dir "<run directory>" [--judgments <file>]
```

Earlier `inspection.json` and `attempt.json` files are preserved as numbered
copies, and original `exit.json` and `trace.jsonl` files stay intact; the new
inspection records prior classifier versions and verdicts. Reinspection
recomputes `attempt.json`'s `status` (`behavioral`, `transport-failure` or
`diagnostic-only`) and retry eligibility under the current adapter's trace,
attestation and isolation rules.

Reinspection prepares both new records before it writes anything, keeps both
earlier files under one shared number, one above the highest existing
`inspection.NNN.json` or `attempt.NNN.json`, and then replaces each file
whole. An interruption between the two replacements can still leave an
`attempt.json` and `inspection.json` from different inspections. `report`
refuses such a cell when its chosen `behavioral` or `diagnostic-only` attempt
and its inspection disagree on classifier version or inspection time, verdict,
or observed-isolation certification eligibility. It names the cell, both files
and the mismatch. To recover, rerun `node tests/skills/run.mjs inspect
--run-dir "<run directory>"`, which rewrites a coherent pair, or preserve the
run directory as evidence and rerun in a new run directory. Records written
before classifier records carry neither classifier and are not compared on
it. If the clock repeats a timestamp across reinspections, a torn pair that
differs only in status, with every compared field equal, is not detected.

`inspect` and `report` also accept `--suite <directory or tree-ish>` to apply
revised expectations. The skill, installed skills and case IDs must match;
fixtures and prompts must be byte-identical. A revised deterministic expectation
must be applied with `inspect --suite` before `report --suite`. When returning
to the original expectations, rerun `inspect` without `--suite`. Accepted suite
revisions are retained under `suites-revised/<hash>/`; reports identify both
hashes and the changes. A changed prompt or fixture requires a new paid run.

## Retained results

Everything the run produces stays under its external run directory:

```text
<run>/
  run.json                 source, suite and requested settings
  source/                  materialized source; source-manifest.json beside it
  suites/<name>/           original suite snapshot
  suites-revised/<hash>/   accepted grading revisions
  attempts/<case>/<engine>/<replicate>/
    command.json           exact launch, environment, isolation, settings and identities
    prompt.md
    fixture-manifest.json
    workspace/             fixture and resulting edits
    copilot-home/          Copilot only: the attempt's settings and session state
    trace.jsonl
    stderr.txt
    final.txt
    exit.json
    inspection.json        checks, reads, writes, artifact claims, classifier and any observedIsolation
    attempt.json           behavioral, transport or diagnostic-only result, setting attestations and any observedIsolation
    inspection.NNN.json    earlier inspections, when recomputed
    attempt.NNN.json
    retry-01/              retained transport retries
  reports/NNN-report.json
  reports/NNN-report.md
```

The suite and source hashes connect reports to the exact inputs. The source
check compares `source/` with the identity recorded when the run was created:
each file's bytes and each symbolic link's target, through the digest that
`run.json` and `source-manifest.json` share, and, when `run.json` records
`source.directoriesDigest`, the set of real directories. The directory check
catches a change that leaves every file intact, such as an empty
`.github/skills` that changes Copilot's `--add-dir` grants. Runs created
before `source.directoriesDigest` existed keep the file checks alone, so their
directory layout is unverified. File modes, including the executable bits that
`--source-tree` materialization preserves, are never compared.

`inspect` refuses a run whose suite snapshot is missing, unreadable, invalid
or no longer matches its recorded hash, whose `source/` fails the source
check, whose `source/` or `source-manifest.json` is missing, or whose
`source-manifest.json` is invalid (including an entry or key shape
`manifestOf` never writes). Every refusal says to preserve the altered run
directory as evidence and rerun in a new run directory. When both `source/`
and the manifest exist and the files differ (an altered file snapshot or an
invalid manifest), it also says to compare `source/` with
`source-manifest.json` first; a changed directory layout gets only the
preserve-and-rerun guidance, because the manifest lists no directories. `run`
into an existing run directory (a dry run included), `retry` before its
cooldown, and `report` apply the same source check with the same refusals, so
an altered or pruned run can be neither resumed, retried nor reported; its raw
JSON records stay readable.

An attempt can write into `source/`, for example through its workspace skill
links or a granted directory. `run` and `retry` therefore repeat the source
check after every attempt they launch. When it fails, the command stops at
once, launches nothing further and keeps every record written so far; the stop
names the attempt after which the change was found and says only to preserve
the run directory and rerun in a new one. A change made and undone within a
single attempt is not detected, and neither is a mode change; per-file
manifest checks still withhold body credit from that attempt's reads of
changed files.

`source-manifest.json` holds paths, hashes, sizes and link targets, not file
contents: it can confirm a restored `source/` but cannot supply its bytes. To
make a run refused for altered files reportable again, restore `source/` from
the origin `run.json` records (`source.tree` read from `source.repo`, or
`source.dir` when that directory is unchanged since the run was created) until
it matches the manifest. Without such an origin, preserve the run directory
and rerun. Restoring is sound only when every command that launched the run's
attempts finished without a source-change stop: the change then happened after
every attempt was checked. If any such command stopped on a source change, was
interrupted, or you cannot tell, treat the change as made during execution:
preserve the run directory and rerun in a new one, because a restored snapshot
would let `report` certify attempts that ran on changed bytes. A run refused
for its directory layout is not restored this way; preserve it and rerun.

Every inspection, at launch or later, withholds body credit from
a read whose own compared files (a symbolic link's target included) no
longer match their SHA-256 in `source-manifest.json`, and from every read
when launch finds that manifest invalid, recording `source-drift` instead.
Preserve the run directory while any assessment relies on it.

**Format compatibility (version 1):** Run records stay at format
`agent-workflow/skill-suite-run`, version `1`. Current planning, reporting,
reinspection and retry remain backward-compatible with earlier version-1 runs
through documented defaults (such as missing `verbosity` defaulting to
`engine-default`, and accepting `behavioral` and `transport-failure` attempts).
Older pre-Copilot harness versions are unsupported readers for runs containing
`diagnostic-only` attempts, which those earlier readers misclassify as
`transport-failure`. Current readers validate `run.json` `format` and
`version: 1` (rejecting repeated JSON members) at the shared read boundary and
accept only `behavioral`, `transport-failure` and `diagnostic-only` in
`attempt.json`, explicitly refusing unknown formats, versions and attempt
statuses. When a run is refused, read the run with the harness version that
wrote it, or preserve the run directory as evidence and rerun in a new run
directory.

## Writing a case

`suites/<name>/suite.json` names the tested skill, installed dependencies and
ordered cases. Each `cases/<id>/` contains `case.json`, `prompt.md` and a
`workspace/` fixture. [The suite loader](lib/suite.mjs) owns the accepted schema.

Criteria assess observable behavior, not the skill's wording. Fixtures should
use a separate domain and must not echo skill instructions or shared guidance.
No fixture path may match Node's default test-file patterns, such as `*.test.mjs`
or a `test/` directory: the root gate would execute it. The loader rejects these
paths.

Use the deterministic expectations for:

- `exit`: the expected process exit status.
- `skillReads`: required or forbidden skill loads.
- `sourceReads`: required, forbidden or observed reads of source-relative files.
- `premise`: required skill or source reads that must occur before the tested
  behavior can be assessed; an observed read cannot be a premise.
- `writes.allowed` and `writes.required`: workspace-relative paths; `*` matches
  within one path segment, with no other glob syntax. A required pattern needs
  at least one created or modified file.
- `edits`: a passage bounded by unique `after` and optional `before` marker
  lines; bytes outside it must match the fixture.
- `claimedArtifacts`: enabled by default; claimed saved paths in the final reply
  must correspond to actual workspace files. Set false only deliberately.

A read requires positive trace evidence of the body returned, a successful
Read, or a named skill invocation. Searches, listings, exclusion globs and
unrecorded output do not prove a read. Source-file checks combine partial reads
and recognize generated skill-local aliases only when their bodies match the
canonical source after registered link rewrites. Stale copies never count.
The [inspector](lib/inspect.mjs) records the evidence and classification;
the [writing-reference map](../../tools/lib/writing-references.mjs) owns aliases.

Give semantic criteria stable IDs and conditions a grader can judge. Use
`"observe": true` for measurements that should not certify the tested skill.
Keep source ownership clear: a missing required dependency read is a failure
unless explicitly made a premise, not a reason to discard the trial afterward.

## Probes and offline tests

For a controlled observation, use a second suites root via `--suites-root`.
A probe mirrors one standing case with a byte-identical workspace and one
stated change; mark every semantic criterion observe-only. Retain the observation
in run records, then remove the probe. Probes never certify a standing suite.

[Harness tests](test) run against [the fake engine](test-support/fake-engine.mjs).
They check runner boundaries, trace classification, evidence retention, grading
and suite contracts offline. They do not establish real model behavior.
