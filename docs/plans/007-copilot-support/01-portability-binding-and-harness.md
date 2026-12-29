# Increment 1: portability, binding discovery and behavioral harness

Status: **Delivered**.
Depends only on base commit
`72c9eb4cddb975bcf53fb8531b410bad42a4a63e` and the settled baseline in
[00-copilot-support.md](00-copilot-support.md#operator-decisions) (macOS-only
verification, opt-in `copilot` with `standingEngines` kept as
`["claude", "codex"]`); requires none of the Increment 2 operator decisions and
does not depend on
[Plan 005: user participant defaults](../005-user-participant-defaults/PLAN.md).

Outcome enabled: repository binding classifies
[Copilot instruction and customization paths](00-copilot-support.md#verified-copilot-facts)
as instructions, maintained workflow guidance accurately reflects Copilot as a
host or worker engine under the existing companion and optional-effort launch
rules, [docs/installation.md](../../installation.md) discloses the interim
no-install boundary and Claude-hook hazard, and `node tests/skills/run.mjs`
accepts an opt-in `--engine copilot` adapter that gives later increments their
behavioral proof tool.

## Objective and observable behavior

1. **Copilot instruction and customization discovery in binding:**
   `bind-agent-workflow` classifies
   [Copilot instruction and customization paths](00-copilot-support.md#verified-copilot-facts)
   under `.github/` as `instructions`, preserving precedence for existing
   instruction rules while unmatched `.github/**` paths such as
   `.github/workflows/` remain `verification`.
2. **Engine-neutral workflow documentation:** Maintained workflow and peer
   documents no longer imply a closed three-engine set where Copilot already
   works through existing configuration, optional-effort launch checks and
   unmapped-host companion rules.
3. **Opt-in Copilot adapter in `tests/skills/`:** `tests/skills/run.mjs` accepts
   `--engine copilot`, launches `copilot` headlessly with pinned model and
   optional reasoning effort, isolates fixture runs from personal configuration
   and records the isolation actually in effect, normalizes JSONL traces for
   deterministic inspection, and leaves standing certification bars for `claude` and `codex`
   unchanged.

## Contract

### Binding discovery

- Extend `CANDIDATES` in [tools/lib/bind.mjs](../../../tools/lib/bind.mjs) under
  `instructions` for the
  [Copilot instruction and customization paths](00-copilot-support.md#verified-copilot-facts),
  placed **after** the existing instruction rules (`AGENTS.md`, `CLAUDE.md`,
  `GEMINI.md`) and **before** `['verification', /^\.github\/.+/]` because
  `discoverCandidates` uses first-match-wins:
  - `.github/copilot-instructions.md`
  - `.github/instructions/**` (covering `.github/instructions/**/*.instructions.md`)
  - `.github/copilot/**`, `.github/skills/**`, `.github/agents/**` and
    `.github/hooks/**`
- Treat `verification` as the fallback for `.github/**` paths that match no
  earlier rule (for example `.github/workflows/**` files other than a nested
  `AGENTS.md`, `CLAUDE.md` or `GEMINI.md`). Preserve existing candidate
  ordering, category names, manifest version (`1`) and ignore/exclusion rules.
- Update [workflow/BINDING.md](../../../workflow/BINDING.md) so the adoption
  non-mutation guarantee names `.github/copilot-instructions.md` alongside
  `AGENTS.md`, `CLAUDE.md` and `GEMINI.md`.

### Workflow and peer portability

- Preserve the delivered `72c9eb4` contracts in
  [tools/lib/config.mjs](../../../tools/lib/config.mjs),
  [workflow/ORCA.md](../../../workflow/ORCA.md#launch-settings) and
  [skills/peer-review/SKILL.md](../../../skills/peer-review/SKILL.md): arbitrary
  `agent` strings, optional `effort` (`null` launches without `--effort` and
  refuses configured efforts for models with `efforts: []`, including
  `effortsKnown: false`), and asking the operator when an unmapped host engine
  such as `copilot` has no explicit or configured companion choice.
- Update wording in [skills/peer-review/SKILL.md](../../../skills/peer-review/SKILL.md),
  [workflow/ORCA.md](../../../workflow/ORCA.md) and
  [workflow/REVIEW.md](../../../workflow/REVIEW.md) only where prose implies a
  closed engine list or omits `copilot` from host/worker examples, describing
  Copilot strictly as a host or worker engine under existing rules. Defer adding
  Copilot to [README.md](../../../README.md)'s installed-engines opening until
  Increment 2 provides a supported installation route. Add an interim notice in
  [docs/installation.md](../../installation.md) stating that Copilot has no
  supported installation route yet and that installing the current payload loads
  Claude Code's manifest and hooks. Leave bundled
  [defaults.yaml](../../../defaults.yaml) profiles and assignments unchanged.
- Do not add a Copilot plugin manifest, marketplace catalog or installer
  descriptor in this increment; those belong to Increment 2 after operator
  decisions 1–3 in [00-copilot-support.md](00-copilot-support.md#operator-decisions).
- Regenerate `plugins/peer` with `node tools/generate-plugin.mjs` so packaged
  copies of updated tools and documents stay byte-identical to authoring
  sources.

### Behavioral skill suite adapter (`tests/skills/`)

- Register a `copilot` engine adapter in
  [tests/skills/lib/engines.mjs](../../../tests/skills/lib/engines.mjs) (isolated
  in its own module under
  [code-placement](../../qualities/code-placement.md) and
  [object-design](../../qualities/object-design.md) rules) while keeping
  [tests/skills/lib/run.mjs](../../../tests/skills/lib/run.mjs) and
  [tests/skills/lib/inspect.mjs](../../../tests/skills/lib/inspect.mjs) driven by
  the registered engine set.
- **Settings validation and attestation:**
  - **Adapter-versus-CLI validation split:** the adapter validates `MODEL_ID`
    syntax, Copilot's documented `--reasoning-effort` vocabulary, and
    `effortlessModels` offline; Copilot CLI rejects unknown model IDs and
    per-model unsupported efforts at launch. Inherited refusal and
    mismatched/absent attestation rules in
    [tests/skills/lib/engines.mjs](../../../tests/skills/lib/engines.mjs),
    [tests/skills/lib/attempt.mjs](../../../tests/skills/lib/attempt.mjs) and
    [tests/skills/README.md](../../../tests/skills/README.md#verbosity-and-attestation)
    apply unchanged (an attested model mismatch classifies as
    `transport-failure`; unattested effort or verbosity remains `null`).
  - `model`: require a full Copilot model identifier under `MODEL_ID`, rejecting
    drifting aliases such as `auto` (profiles and runs use Copilot's catalog
    IDs, for example `claude-sonnet-5.5` or `gpt-6.1-terra`).
  - `effort`: optional (`effortOptional: true`, resolving omitted effort to
    `null` / `engine-default` so effortless Copilot models run without
    `--reasoning-effort`). When supplied, validate against Copilot's documented
    `--reasoning-effort` levels (`none`, `minimal`, `low`, `medium`, `high`,
    `xhigh`, `max`) and refuse efforts for any model declared in
    `effortlessModels`.
  - `verbosity`: omit by default (`engine-default`); reject `--verbosity` with
    an unsupported-setting diagnostic unless Copilot documents a verbosity
    option verified during implementation.
  - `sessionInstruction`: `copilot` receives no Codex session instruction
    (`applied: false` with an explicit reason).
- **Launch arguments and isolation:**
  - Invoke `copilot` in non-interactive mode with `-p <prompt>`,
    `--output-format json`, `--model <id>`,
    optional `--reasoning-effort <level>` (omitted when `effort` is `null`),
    `--no-auto-update`, `--no-ask-user`, `--no-custom-instructions`,
    `--disable-builtin-mcps`, `--disallow-temp-dir`, `--sync-session=off` (so
    synthetic prompts never sync to the operator's account history),
    `--add-dir <sourceRoot>` and explicit `--allow-tool` / `--deny-tool` rules
    (denying nested engine CLIs, out-of-scope mutations and commands that dump
    the environment; deny rules override allow rules).
  - **Environment seam.** The Copilot adapter declares the child environment
    its launch needs, such as a redirected `COPILOT_HOME`,
    `COPILOT_PLUGIN_DIR_ONLY=true` and hook disablement such as
    `disableAllHooks`. The shared attempt boundary in
    [tests/skills/lib/attempt.mjs](../../../tests/skills/lib/attempt.mjs)
    applies that environment to the subprocess on every attempt, including
    transport retries. Before this increment, adapters returned only argv,
    working directory and prompt placement, so this seam is part of the
    increment. The adapter writes the hook-disabling `settings.json` into
    that home before launch.
  - **Allow-listed child environment.** Instead of the runner's whole
    environment, the Copilot child receives only `PATH`, `HOME`, `USER`,
    `LOGNAME`, `SHELL`, `LANG`, `LC_*`, `TERM`, the attempt's temporary
    directories, the adapter's variables (including
    `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, so a login shell cannot add
    variables back) and any present GitHub token variable. Other credentials
    and every other `COPILOT_*` and `OTEL_*` variable never reach the child;
    `command.json` names the dropped variables without their values. The
    standing engines keep their inherited environment.
  - **Session state.** Each attempt keeps Copilot session state inside an
    attempt-owned `COPILOT_HOME`. Redirection keeps authentication, so no
    fallback is needed or implemented.
  - **Credentials.** When `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN`
    is present, the launch names each present variable in `--secret-env-vars`,
    which removes it from shell and MCP server environments. Copilot masks
    those values only in some output. The deny rules for `env` and `printenv`
    block only those commands: an allowed interpreter such as `node` can
    still read the child environment, so the allow-list, not the deny rules,
    keeps other credentials out. Retained live traces are checked for a
    sentinel secret value set for the run before they are promoted into
    review records.
  - **Trusted configuration from `--add-dir`.** `--add-dir` also loads the
    added directory's `.github/skills/` and `.github/agents/` as trusted
    configuration. A run must not load a source tree's `.github/skills/` or
    `.github/agents/` as configuration without recording that it did. When a
    source tree has either, the adapter grants its other top-level directories
    instead, narrowing again inside any granted directory that has its own,
    and records `addDirMode: narrowed`. A dry run plans the same grants from
    the selected directory or Git tree before the source is materialized, and
    the run refuses to launch if the materialized source would grant
    differently.
  - **Truthful record.** `command.json` records the isolation in effect, not an
    assumed default: whether `COPILOT_HOME` was redirected,
    `COPILOT_PLUGIN_DIR_ONLY`, hook disablement, whether and which fallback
    applied, and the names, never the values, of credential variables passed
    or protected. Before this increment it hard-coded `homeRedirected: false`
    for every engine.
  - **Certification and diagnostic runs.** An attempt can support a behavioral
    claim only when alternate personal skills, hooks and MCP inputs are
    isolated or neutralized and session state stays inside the attempt
    boundary. An attempt with unresolved interference or ambient session-state
    placement is diagnostic-only: retained and reported, but not evidence for
    skill behavior. The launch record states what was configured; after the
    run, and again on every reinspection, the adapter observes what held: the
    attempt's `settings.json` still disables hooks, session state stays under
    the attempt's `COPILOT_HOME`, no granted directory carries trusted
    configuration, and every skill the session recorded loading came from the
    workspace, the source or the attempt's home. A behavioral attempt that
    fails any of these gets status `diagnostic-only`, which reports keep apart
    and never count toward certification or retry.
  - Preserve fixture materialization in
    [tests/skills/lib/materialize.mjs](../../../tests/skills/lib/materialize.mjs),
    which links candidate skills into `.agents/skills/<name>` (a project skill
    scope Copilot reads natively) and excludes `.agents/` in fixture Git
    metadata.
- **Trace normalization and read evidence:**
  - Preserve raw `trace.jsonl` verbatim and parse `--output-format json` JSONL
    through
    [tests/skills/lib/trace-lines.mjs](../../../tests/skills/lib/trace-lines.mjs)
    into the shared normalized event model (`init`, `tool`, `command`,
    `file_change`, `message`, `result`, `error`, `denial`), extracting final
    reply text, tool inputs/outputs needed by `inspect.mjs`, and effective model
    and effort attestation where reported (`null` / unattested otherwise).
    Ignore compatible additive fields and events. Tie supported decoding to the
    observed Copilot CLI version documented in
    [tests/skills/README.md](../../../tests/skills/README.md).
  - Withhold behavioral credit at the Copilot adapter boundary (for example by
    returning no final reply, which
    [tests/skills/lib/attempt.mjs](../../../tests/skills/lib/attempt.mjs)
    classifies as `transport-failure`) when terminal framing is missing, tool
    calls and results cannot be correlated, or malformed, truncated or
    unsupported JSONL compromises required evidence, without altering existing
    engines' runner or inspector contracts.
  - Match read-completeness classification to what Copilot's trace actually
    emits (raw content vs metadata summary) and require candidate-resolved
    provenance for automatic Copilot candidate-body credit, extending the
    existing Antigravity path-resolution rule
    ([tests/skills/README.md](../../../tests/skills/README.md)) to Copilot read
    events including raw tool output and shell output matching the skill
    signature. Record candidate coverage as unverified when provenance cannot be
    established so partial, bounded, failed, foreign, escaping or unresolved
    reads never earn full-body credit, while preserving existing engines'
    contracts.
- **Preserved baselines:**
  - Keep `standingEngines` in
    [tests/skills/defaults.json](../../../tests/skills/defaults.json) as
    `["claude", "codex"]`; `copilot` stays opt-in via `--engine copilot`.
  - Preserve all existing `claude`, `codex` and `antigravity` adapter, runner
    and inspector contracts.

## Acceptance and verification criteria

Each criterion maps to named checks or supervised trials. Live trial traces,
the exact Copilot CLI version, candidate source identity and recorded
isolation belong in review evidence. The wording edits to shared skill and
workflow instructions only add Copilot as an example of existing rules; they
were established as behavior-preserving for Claude, Codex and Antigravity by
inspection, and change no selection, companion or effort behavior.

| Criterion | Named checks and trials |
| --- | --- |
| Binding classifies the Copilot instruction and customization paths and nested instruction files under `.github/` as `instructions`, keeps unmatched `.github/**` paths under `verification` and keeps ignored files excluded | `tools/test/bind-inspect.test.mjs` (`discovery classifies Copilot instruction and customization paths under instructions while keeping unmatched .github paths under verification`) and the existing `tools/test/bind-*.test.mjs` suites. |
| Copilot settings accept full catalog model IDs with an omitted or documented effort, refuse aliases such as `auto`, unknown efforts and `--verbosity`, and withhold the Codex session instruction | `tests/skills/test/engines.test.mjs` (`Copilot settings accept full catalog model ids with an optional documented effort and refuse aliases, unknown efforts and verbosity`). |
| A Copilot launch-time refusal of an unknown model or an unsupported effort, and a mismatched model attestation, are retained transport failures; an absent attestation stays `null` | `tests/skills/test/run.test.mjs` (`Copilot launch-time refusals and a mismatched model attestation are transport failures; an absent attestation stays null`). |
| Copilot argv carries the isolation flags, `--sync-session=off`, the permission rules and `--add-dir` grants narrowed (recursively) for a source tree with trusted configuration, names each present token variable in `--secret-env-vars` without its value, and passes the prompt as text; a fresh dry run previews the grants the run launches across directory (`node_modules`, symlinks into excluded or external targets) and Git-tree (tracked `node_modules`, in-tree, absolute and dangling symlinks, gitlink) sources, treating any relative trusted-configuration link that climbs above the source root as configuration present (narrowing in both previews and at launch even when the target may be absent, while keeping in-source dangling links absent), following absolute symlinks and any later `..` on the host filesystem as launch does, matching trusted-configuration components, in-source link targets and the `.git` and `.github` grant exclusions ASCII case-insensitively on every host in both previews and at launch (without Unicode case folding or normalization), pruning revisited symlink states at equal or higher hop counts within the 40-hop per-path limit while capping total lookup steps (component lookups and examined matching entries) per check at 4,096 and treating trusted configuration as present to narrow grants if that overall limit stops traversal with entries or branches unexplored, via an engine-neutral `sourcePlan`, which the runner compares again before each cell launches | `tests/skills/test/engines.test.mjs` (`Copilot launch builds isolated headless argv, protects present token vars without leaking values, and narrows --add-dir when sourceRoot has .github skills or agents`; `Copilot narrows --add-dir again inside any granted directory that carries trusted configuration`; `Copilot command converts a Buffer prompt to a UTF-8 string in argv`; `Copilot command() exposes engine-neutral sourcePlan separate from diagnostic isolation`); `tests/skills/test/run.test.mjs` (`a fresh Copilot dry run plans the same narrowed grants the materialized source receives`; `a fresh Copilot dry run and execution agree on --source-dir with .github/skills and node_modules, and --source-tree with a symlink and gitlink`; `a fresh Copilot --source-tree run plans the grants its materialized source yields for tracked node_modules, a linked .github and a dangling .github/skills link`; `a --source-dir dry run never follows a symlink into node_modules or .git or a relative symlink out of the source, and launches with the grants it previewed`; `directory preview and pinned Git-tree preview agree with launch on absolute symlinks and parent segments through directory links`; `directory preview, Git-tree preview, and launch agree on fixed ASCII case variants for trusted configuration, link targets, and .GitHub exclusion`; `directory preview, Git-tree preview, and launch treat a relative trusted-configuration link escaping the source as present and narrow alike, while a dangling in-source link stays absent`; `listDirs lists only real child directories of an exact real directory, never through a link, alike in directory preview, materialized directory and Git-tree modes`; `narrowed sourceGrants reads each visited directory once per lister instance on a wide source while fresh listers observe later changes`; `case-folded trusted-configuration lookup in a Git tree finishes promptly on link cycles and growing paths, narrowing when its overall work limit leaves paths unchecked, while real and multi-hop variants resolve`; `case-folded lookup in a Git tree reads every link target in one batched Git call and charges each examined matching entry against its overall work limit`; `runAttempt refuses a cell whose planned source plan differs from the materialized source, before creating its attempt directory`; `executeRun stops before creating the next attempt directory when a Copilot attempt adds .github configuration to source/`; `Copilot command.json serializes a Buffer prompt as a UTF-8 string rather than a byte array`). |
| The attempt boundary applies the adapter's child environment on first attempts and retries, enforces `GIT_*` stripping and temp-directory invariants after merging `adapterEnv` in both inheritance modes, limits the Copilot child to the allow-listed variables with login-shell loading disabled, writes hook disablement before launch, and records the isolation in effect and variable names only in `command.json`, leaving other engines' environment and fields unchanged | `tests/skills/test/run.test.mjs` (`the attempt boundary applies the Copilot child environment on first attempts and retries and records truthful nonsecret isolation`; `a Copilot attempt launches with an allow-listed child environment and records only the dropped variable names`; `non-allowlist adapterEnv cannot override runner GIT_* stripping or TMPDIR/TMP/TEMP invariants`). |
| An attempt whose observed isolation fails (hook setting missing or changed, `copilot-home` or `settings.json` escaping the attempt boundary, missing/empty/malformed/unreadable/linked/escaping, partially lost or post-run-deleted session state, missing/mismatched/unsafe traced `sessionId`, missing/conflicting `session.start` identity or a session-log record with missing, `null`, empty or non-string `type`, a loaded skill from outside the attempt including workspace symlinks, a non-built-in/path-bearing built-in record, an `--add-dir` flag missing its operand or naming a missing/unreadable/non-directory path parsed in option positions only, or a granted directory carrying trusted `.github` configuration literally, as an ASCII case variant or through a relative link escaping it even when the target is missing; Copilot's `.session-operation-locks` directory is excluded only when it is real, unlinked, confined, distinct from the traced session and free of `events.jsonl`) is `diagnostic-only` after the run and on reinspection under `observedIsolation`: retained with its verdict, reported and counted apart from behavioral attempts in the CLI launch summary, and never certified or retried | `tests/skills/test/run.test.mjs` (`Copilot attempts whose observed isolation fails are diagnostic-only: retained, reported apart, never certified or retried`; `Copilot observeIsolation fails closed when session-state is missing, empty, malformed, unreadable, escaping, partially lost, or deleted before reinspection`; `Copilot observeIsolation rejects a workspace symlink resolving to a personal skill outside the attempt`; `Copilot observeIsolation exempts built-in skills only when name is built-in, source is builtin, and path is absent`; `Copilot persists observed isolation under observedIsolation in attempt.json and inspection.json while command.json keeps isolation`; `Copilot observed isolation requires the traced session log: a surviving sibling never stands in for a missing, mismatched or unsafe sessionId`; `Copilot observeIsolation anchors copilot-home inside attemptDir and settings.json inside copilot-home`; `Copilot observeIsolation excludes a confined real .session-operation-locks directory on launch and reinspection while rejecting linked, escaping, or events-bearing locks`; `Copilot observed isolation requires the traced session's own log: linked, copied, missing-start and mismatched logs are diagnostic-only`; `Copilot reinspection is diagnostic-only when a granted directory carries trusted .github configuration, literally, as an ASCII case variant or through an escaping relative link with a missing target`; `Copilot executeRun is diagnostic-only when trusted .github configuration appears inside a real granted source directory (unnarrowed or narrowed child), literally, as an ASCII case variant or through an escaping relative link with a missing target`; `a Copilot session log record whose type is missing, null, empty or not a string makes the attempt diagnostic-only at launch and reinspection, while an unknown non-empty type stays eligible`; `the CLI counts a diagnostic-only launch apart from behavioral results, without a retry hint or failure exit`); `tests/skills/test/engines.test.mjs` (`Copilot observeIsolation requires a complete launch isolation record and checks every --add-dir grant in argv, cross-checking any recorded addDirGrants`; `Copilot observeIsolation reads grants only in option positions: a flag-shaped -p prompt stays opaque, and an --add-dir missing its operand is refused while the following grant is still inspected`; `Copilot observeIsolation requires each --add-dir grant to be an existing readable directory (following links) while allowing empty grant lists`). |
| Copilot JSONL normalizes tools, searches, commands, edits, denials, errors and additive fields with model and effort attestation, decodes raw `trace.jsonl` bytes strictly as UTF-8 (`acceptsTraceBytes`, preserving valid literal `U+FFFD` while treating invalid bytes as a transport failure without partial parsing or `final.txt`), and withholds behavioral credit without throwing for missing terminal framing, non-object or malformed lines, missing/`null`/empty/non-string event `type` (while ignoring unknown non-empty string types), malformed or mismatched `toolRequests`, uncorrelated, repeated or requested-but-unrun tool calls, events after the closing result and mistyped known fields (deriving `bounded` from raw `view_range` before omitting mistyped consumed arguments and non-string `file_path`) | `tests/skills/test/engines.test.mjs` (`Copilot JSONL traces normalize tools, commands, edits, denials, errors, additive fields and model/effort attestation`; `Copilot rg search calls normalize to Grep with their paths, glob and pattern`; `Copilot withholds behavioral credit when terminal framing is missing, JSONL is malformed/non-object, or tool calls are uncorrelated`; `Copilot withholds behavioral credit for post-result events, duplicate toolCallIds, unexecuted toolRequests, and mistyped critical fields`; `Copilot withholds behavioral credit for malformed toolRequests entries and request-to-start tool mismatches`; `Copilot emits integrity errors for mistyped nested consumed fields while ignoring absent, null and additive fields`; `Copilot flags mistyped consumed tool and session.error fields without throwing, derives bounded before filtering, and preserves valid and unknown fields`; `Copilot events() records an integrity error for missing, null, empty, or non-string event type while skipping unknown nonempty string types`); `tests/skills/test/run.test.mjs` (`a Copilot trace with mistyped consumed tool arguments or session.error fields is retained as a transport failure rather than aborting the run`; `Copilot traces are decoded strictly from raw bytes at launch and reinspection: invalid UTF-8 is a transport failure with no final reply, while a literal U+FFFD stays a reply`). |
| Copilot raw and shell reads earn skill and source body credit only through candidate-resolved paths whose output matches the full candidate file and agrees with `source-manifest.json`: a command must be one successful simple command (strict `-c` wrapper unwrapping, no outer operators, unescaped `$` or backtick expansion outside single quotes, unquoted glob or brace syntax, leading unquoted `~`, trailing lone backslashes, backslash-newline continuations outside single quotes, unquoted redirections, leading assignments or command wrappers) invoking bare `cat` (display-only flags) or safe print-only `sed` whose every file operand resolves solely to the candidate; a same-named foreign copy, a range, a truncated or partial output, a failed, compound or other-verb command and combined excerpts earn none; paths with spaces or significant edge whitespace resolve; `planRun` on existing runs (dry runs included), `retryCell` (before cooldown or directory creation), `reinspectRun` and `buildReport` enforce the shared source-snapshot verifier against `source/` and `source-manifest.json` (file bytes and link targets, plus the real-directory layout recorded as `run.json` `source.directoriesDigest` for runs that have one, so an empty `.github/skills` that changes Copilot grants or a removed empty directory is refused with preserve-and-rerun guidance only; file modes are not compared), and `executeRun` and `retryCell` repeat that check after every launched attempt across all four engines, stopping immediately with preserve-and-rerun-only guidance naming the attempt while keeping raw records readable (restoring altered files from the `run.json` origin, `source.tree` in `source.repo` or an unchanged `source.dir`, is sound only for known post-run changes after every launching command finished without a source-change stop; changes made and undone within one attempt and mode changes remain undetected); Copilot `Skill` calls count only when they succeed and name the skill exactly; legacy Claude reads and invocations keep their contract | `tests/skills/test/copilot-read-evidence.test.mjs` (`Copilot earns skill-body credit only for a candidate-resolved read whose output shows the body; a same-name foreign copy never does`; `Copilot earns source-file body credit only for candidate-resolved reads; a foreign copy of a source file does not`; `Copilot normalized reads and shell commands name a pending candidate-path check, not a verified provenance`; `Copilot raw reads earn body credit only for the whole candidate file; ranges, sparse anchors, disjoint excerpts and middle truncation do not`; `Copilot shell reads earn body credit only for a single zero-exit candidate read command; failed, compound/mixed, and split foreign excerpts do not`; `Copilot candidate-path shell reads earn body credit only when the output is the whole file; head-only and first/last-line excerpts do not`; `Copilot candidate-path shell attribution rejects outer compound wrappers, trailing wrapper arguments, unclosed quotes and command substitution`; `Copilot candidate-path shell attribution rejects unquoted redirections while keeping quoted angle brackets literal`; `Copilot candidate-path shell reads credit only bare cat and print-only sed whose every file operand is the candidate`; `Copilot candidate-path shell attribution withholds credit from operands subject to shell expansion while quoted and escaped literals keep it`; `Copilot structured view paths keep significant leading and trailing whitespace`; `Copilot Skill calls set invoked only on successful completion with exact skill identity; failed, denied, and overlapping names do not`); `tests/skills/test/run.test.mjs` (`launch inspection refuses body credit with source-drift when a compared candidate file disagrees with source-manifest.json`; `launch inspection fails closed with source-drift on invalid source-manifest.json or in-source symlink target drift and surfaces source drift in check details`; `launch inspection retains attempt and records source-drift when a compared skill or source file is replaced by a directory`; `launch inspection fails closed with source-drift on digest-preserving malformed source-manifest.json entries`; `launch inspection fails closed with source-drift when two manifest entries are folded into one NUL-bearing key with the same digest`; `resume, dry run and retry refuse a changed, missing or unmanifested source snapshot before any wait or directory creation`; `executeRun and retryCell stop with preserve-and-rerun only when an attempt alters source/, and buildReport refuses altered or missing source snapshots`; `executeRun stops when an empty .github/skills changes Copilot grants without changing files`; `resume, retry, reinspect and report refuse a run whose source lost an empty directory, while an unchanged copy proceeds`); `tests/skills/test/source-aliases.test.mjs` (`manifest verification follows each read: an unused alias added after materialization leaves a verified canonical read credited`; `manifest verification walks directory symlinks and rejects a regular file replaced by a same-content symlink`; `manifest verification preserves parent segments through absolute directory links (jump/..) and hashes the real opened file`; `legacy chunked outputs withhold combined credit when chunks come from drifted files or a drifted alias`; `a mixed legacy shell read credits only verified forms and still records source-drift for a drifted alias`; `a drifted read still records source-drift and surfaces it in check details after 20 prior observations`; `manifest verification hashes each compared source file once per inspection and again on the next one`); `tests/skills/test/reinspect.test.mjs` (`reinspectRun refuses a run directory whose materialized source was altered after creation`; `reinspectRun refuses a missing source/, missing or invalid source-manifest.json, or altered suite/source snapshot with accurate recovery guidance`; `loadSourceManifest and reinspectRun reject digest-preserving malformed manifest entries`; `loadSourceManifest refuses keys and link text no filesystem can produce, including NUL encodings that reproduce a valid digest`; `reinspectRun refuses a missing, unparsable or invalid suite snapshot with its cause and the preserve-and-rerun recovery`) and the existing `tests/skills/test/*.test.mjs`. |
| Run records stay at format version `1` (`run-format.mjs` owns format, version, recovery text and validation with preserved exports), remain compatible with earlier v1 runs (a run without `source.directoriesDigest` keeps file-only source checks, while a present digest that does not match, `null` included, is refused), explicitly refuse unknown formats, versions, attempt statuses, repeated `run.json` members and malformed `run.json`/`attempt.json` JSON with located errors and recovery; reinspection archives both earlier records under one shared collision-safe ordinal, replaces each file via an exclusively created unique sibling without deleting unowned files on `EEXIST`, counts refused attempts apart from reinspected totals, and `buildReport` refuses torn `attempt.json`/`inspection.json` pairs (including `inspectedAt`-only mismatches) with a POSIX single-quoted recovery command (accepting that a status-only tear under a repeated clock with every compared field equal is not detected) | `tests/skills/test/run.test.mjs` (`run records stay at format version 1: an earlier v1 run still plans, reports, reinspects and retries, while an unknown format, another version or an unknown attempt status is refused`; `an unknown status on a retained retry is refused with its attempt.json path and the recovery at plan, report, reinspect and retry, before anything is written, while valid siblings still reinspect`; `resolveRunDir refuses literal and escape-equivalent repeated format and version members in run.json across plan, report, reinspect and retry`; `run-format.mjs owns run format policy, common.mjs omits RUN_RECOVERY, and run.mjs and attempt.mjs preserve exports`; `resolveRunDir and readAttempt report located JSON parse errors with cause and preserve-and-rerun recovery`; `the CLI inspect summary counts a refused attempt as not reinspected rather than reinspected`); `tests/skills/test/reinspect.test.mjs` (`reinspection archives under one shared ordinal above both maxima and buildReport refuses torn attempt/inspection pairs with recovery while preserving controls`; `reinspection replaces each record through a temporary file and removes it when a write fails, leaving the active pair untouched and recoverable`; `buildReport refuses a real-clock torn pair whose attempt.json and inspection.json differ only in inspectedAt`; `assertCoherentPair POSIX single-quotes spaced and apostrophe-bearing run directories so the recovery command runs in /bin/sh`; `replaceJson creates a unique sibling exclusively and leaves a pre-existing file untouched on EEXIST collision`). |
| A live harness run parses real Copilot JSONL, loads `.agents/skills/`, inspects reads and invocations, records launch `isolation` and post-run `observedIsolation`, and keeps a sentinel secret out of every retained file under [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) | Supervised `node tests/skills/run.mjs run --suite clarify-artifact --engine copilot --model claude-sonnet-5.5 --effort low --replicates 1 --case audience-unsettled --source-tree <pinned snapshot> --run-dir <external dir>` with Copilot CLI `1.0.117`, macOS Keychain authentication under the allow-listed child environment (`COPILOT_DISABLE_LOGIN_SHELL_ENV=1`), `observedIsolation` in `attempt.json`/`inspection.json`, an injected unrelated sentinel variable and a scan of all retained files. The retained run was pinned to an earlier snapshot and judged by classifier `14`; a digest-checked read-only offline replay of that retained live attempt through the candidate's `events()` and `observeIsolation()` (including its real `.session-operation-locks` directory) confirmed `certificationEligible: true` with zero reasons, while the candidate's classifier `18`, lock-directory guards and `source-manifest.json`/source-digest refusals are covered by the offline tests above. |
| Copilot activates `bind-agent-workflow` from a natural-language binding request without naming it, does not activate it for a neutral neighboring request, stops without guessing or dispatching a companion on a neutral unmapped-host peer-review prompt (narrowed to what a headless `--no-ask-user` isolated run with Orca unreachable can observe), and executes cleanly when launched with `effort: null` on a catalog-effortless model | Supervised Git-root disposable-workspace trials pinned to the pre-plan-edit implementation snapshot (exact tree IDs in retained run evidence) under the adapter's `command()`, `prepareAttempt()` and allow-listed environment recipe (`gpt-6.1-terra` with `effort: null`, omitting `--reasoning-effort`, for the neutral unmapped-host peer-review trial; headless `--no-ask-user` and denied `orca` leave Orca and participant configuration unreachable, so the stop reflects both that missing runtime and the missing companion choice), carried forward under [AW-RA3](../../qualities/repo-automation.md#aw-ra3) because subsequent harness hardening changed no Copilot launch flags, environment keys, skill files or workflow documents. Live Orca worker-launch `--effort` omission rests on unchanged [workflow/ORCA.md](../../../workflow/ORCA.md#launch-settings) and prior Orca evidence rather than a live Orca dispatch inside the isolated trial workspace. |
| Generated payload and offline repository gates stay synchronized | `node tools/generate-plugin.mjs --check`, `node tools/verify.mjs` (0 errors, 0 warnings) and `node devops/scripts/evidence.mjs capture` on the staged candidate. |

## Settled probe findings

Focused live probes with GitHub Copilot CLI `1.0.117` on macOS settled the five
land-blocking uncertainties; [tests/skills/README.md](../../../tests/skills/README.md)
documents the resulting harness rules.

1. **JSONL trace schema and attestation.** `copilot -p … --output-format json`
   emits one JSON object per line with `type` and `data`, ending in
   `{"type":"result","exitCode":…}`. `session.start` reports `selectedModel`,
   `reasoningEffort` and `copilotVersion`; `tool.execution_start` and
   `tool.execution_complete` carry `toolCallId`, `toolName`, `arguments`,
   `success`, `result.content`, `shellExecution.exitCode`, `fileEdits` and
   `error.code` (`denied` for a refused tool); `assistant.message` carries
   `content`, `model` and `toolRequests`. Observed tools are `view`, `edit`,
   `create`, `glob`, `rg`, `bash` and `skill`; a `skill` result only confirms
   loading. `session.start` repeats the requested model even for an
   unavailable one, so only `assistant.message` attests the model; its
   `reasoningEffort` is the engine default (`medium` observed) when no effort
   is passed.
2. **Headless permissions and workspace skill trust.** `-p` mode reads
   `.agents/skills/` links without `--trust-folder`. `--allow-tool=read`,
   `--allow-tool=write` and `--allow-tool=shell(<command>:*)` run without
   prompts, and `--deny-tool=shell(env)` refuses the call with `denied`.
   `--add-dir <dir>` loads `<dir>/.github/skills/`; granting only other
   top-level directories prevents that. A workspace that is not a Git
   repository lets Copilot discover personal `~/.agents/skills` as a parent
   project folder; the harness's Git-rooted workspaces do not.
3. **Authentication under `COPILOT_HOME` isolation.** An attempt-owned
   `COPILOT_HOME` with `settings.json` setting `disableAllHooks`, plus
   `COPILOT_PLUGIN_DIR_ONLY=true`, keeps macOS Keychain authentication, loads
   no personal skills, hooks or MCP servers, and keeps session state under that
   home. No fallback is needed, so live runs meet the certification isolation
   conditions. `--secret-env-vars` accepts the variable names as a separate
   comma-joined argument. Three built-in CLI skills (`customize-cloud-agent`,
   `github-pr-media`, `pr-stack`) load in every session; they ship with the
   CLI and are recorded, not treated as personal configuration.
4. **Read-evidence completeness.** `view` returns the file's raw text in
   `result.content`, or only the requested lines when given `view_range`, so
   body credit requires candidate-resolved provenance and output showing the
   whole file.
5. **Model and effort admission.** An unknown model fails loudly
   (`session.error`, exit 1), and so does an unsupported effort on an
   effort-capable model (stderr refusal, exit 1). `--reasoning-effort medium`
   on models the Orca catalog lists without efforts (`claude-haiku-5.5`,
   `gpt-6.1-terra`) is accepted and attested, so the adapter declares no
   `effortlessModels`.

Supervised live trials on macOS (Copilot CLI `1.0.117`, macOS Keychain
authentication under the allow-listed child environment with
`COPILOT_DISABLE_LOGIN_SHELL_ENV=1`) confirmed the harness and skill
boundaries (exact pinned tree IDs are preserved in retained run evidence). The
harness run (`--source-tree`, pinned to an earlier implementation snapshot
and judged by classifier `14`) confirmed `behavioral` execution with
`claude-sonnet-5.5` and `low` attested, launch-configured `isolation` in
`command.json` and post-run `observedIsolation` in `attempt.json` and
`inspection.json` both passing (`certificationEligible: true`,
`sessionEventsObserved: true`), UTF-8 string prompt serialization, dropped
variable names recorded without values and zero sentinel hits across all
scanned files (one replicate, not a certification claim). Its deterministic
verdict was `premise-not-met`: `write-for-humans` was invoked through
`Skill`, but the `clarify-artifact` premise was unmet, `writes.allowed`
failed on `docs/water-supply.md` and no candidate file body was read, so the
run exercised no `source-manifest.json` verification. A digest-checked
read-only offline replay of that retained live attempt (including its real
`session-state/.session-operation-locks/` directory) through the candidate's
`events()` and `observeIsolation()` confirmed `certificationEligible: true`
with zero `ineligibleReasons` and `sessionEventsObserved: true`, alongside the
offline lock-directory fixture in `tests/skills/test/run.test.mjs`. The
candidate's classifier is `18`; per-file `source-manifest.json` body-drift
refusal and the `reinspectRun` source-digest and manifest refusals rest on the
offline tests in `tests/skills/test/run.test.mjs` and
`tests/skills/test/reinspect.test.mjs`. Earlier supervised trials pinned to the pre-plan-edit
implementation snapshot under the adapter's `command()` and isolation recipe in
Git-root disposable workspaces carry forward under
[AW-RA3](../../qualities/repo-automation.md#aw-ra3) because subsequent harness
hardening changed no Copilot launch flags, environment keys, skill files or
workflow documents: a natural-language binding request activated
`bind-agent-workflow`, ran `node .../tools/bind.mjs inspect` (confirming `node`
and `git` resolution under `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`) and changed no
files; a neutral neighboring request activated no skill; and a neutral
unmapped-host `peer-review` request launched on `gpt-6.1-terra` with
`effort: null` (`--reasoning-effort` omitted) ran cleanly (`gpt-6.1-terra`
attested, engine-default `medium` reported in `session.start`), loaded
`peer-review`, `write-for-agents` and `write-for-humans` from the candidate
links and stopped without guessing or launching a companion. Because the
isolated headless `--no-ask-user` run also left Orca and participant
configuration unreachable, that stop reflects both the inaccessible Orca runtime
and the unmapped host's missing companion choice or defaults, and does not
separately prove an interactive ask-before-dispatch prompt with Orca present.
Live Orca worker-launch `--effort`
omission rests on unchanged
[workflow/ORCA.md](../../../workflow/ORCA.md#launch-settings) and prior Orca
evidence rather than a live Orca launch inside the isolated disposable
workspace.

## Exit criteria

1. `tools/lib/bind.mjs`, `workflow/BINDING.md`, affected workflow/peer docs,
   `docs/installation.md` (interim notice), `tests/skills/` Copilot adapter,
   `tests/skills/README.md` and generated `plugins/peer` are updated and
   synchronized.
2. Offline unit and fake-engine tests cover every deterministic criterion above,
   and `node tools/verify.mjs` passes with zero errors, warnings or house-lint
   findings.
3. Supervised live Copilot trials that meet the certification isolation
   conditions above retain traces, exact `copilot` CLI version, candidate
   source identity, recorded isolation and observed limits for the harness
   run, skill activation and neutral exclusion, and unmapped-host /
   optional-effort boundaries.
4. This document's **Acceptance and verification intent** is finalized into
   **Acceptance and verification criteria** mapped to named checks, its
   land-blocking uncertainties are updated with observed findings, and
   [00-copilot-support.md](00-copilot-support.md) is updated in the same landing
   commit.

Proposed landing commit subject:
`feat(copilot): add binding discovery, workflow portability and test harness adapter`
