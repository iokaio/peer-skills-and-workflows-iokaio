# Plan: GitHub Copilot CLI support

Increments 1 and 2 are **Delivered**.
[Increment 3](03-copilot-succession.md) is **In progress**.
The [operator decisions](#operator-decisions) defined the installation routes for Increment 2.
This plan supplies no execution release.

## Objective and scope

Make this repository's sixteen skills, binding tooling, native plugin package,
linked installation, behavioral skill suites and context succession usable from
**GitHub Copilot CLI** (`copilot`), under the engine identifier `copilot` that
matches Orca's `--agent copilot`. Claude Code, Codex and Antigravity behavior
and invariants stay unchanged.

Copilot is a model router as well as an engine: one `copilot` installation
offers Claude, GPT, Gemini and other models under Copilot's own model
identifiers. Peer companions, plan-coordinator workers and the behavioral
harness therefore gain models that are otherwise unavailable locally, while
the engine that loads skills, runs tools and writes session state is Copilot.

- **In scope:** Copilot CLI on macOS as the initial verified surface: peer
  skills and paired-RP selection with a Copilot host or companion, supervised
  workers launched with `--agent copilot`, binding discovery of Copilot
  instruction and customization paths, an opt-in `copilot` adapter in the behavioral harness,
  a Copilot-native plugin route and linked installation, and `successor`
  observation, capture, reminders and Orca transfer for Copilot root sessions.
- **Excluded:** Copilot in VS Code and other IDEs (Copilot Chat), the Copilot
  coding agent on GitHub.com, and the Copilot App (`copilot app`). They are
  separate surfaces with their own skill, hook and session contracts; none is
  claimed unless later verified natively.
- **Excluded:** native Windows and Linux verification of the Copilot CLI,
  consistent with [Plan 006: Antigravity support](../006-antigravity-support/00-antigravity-support.md).
  The installation guide marks those surfaces unverified.
- **Excluded:** VS Code prompt files (`.github/prompts/*.prompt.md`). Copilot
  CLI does not read them; skills are its reusable-prompt mechanism.

## Starting point

### Delivered foundations at the base commit

The engine-neutral work of Plans 005 and 006 already covers much of what a new
engine needs, so this plan adds Copilot rather than restructuring:

- Worker configuration accepts any `agent` string and an optional `effort`
  ([tools/lib/config.mjs](../../../tools/lib/config.mjs)). The
  [launch-settings rule](../../../workflow/ORCA.md#launch-settings) checks each
  `(model, effort)` against Orca's live catalog, refuses an effort for a model
  that lists none, and launches `effort: null` without `--effort`.
- The [peer companion rule](../../../skills/peer-review/SKILL.md) asks the
  operator for a companion when a host engine other than Claude or Codex has no
  explicit or configured choice, so a Copilot host never guesses. User
  participant defaults from
  [Plan 005: user participant defaults](../005-user-participant-defaults/PLAN.md)
  are not yet implemented.
- Engine registries are open to new members: harness adapters in
  [tests/skills/lib/engines.mjs](../../../tests/skills/lib/engines.mjs)
  (including `effortOptional` and `effortlessModels`), installer descriptors in
  [tools/lib/install-engines.mjs](../../../tools/lib/install-engines.mjs)
  (including `hasSupportHooks: false` with an `unsupportedHookNote`), and
  succession engines in [tools/lib/succession.mjs](../../../tools/lib/succession.mjs).
- The linked installer already populates the shared personal scope
  `~/.agents/skills` for Codex and Antigravity.

### Verified Copilot facts

Baseline Copilot CLI (`1.0.117`) and Orca (`1.4.295`) surfaces on macOS x64:

- **Orca catalog.** `orca agent installed` lists `copilot`, and
  `orca orchestration worker-start` accepts `--agent copilot` with `--model`
  and `--effort`. `orca agent models --agent copilot` lists 17 models; only
  `claude-sonnet-5.5` advertises efforts (`low` to `max`). The others,
  including `auto`, report no efforts, so they launch only with `effort: null`.
  Copilot model identifiers differ from provider identifiers (for example
  `claude-sonnet-5.5`), and profiles must use Copilot's.
- **Headless operation.** `copilot -p <prompt>` runs non-interactively with
  `--model`, `--reasoning-effort` (`none`, `minimal`, `low`, `medium`, `high`,
  `xhigh`, `max`, depending on the model) and `--output-format json` (JSONL).
  Tool access is set with `--allow-tool`, `--deny-tool` (deny wins over every
  allow), `--available-tools`, `--add-dir` and `--trust-folder`; personal and
  repository configuration can be reduced with `COPILOT_HOME`,
  `COPILOT_PLUGIN_DIR_ONLY`, `--no-custom-instructions` and
  `--disable-builtin-mcps`.
- **Skill discovery.** Copilot reads project skills from `.github/skills/`,
  `.agents/skills/` and `.claude/skills/`. Its default personal search
  includes `~/.copilot/skills` and `~/.agents/skills`, so it can see links
  created for Codex or Antigravity. With a separate absolute
  `COPILOT_HOME`, `1.0.117` uses `$COPILOT_HOME/skills` and does not read
  `~/.agents/skills`. Explicitly setting `COPILOT_HOME` to `~/.copilot`
  remains untested natively. Check the effective provider with
  `copilot skill list --json` when names collide.
- **Instruction and customization paths.** Copilot reads instructions from
  `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.claude/rules/`,
  `.github/copilot-instructions.md` and
  `.github/instructions/**/*.instructions.md`. It reads repository settings
  from `.github/copilot/settings.json` and `settings.local.json`
  (`copilot help config`), and `--add-dir` loads a directory's
  `.github/skills/` and `.github/agents/` as trusted configuration
  (`copilot --help`). Repository hooks live in `.github/hooks/` (below). This
  plan calls the Copilot-specific `.github/` members of this set,
  `copilot-instructions.md`, `instructions/`, `copilot/`, `skills/`, `agents/`
  and `hooks/`, the **Copilot instruction and customization paths**. Before
  Increment 1, binding discovery in
  [tools/lib/bind.mjs](../../../tools/lib/bind.mjs) filed every `.github/`
  path that no earlier instruction rule matched under `verification`;
  Increment 1 files these paths under `instructions`.
- **Plugin manifests.** Loading `plugins/peer` with `--plugin-dir` reads
  `.plugin/plugin.json` first, then `.github/plugin/plugin.json`, then
  `.claude-plugin/plugin.json`; `.antigravity-plugin/` and `.codex-plugin/`
  are ignored. The marketplace route provides all sixteen skills.
- **Marketplace catalogs.** `copilot plugin marketplace add` **rejects** the
  current archive-backed [.claude-plugin/archive-reference.json](../../../.claude-plugin/archive-reference.json)
  (`plugins.0.source: Invalid input`). It accepts a catalog in `.github/plugin/`,
  `.plugin/` or `.claude-plugin/` whose source is a relative path such as
  `./plugins/peer`, and a `.github/plugin/` or `.plugin/` catalog takes
  precedence over `.claude-plugin/` in the same repository. No pinned-archive
  (`url` plus `sha256`) source form was found.
- **Plugin updates.** `copilot plugin marketplace update` re-fetches a catalog
  without changing an installed plugin; `copilot plugin update` installs the
  catalog's current source. A failed update leaves the installed copy active.
  Copilot's command-line auto-update can replace the CLI during a session.
  Disable it (`--no-auto-update`, `COPILOT_AUTO_UPDATE=false`) for
  reproducible checks.
- **Hooks.** User hooks live in `$COPILOT_HOME/hooks/*.json`, one file per
  owner (Orca installs its own there); repository hooks live in
  `.github/hooks/` and run only in trusted folders. Copilot events include
  `sessionStart`, `userPromptSubmitted` and `agentStop`. Hooks registered under
  Claude Code event names (`SessionStart`, `UserPromptSubmit`, `Stop`) run on
  the matching Copilot events with Claude Code's field names, and plugin hooks
  receive `CLAUDE_PLUGIN_ROOT` as well as `COPILOT_PLUGIN_ROOT`.
- **Sessions.** Each local session is
  `$COPILOT_HOME/session-state/<session-id>/` with an `events.jsonl` event log,
  `workspace.yaml` and `checkpoints/`; compaction saves a checkpoint. Shell
  commands receive `COPILOT_AGENT_SESSION_ID`. Each submitted prompt writes one
  `user.message`, with the typed text separate from the text sent to the model,
  and each model step writes one `assistant.turn_start`
  ([Copilot runtime behavior](03-copilot-succession.md#copilot-runtime-behavior)).

### Hook isolation

Before Increment 2, Copilot fell back to `.claude-plugin/plugin.json` and
loaded the Claude Code hook file, which would run
`successor.mjs hook --engine claude` on its own sessions. The payload now
carries `.github/plugin/plugin.json`, which Copilot selects first. In
Increment 2, that manifest declared an empty `hooks/copilot.json`, because
Copilot otherwise also reads the payload's root `hooks.json` (which belongs to
Antigravity and is rejected only when its shape differs from Copilot's;
[Increment 2 evidence](02-native-plugin-catalog-and-linked-installer.md#delivered-evidence)).
Increment 3 replaces that empty file with Peer's active Copilot hook
definitions (`sessionStart`, `userPromptSubmitted` and `agentStop`) while
keeping the explicit manifest declaration.

## Governing constraints

- **Engine identity:** use `copilot` everywhere an engine is named: worker
  profiles, harness `--engine`, installer `--engine` and succession `--engine`.
- **Preserve other engines:** Claude Code keeps its archive-backed catalog and
  `.claude-plugin/` manifest and hooks; Codex keeps its Git-backed catalog and
  unversioned manifest; Antigravity keeps its archive catalog, manifest and
  root `hooks.json`. Copilot additions must not change what those engines load.
- **Payload invariants:** `plugins/peer` keeps one canonical payload with no
  root `plugin.json`, no `hooks/hooks.json` and no symlinks, enforced by
  [tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs).
- **Claims follow evidence:** support for a surface, installation route or
  lifecycle behavior is claimed only at the Copilot version and route where it
  was observed, and [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4)
  governs behavioral proof of changed skill behavior.
- **Structure:** add Copilot as another adapter or descriptor under the
  [code-placement](../../qualities/code-placement.md) and
  [object-design](../../qualities/object-design.md) rubrics rather than
  spreading engine conditionals through callers.

## Operator decisions

Decisions 1–3 set the contract for Increment 2. It retains Increment 1's
macOS-only verification and opt-in Copilot testing. Decision 4 applies
only if a later increment proposes to expand that baseline.

1. **Copilot distribution route.**
   [Plan 006: Antigravity support, Increment 2](../006-antigravity-support/02-native-plugin-marketplace-and-installer.md)
   points an engine at the shared release archive when its marketplace
   supports archives, and at `./plugins/peer` otherwise. Copilot CLI
   `1.0.117` rejects the archive source form. **Use an unversioned Git-backed
   marketplace entry with source `./plugins/peer`**, as for Codex. This reuses the
   generated payload without coupling Copilot to archive publication.
   The source follows the marketplace checkout. It provides neither an
   archive digest pin nor a promise of automatic updates.

   A second option is a `git-subdir` plugin source, which can select a tag
   (`ref`) or a full commit ID (`sha`). Only `file://` source selection is
   established, not GitHub transport or marketplace refresh. A release tag can
   move and depends on tag publication. Pinning an exact commit would require a
   separate catalog update pointing at an already committed payload and a check
   that its contents match the intended release. Increment 2 avoids that extra
   release work. Revisit the route if an immutable revision becomes necessary
   or Copilot adds verified support for the existing SHA-256-pinned archive
   format.
2. **Manifest and catalog location.** Use `.github/plugin/plugin.json`
   inside `plugins/peer` and `.github/plugin/marketplace.json` at the
   repository root. The Copilot-specific directory limits the risk of
   changing what other hosts load if they adopt the higher-priority
   portable `.plugin/` layout.
3. **Personal skill scope for linked installs.** With `COPILOT_HOME` unset,
   Copilot reads both `~/.copilot/skills` and the `~/.agents/skills` shared
   with Codex and Antigravity. **Link once in the shared directory by
   default** and use `$COPILOT_HOME/skills` for an explicit
   absolute home. This avoids a second default copy. It also means a
   detected Copilot can prevent a Codex-only unlink that would remove
   shared skills. A dedicated home isolates development only when the
   session uses that home and its effective sources have been checked.
   See [Increment 2's overlap and removal rules](02-native-plugin-catalog-and-linked-installer.md#one-active-provider-per-skill).
4. **Future platform or certification changes.** Keep `standingEngines` in
   [tests/skills/defaults.json](../../../tests/skills/defaults.json) at
   `["claude", "codex"]`. Verifying another platform or making `copilot` a
   standing engine requires an operator decision before the increment
   proposing that expansion becomes Ready.

## Ownership boundaries

| Surface | Owning contract or tool |
| --- | --- |
| Peer protocol and companion selection | [skills/peer-review/SKILL.md](../../../skills/peer-review/SKILL.md), [workflow/ORCA.md](../../../workflow/ORCA.md) |
| Worker profiles and launch settings | [tools/lib/config.mjs](../../../tools/lib/config.mjs), [tools/resolve.mjs](../../../tools/resolve.mjs), [workflow/ORCA.md](../../../workflow/ORCA.md#launch-settings) |
| Repository guidance discovery | [tools/lib/bind.mjs](../../../tools/lib/bind.mjs), [workflow/BINDING.md](../../../workflow/BINDING.md) |
| Behavioral skill suites and engine adapters | [tests/skills/README.md](../../../tests/skills/README.md), [tests/skills/lib/engines.mjs](../../../tests/skills/lib/engines.mjs), [tests/skills/lib/inspect.mjs](../../../tests/skills/lib/inspect.mjs), [tests/skills/lib/run.mjs](../../../tests/skills/lib/run.mjs) |
| Native plugin payload, validation and catalogs | [tools/lib/plugin-payload.mjs](../../../tools/lib/plugin-payload.mjs), [tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs), [tools/lib/release-workflows.mjs](../../../tools/lib/release-workflows.mjs), [.github/workflows/release.yml](../../../.github/workflows/release.yml) |
| Linked installation and support hooks | [tools/install.mjs](../../../tools/install.mjs), [tools/lib/install-engines.mjs](../../../tools/lib/install-engines.mjs), [tools/lib/install-support.mjs](../../../tools/lib/install-support.mjs), [docs/installation.md](../../installation.md) |
| Session observation, instruction capture and hooks | [tools/lib/succession.mjs](../../../tools/lib/succession.mjs), [tools/lib/successor-instructions.mjs](../../../tools/lib/successor-instructions.mjs), [tools/lib/successor-hook-events.mjs](../../../tools/lib/successor-hook-events.mjs), [skills/successor/SKILL.md](../../../skills/successor/SKILL.md) |

## Delivery by increment

| Increment | Outcome | Readiness and dependencies |
| --- | --- | --- |
| [01: portability, binding and behavioral harness](01-portability-binding-and-harness.md) | Copilot instruction and customization paths classified as instructions during binding; documented Copilot host and worker handling under the existing companion and launch rules; an opt-in `--engine copilot` adapter in `tests/skills/` that gives later increments their behavioral proof tool | Delivered. Depends only on the base commit and the settled macOS-only, opt-in baseline. |
| [02: native plugin, catalog and linked installer](02-native-plugin-catalog-and-linked-installer.md) | Install, update, inspect and remove Peer through Copilot's marketplace or a linked checkout. Keep other engines' hooks out of Copilot sessions. | Delivered. Builds on Increment 1. |
| [03: Copilot succession](03-copilot-succession.md) | Root-session observation and original-instruction capture from `events.jsonl`, excluding subagents; session-scoped reminders from plugin hooks and from a linked `$COPILOT_HOME/hooks/` file; Orca transfer to a fresh Copilot successor | In progress. Builds on Increment 2 and replaces its empty `hooks/copilot.json`. Capture flags root rewind markers for reconciliation while leaving intact forks unflagged. Applied root `manual` and `threshold` compactions count. Other automatic compaction triggers, rewind across an automatic compaction, unguided Orca handoff, live transfer amendment and recovery, other memory sources and GitHub-hosted marketplace installation are unverified. Landing requires the native proof in its [acceptance criteria](03-copilot-succession.md#acceptance-criteria). |

The sequence may split or merge as implementation teaches more; the overview
is updated in the same commit.

Proposed planning commit — `docs(planning): prepare Copilot succession for implementation`

## Whole-plan acceptance

1. All fifteen non-`successor` skills are discoverable and runnable from
   Copilot CLI through both linked and native plugin installation, with
   references and bundled tools resolving from the installed copy.
2. Peer and paired-RP workflows handle a Copilot host or companion: they use
   explicit or configured settings, ask the operator when the choice is
   unresolved, and launch Copilot workers only with catalog-valid
   `(model, effort)` pairs.
3. Binding records Copilot instruction and customization paths as
   instructions. Existing instruction rules, such as a nested `AGENTS.md`,
   keep precedence, and `.github/` paths that no instruction rule matches,
   such as `.github/workflows/`, stay verification.
4. `node tests/skills/run.mjs` runs suites with `--engine copilot` and inspects
   their traces deterministically; standing certification bars are unchanged.
5. Copilot installs the package from its own manifest and catalog without
   loading Claude Code or Antigravity hooks, and Claude Code, Codex and Antigravity loading,
   catalogs and hook isolation are unchanged.
6. `successor` observes and transfers a Copilot root session with original
   instructions intact, and delivers reminders in plugin and linked modes.
7. Representative Copilot executions satisfy
   [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) for affected skill
   behavior, `node tools/verify.mjs` passes on every landing commit, and
   [docs/installation.md](../../installation.md) marks unverified surfaces.

## Governing sources and evidence limits

The original baseline was
`72c9eb4cddb975bcf53fb8531b410bad42a4a63e`. Increment 2 was planned on
`c9f5db3171653372c7fe55eb7563d3c04cc099ce` and implemented on
`5da074d8b54962bb2fcd9766bb60ef40806e3f42`. Increment 3 was planned on
`5fdc03ee220c4952459f4af2c22397aaf1878b8f`. Maintained behavior is owned by
the contracts in the ownership table and by
[PLAN-GUIDANCE.md](../../../PLAN-GUIDANCE.md); implementation uses the
[selected quality profiles](../../../.quality/config.json) and the
[local quality rubrics](../../qualities/README.md).

The Copilot facts above establish local manifest, catalog and source selection
behavior, not GitHub transport. Delivered surfaces and limits are documented in
[Increment 1](01-portability-binding-and-harness.md#settled-probe-findings)
(trace format, headless permissions, isolation and model admission) and
[Increment 2](02-native-plugin-catalog-and-linked-installer.md#delivered-evidence)
(plugin and linked loading, updates and hook isolation).
[Increment 3](03-copilot-succession.md#copilot-runtime-behavior) (in progress)
defines the Copilot record shapes, hook behavior and established routes. Its
[acceptance criteria](03-copilot-succession.md#acceptance-criteria) list the
native proof required before landing, on the final candidate code and installed
skills.

Cross-increment interactions for Increment 3: the active
`hooks/copilot.json` keeps Increment 2's explicit declaration, so Copilot still
never loads Antigravity's root `hooks.json`, and the Claude Code, Codex and
Antigravity manifests, hooks and catalogs are unchanged. The installer's
Copilot hook file sits beside Increment 2's skill links under the same
`COPILOT_HOME` rules and shared-directory unlink guard. The shared
`skills/successor/` changes are additive Copilot text, so the Claude and Codex
[AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) scenarios still
describe their behavior. Whole-plan outcome 6 is not yet met until Copilot's
remaining native proof completes.
Copilot updates itself by default, so every native check records its CLI
version.
