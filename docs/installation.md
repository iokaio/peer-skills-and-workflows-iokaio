# Installation

Start with [the iokaio installer](../INSTALL.md) or [Orca ADE setup](orca-ade.md).
Windows uses the local Antigravity package and linked Claude and Codex skills.
The two upstream archive catalogs are inert `archive-reference.json` files
for compatibility tests. This fork never publishes on push.

Install the package as the `peer` plugin, or link a checkout's skills for
development and writing-only use. Use one mode per engine. A linked `workflow`
set and the plugin can both run successor hooks. Linked skills in
`~/.agents/skills` can overlap with an installed Antigravity plugin. See
[Overlap](#overlap).

Both modes need Node.js 22 or later. The binding tools require Git 2.31 or
later; peer work, succession and supervised workers require Orca and its
installed `orchestration` skill. The YAML and Ajv dependencies ship in
`tools/vendor/`, so neither mode runs npm or downloads anything at run time.
Antigravity registration and observation require the built-in `node:sqlite`
module for read-only root identity in `conversation_summaries.db` and valid
root JSONL, and also use `node:sqlite` for turn classification. Use Node.js
22.13 or later when running its helper or hooks. Older Node 22 builds may lack
the module or require `--experimental-sqlite`. Check the Node executable used
by the hook with `node -e "require('node:sqlite')"`.
[Node.js SQLite API](https://nodejs.org/api/sqlite.html).

## Plugin

For an explicitly requested packaged install, use only a source verified to
belong to this fork. Resolve [overlap](#overlap) and any old marketplace of
the same name first. Run `node tools/generate-plugin.mjs --check` from the
authoring checkout to verify the committed payload.

```sh
# Codex uses the fork's Git-backed plugins/peer payload
codex plugin marketplace add https://github.com/iokaio/peer-skills-and-workflows-iokaio.git
codex plugin add peer@peer

# Antigravity uses the local payload from the fork checkout
agy plugin install ./plugins/peer
```

For linked Claude Code use `/peer-review`. Linked Codex can display
`peer:peer-review`. Grok and Copilot read the shared skills without successor
hooks. On Windows use the [managed package](../INSTALL.md#windows-antigravity)
for Antigravity and keep the shared junctions for the other agents.

All catalogs package the generated `plugins/peer` payload, which contains the
skills, workflow references and runtime tools without Git metadata. Repository
inspection can therefore no longer change the installed plugin's Git index
and invalidate Codex hook approval. Linked development installations still use
the authoring checkout. Run authoring and verification commands from that
checkout; onward links in the packaged README and this installation guide to
tests, quality profiles and authoring documentation refer to the
[source repository](https://github.com/iokaio/peer-skills-and-workflows-iokaio).

Start a new session after installing or updating. Select a packaged skill as
`/peer:<skill>` in Claude Code, `$peer:<skill>` in Codex, or by skill name in
Antigravity; a matching request also selects it automatically. For Codex, add
the [session instructions](../README.md#codex-environment) yourself, then
review the plugin's three successor hooks in `/hooks`; installation never
records hook trust. Without an enabled succession chain, the hooks return
nothing. The installed Antigravity plugin loads its three successor commands
from the payload's root `hooks.json` under the named group `peer-successor`.
Actual changes to the installed payload, including instruction-only updates,
can require fresh hook review. This layout prevents approval churn from Git
metadata; it does not disable content-bound approval.

To try the plugin beside a linked installation, set an absolute, disposable
`CODEX_HOME` or `CLAUDE_CONFIG_DIR` for those commands and sessions, or use a
disposable `HOME` for offline `agy plugin` checks. On macOS, leave `HOME`
unchanged for Claude so it can access the login Keychain. Sign in to that
profile before running models. Your linked setup stays untouched. Before
deleting a Claude test profile, run `claude auth logout` with the same
`CLAUDE_CONFIG_DIR`.

### Update

For linked installations use [the fork update steps](../INSTALL.md#verify-and-update).
For a verified iokaio Codex marketplace run `codex plugin marketplace upgrade peer`.
For managed Antigravity update the clone and run `.\install.ps1 update`.
Check the path with `agy plugin list --json`.

Installed plugins contain no Git metadata. To identify the instructions actually
loaded, use Claude's `installPath`,
`${CODEX_HOME:-$HOME/.codex}/plugins/cache/peer/peer/local` for Codex, or
`$HOME/.gemini/config/plugins/peer` for Antigravity as the installed plugin
path. Run its binding helper against a target Git checkout:

```sh
node "<installed plugin>/tools/bind.mjs" inspect --repo "<target checkout>"
```

Read `workflowSource.path`, `digest` and `digestScope` from the JSON. This
inspection creates no binding. The digest identifies the copied instruction
content; it is not a Git commit and need not equal an authoring checkout's
digest, which covers additional files. If inspection cannot establish an
identity, keep it unverified. Agent revision records follow
[Instruction revision](../workflow/RECORDS.md#layout).

Claude Code installs each versioned archive under its cache; Codex replaces its
`local` copy in place; Antigravity replaces `~/.gemini/config/plugins/peer` in
place. Start a new session after updating; hot reload is unverified. The
migration from the old repository-root plugin removes its installed Git
metadata and changes its content fingerprint, so Codex users should expect to
review the three hooks once for this update. A changed bundled script can
require [another review](https://learn.chatgpt.com/docs/hooks#plugin-bundled-hooks)
even when the command stays the same. Check `/hooks` after an update.
When an update changes the instructions, tools or plugin metadata, a bound
checkout reports its workflow source as changed: run `bind-agent-workflow` to
refresh the binding. Recorded paths of active succession chains are kept for
recovery, not rewritten.

### Releases

Personal installations need no release. Do not run publication workflows or
open upstream PRs for iokaio changes.

### Disable and remove

| Action | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Disable or enable | `claude plugin disable peer@peer`, `claude plugin enable peer@peer` | set `enabled = false` or `true` under `[plugins."peer@peer"]` in `~/.codex/config.toml` (or `$CODEX_HOME`) | `agy plugin disable peer`, `agy plugin enable peer` (persisted in Antigravity `config.json` across reinstalls) |
| Remove the plugin | `claude plugin uninstall peer@peer` | `codex plugin remove peer@peer` | `agy plugin uninstall peer` |
| Remove the marketplace | `claude plugin marketplace remove peer --scope user` | `codex plugin marketplace remove peer` | not applicable (`agy` manages installed copies directly) |

Removal leaves bindings, run records, scratch and succession state in the
[state locations](#state-locations).

### Overlap

A linked `workflow` set and the plugin both supply successor handlers. Writing-only
links install no hooks. Linked skills also appear unqualified beside the
`peer:` ones. Check `/hooks` in Claude and Codex for successor commands from
both sources.

For **Antigravity**, check discovery in a fresh session. Windows builds may
ignore junctions under `~/.agents/skills`. The Windows installer pairs shared
junctions with a package under `~/.gemini/config/plugins/peer` and removes
the owned linked hook. Where the CLI follows links, check for overlap.

- **Same-engine overlap:** installing the Antigravity plugin while also keeping
  linked skills in `~/.agents/skills` exposes the same skill names from both
  locations. Run `agy plugin list --json` and inspect the skill links. With
  linked Antigravity hooks, both sources can run the `peer-successor` group.
  In `agy`, open `/hooks` and compare the commands with the installed plugin
  relative helper and the checkout's absolute helper. Exercise a registered
  root conversation with each source enabled alone to establish which source
  delivered its reminder.
- **Cross-engine overlap (Codex linked + Antigravity plugin):** linking skills
  for Codex populates `~/.agents/skills`, which Antigravity may read alongside
  `~/.gemini/config/plugins/peer`.

To keep plugins only, run `node tools/install.mjs unlink` from the linked
checkout, which removes only its own links and hooks (for explicit `--engine`
unlinks involving `~/.agents/skills`, see the shared-scope unlink protection
under [Linked checkout](#linked-checkout)); otherwise remove the conflicting
plugin (`agy plugin uninstall peer`, `claude plugin uninstall peer@peer`, or
`codex plugin remove peer@peer`). Nothing removes either installation
automatically.

### Tested compatibility

Native CLI checks ran on macOS in disposable profiles. Capture 33 also
produced byte-identical archives on macOS and Linux x86_64, with a SHA-256
digest matching both catalog pins. Windows archive parity remains unverified
and is outside Plan 0006.

- **Codex CLI (`0.165.0-alpha.1.2`, historic Git layout & `./plugins/peer`):**
  exercised clean install, update, upgrade from the historic repository-root
  Git layout to `./plugins/peer`, disable, removal, packaged `bind.mjs inspect`
  and inactive-chain `successor.mjs hook --engine codex` execution. Copies
  installed without Git metadata; hook identities and simulated approval
  survived installed-copy and marketplace Git inspection (including a
  marketplace index lock), while editing a packaged instruction invalidated
  approval. Approval checks used disposable trust configuration, not the
  `/hooks` screen.
- **Codex CLI (`0.173.0-alpha.4.1`, Git-backed `./plugins/peer`).** Capture 33
  passed local Git-backed marketplace registration, plugin installation,
  installed `bind.mjs inspect`, all three standalone successor hook inputs,
  and removal of the plugin and marketplace.
- **Claude Code (`2.1.309`, historic Git-backed `./plugins/peer` layout prior
  to archive cutover):** exercised clean install, upgrade from the historic
  repository-root Git layout, update, disable, removal, packaged
  `bind.mjs inspect` and inactive-chain `successor.mjs hook --engine claude`
  execution.
- **Claude Code (`2.1.334`, archive-source catalog).** Capture 33 passed clean
  archive installation from a loopback HTTPS origin, wrong-digest refusal,
  upgrade from a local Git checkout registered as a directory marketplace,
  and disable, enable and removal. Claude ran all three installed hooks
  (`SessionStart`, `UserPromptSubmit` and `Stop`) on a completed turn supplied
  by a local Messages API fixture. The production Git-URL upgrade and live
  model backend remain unverified by this exercise.
- **Antigravity CLI (`agy 1.5.23`, unpacked-directory route).**
  `agy plugin validate --strict` passed on both `./plugins/peer`
  and the deterministic `peer-v0.1.0.zip` archive (discovering all sixteen
  skills with zero errors or warnings). In a disposable profile on
  Capture 33, installation from the unpacked directory, listing, inspection,
  disable, enable, replacement reinstall and uninstall passed. A live
  session selected the installed
  `bind-agent-workflow` skill, read its bundled `workflow/BINDING.md`, and ran
  the installed binding helper. The CLI tool sandbox blocked the first
  helper call. Auto mode ran the successful read-only retry outside that
  sandbox. Passing the ZIP directly to `agy plugin install` returned
  `install target must be a directory`.
- **Pending production check.** After publication, validate the published
  archive URL and SHA-256 pinned in both active archive-backed catalogs
  (`.antigravity-plugin/marketplace.json` and `.claude-plugin/marketplace.json`)
  by fetching the archive and verifying its digest.
- **Antigravity succession (`agy 1.5.25` and `1.5.26`, macOS with Orca).**
  In disposable CLI profiles, `agy 1.5.25` Agent Client Protocol (ACP) runs
  observed `PreInvocation` reminders and `Stop` continuations in both native
  plugin and linked installs, and an ordinary `agy 1.5.25` Orca handoff
  completed with external chain storage that required permission prompts
  (unattended operation remains unverified). On both isolated `agy 1.5.26` ACP
  native and linked routes, fresh unregistered `SessionStart` stayed quiet and
  a resumed registered root received its reminder from the first `PreInvocation`
  of the next prompt before the model responded. Interactive `agy 1.5.26` resume
  and steering remain unobserved. Antigravity registration and observation
  require working `node:sqlite`, readable corroborating root registry data in
  `conversation_summaries.db`, and a valid root JSONL transcript. After root
  identity and source checks succeed, steering-metadata, step-match, or
  producer-version problems degrade turn classification only (which requires a
  verified CLI version's matching conversation database and diagnostic logs).
  Continued registration and reminders after a CLI update are verified only by
  deterministic fixtures when those root identity and valid JSONL prerequisites
  hold; live delivery on an actual updated CLI with unverified private telemetry
  remains unobserved. During an observation outage, the observer reports turns
  as unverified and adds no turns: an established verified turn count can still
  meet the turn threshold, an unverified `Stop` continuation supplies no new due
  evidence or transfer authority, and the compaction threshold and a requested
  handoff still apply. Original instruction capture uses the JSONL files. Use
  the explicit observer check when hook delivery is uncertain.
  [Successor mechanics](../skills/successor/references/mechanics.md#hook-reminders).
- **Other unverified surfaces.** Antigravity App and IDE, Codex and Claude desktop apps,
  private-repository authentication, native CLI execution on Linux and
  Windows, other client versions, live-session hot reload, and Codex trust
  through the `/hooks` screen.

Across checked installs, installed payload digests from `bind.mjs inspect`
matched the generated payload without claiming its parent repository's commit.

## Linked checkout

Run the installer from the checkout you want detected or selected engines to use:

```sh
node tools/install.mjs link [<set>] [--engine <codex|claude|antigravity|all>]...
node tools/install.mjs check [<set>] [--engine <codex|claude|antigravity|all>]...
node tools/install.mjs unlink [<set>] [--engine <codex|claude|antigravity|all>]...
```

Without `--engine`, the installer auto-detects present engines from three
signals: CLI availability on `PATH` (`codex`, `claude`, `agy`), engine config
directories (`~/.codex` or absolute `CODEX_HOME`; `~/.claude` or absolute
`CLAUDE_CONFIG_DIR`; `~/.gemini/config` or `~/.gemini/antigravity-cli`), and
existing installer ownership receipts or checkout-owned skill links (so `check`
and `unlink` stay consistent even if a CLI is later removed). Each invocation
reports which engines were selected or skipped and why. When zero engines are
detected, the command exits non-zero without touching the filesystem and tells
you how to pass `--engine`.

Pass repeatable `--engine <name>` (or `--engine all`) to override detection.
Duplicate engine names deduplicate into canonical order (`codex`, `claude`,
`antigravity`); unknown engine names or flags exit with usage code `2`.

`unlink` enforces a preflight shared-directory protection guard for both
single-engine and mixed `--engine` selections across all supported engines —
including `codex` and `antigravity` on `~/.agents/skills`, and `claude` when
the `skills` child of its absolute `CLAUDE_CONFIG_DIR` configuration root
resolves to the shared skill directory (for example
`CLAUDE_CONFIG_DIR=$HOME/.agents`, or a symlink or case alias of that root). Preflight checks for
owned skill removals first (so a no-op unlink that would remove zero owned links
proceeds without resolving directory identities). When owned removals exist,
preflight matches equal resolved paths directly and compares unequal spellings
using native canonical directory identity so symlinks and case-insensitive
directory aliases are detected as the same directory; confirmed absent
directories (`ENOENT` or `ENOTDIR`) keep their resolved spelling. If removing
owned links would affect any detected engine outside the selection, or if an
unexpected filesystem error leaves that overlap indeterminate, `unlink` refuses
with exit code `1` before changing any skill links, hook settings or receipts
(naming the affected peer, directory, and any failed lookup path and error code).
Pass all overlapping engines with `--engine`, omit `--engine`, or pass
`--engine all` to unlink shared skills intentionally.

`writing` installs the seven [writing skills](../README.md#writing-skills).
`workflow` installs binding, the peer skills, successor and the four plan roles,
plus the writing set they depend on. `languages` installs the
[language skills](../README.md#language-skills), currently `rust-power`; it
depends on no other set and installs no hooks. Omit the set to select all three.
`unlink workflow` leaves writing installed; `unlink writing` removes it even
when workflow links still depend on it. `unlink languages` removes only the
language skills. The tools load their dependencies from
this checkout's `tools/vendor/`, never from the target repository; a missing or
damaged payload is reported by name.

### Skill links

| Engine | Personal skill directory |
| --- | --- |
| Codex | `~/.agents/skills` |
| Antigravity | `~/.agents/skills` (shared with Codex; deduplicated when both are selected) |
| Claude Code | `~/.claude/skills`, or `skills` beneath an absolute `CLAUDE_CONFIG_DIR` |

A relative `CLAUDE_CONFIG_DIR` uses the default directory. Skills are directory
symlinks on macOS and Linux and directory junctions on Windows; junctions need
no administrator rights or Developer Mode. The installer uses its own checkout
as the source. Keep that checkout available: the installer never copies skills.

After updating or moving the checkout, rerun `link [<set>]`. It adds new skills
and repairs dangling links to the same skill in a former checkout after checking
the replacement's `SKILL.md`. Working links to another checkout and other
occupants stay untouched. Resolve reported collisions in your personal setup;
the installer does not guess engine discovery precedence. `unlink` removes only
links into this checkout. An uninspectable destination is reported with its
error code and preserved: `link` fails; `unlink` keeps that entry and continues.
Other filesystem errors stop the command.

Workflow skills resolve `workflow/`, `tools/` and `defaults.yaml` from their real
source directory. Writing skills read regular files in their own `references/`
directories. Edit the [shared guide](writing-guidance.md) and
[record formats](guidance), then run
`node tools/generate-writing-references.mjs`; the copies are generated.
Language skills read their own maintained `references/` files, which are not
generated; `check languages` requires each one to be readable through the link.

`check [<set>]` verifies package references, the selected personal links and
required hook definitions. Links must point into this checkout, and `SKILL.md`
and required shared files must be readable regular files. Without a set it
checks all three sets, so a partial installation should name its set, as in
`check writing` or `check languages`.
A successful check does not establish what a running engine session can read.

### Engine access

Confirm that the engine can locate and read the linked skill's required files
from the target repository. `check` validates filesystem access, not the running
session's permissions.

For files outside the skill directory, the previously exercised Claude setup
used `--add-dir <checkout>`; a bare Read allow rule did not supply the checkout's
location or permission to resolve its link. Whether this additional access is
still needed for the current skill-local references is unverified. An added
directory is also editable under the session's permission mode: automatic edit
approval can expose these live shared files to changes unless a permission rule
or protected path prevents them.

For Codex, also apply the printed session instructions as described in
[Codex environment](../README.md#codex-environment). `link` prints this setting
only when `codex` is selected; installation never edits Codex configuration.

### Successor support hooks

Workflow installation merges successor's `SessionStart`, `UserPromptSubmit`
and `Stop` commands into `~/.codex/hooks.json` for Codex and
`~/.claude/settings.json` for Claude. For Antigravity it manages the named
`peer-successor` group in `~/.gemini/config/hooks.json` with `SessionStart`,
`PreInvocation` and `Stop`. Use `node tools/install.mjs link workflow --engine antigravity`
to select Antigravity's hook settings and shared `~/.agents/skills` scope.
An absolute `CODEX_HOME` changes the Codex hook directory; a relative value is rejected
when `codex` is selected. An absolute `CLAUDE_CONFIG_DIR` changes Claude's
settings and skill directories. User hooks apply across repositories; sessions
without an enabled succession chain receive no instructions from them.
Writing-only operations do not install, check or remove these hooks.

The installer records entries it adds in
`.peer-skills-and-workflows-successor-hooks.json` beside each settings file.
Keep these receipts so `unlink` can remove only owned entries. Pre-existing
matching hooks are reused and remain after uninstall. Rerunning `link` repairs
missing owned entries; after a move it updates owned hooks when the former skill
target is missing. Working installations from another checkout, changed
definitions, malformed settings and overlapping locks are reported and
preserved. If hook removal fails, skill links remain for reconciliation. Empty
settings files may remain after removal.

Settings updates are atomic and check the before-state; installer locks do not
serialize outside editors. `check` verifies definitions, not runtime trust or
actual delivery. Review each new or changed Codex definition in `/hooks`, then
verify live delivery. Project-local hook copies may run alongside user hooks;
review obsolete copies before enabling both.
Codex can change its transcript format. After a client update, compare a
real reminder against the session's `observe` result before relying on
automatic counts. See the [Codex hook input fields](https://learn.chatgpt.com/docs/hooks#common-input-fields).
The [successor mechanics](../skills/successor/references/mechanics.md#hook-reminders)
owns hook verification and recovery. The installer never changes trust records.

## State locations

Both modes keep state outside the installed package:

| State | Location |
| --- | --- |
| Binding, configuration and run records of a checkout | `<checkout>/.peer-skills-and-workflows/` |
| Machine-local scratch and external records, macOS | `~/Library/Application Support/PeerSkillsAndWorkflows/` |
| Same, Windows | `%LOCALAPPDATA%\PeerSkillsAndWorkflows\` |
| Same, Linux and others | `$XDG_STATE_HOME/peer-skills-and-workflows/`, else `~/.local/state/peer-skills-and-workflows/` |
| Linked hooks' ownership receipt | `.peer-skills-and-workflows-successor-hooks.json` beside each engine's settings |

The binding keeps the checkout directory out of Git through the local exclude
file; see [Binding](../workflow/BINDING.md) and [Records](../workflow/RECORDS.md).

## Vendored dependencies

`tools/vendor/package-lock.json` pins the runtime dependencies and records
their npm source and integrity; `tools/vendor/manifest.json` records the hash
of each input and installed file. `node tools/verify.mjs` checks the payload
offline. After changing the vendor lockfile, regenerate the payload with npm and
registry access, or a populated npm cache passed with `--cache`:

```sh
node tools/generate-vendor.mjs            # replace node_modules and manifest.json
node tools/generate-vendor.mjs --check    # verify, and compare a fresh regeneration
```

## Git commit hook

`node tools/install-hooks.mjs` installs this package's Git commit gate, preserving
other hook arrangements. It is separate from agent support hooks. See
[Commit gate](../README.md#commit-gate) for checks and
[conventional-commit guidance](guidance/conventional-commits.md) for message rules.
