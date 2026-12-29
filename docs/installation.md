# Installation

Start with [the iokaio installer](../INSTALL.md) or [Orca ADE setup](orca-ade.md).
Windows uses the local Antigravity package and linked Claude, Codex and Copilot skills.
The two upstream archive catalogs are inert `archive-reference.json` files
for compatibility tests. This fork never publishes on push.

Install the package as the `peer` plugin, or link a checkout's skills for
development and writing-only use. Use one mode per engine. A linked `workflow`
set and the plugin can both run successor hooks. Linked skills in
`~/.agents/skills` can overlap with an installed Antigravity plugin. See
[Overlap](#overlap).

GitHub Copilot CLI (`copilot`) installs the plugin from its own Git-backed
catalog or uses linked skills. With `COPILOT_HOME` unset, Copilot
shares `~/.agents/skills` with Codex and Antigravity. Successor hooks reach Copilot from
the plugin's `hooks/copilot.json` or from a linked `workflow` installation;
[Successor support hooks](#successor-support-hooks) describes the hook layout and current limits. A
copy loaded before Copilot had its own manifest could run Claude Code's hooks;
replace it as
[Retire an older Copilot copy](#retire-an-older-copilot-copy) describes.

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
the [session instructions](#codex-environment) yourself, then
review the plugin's three successor hooks in `/hooks`; installation never
records hook trust. Without an enabled succession chain, the hooks return
nothing. The installed Antigravity plugin loads its three successor commands
from the payload's root `hooks.json` under the named group `peer-successor`.
Actual changes to the installed payload, including instruction-only updates,
can require fresh hook review. This layout prevents approval churn from Git
metadata; it does not disable content-bound approval.

In Copilot, select a packaged skill by name or let a matching request select
it. The Copilot manifest declares `hooks/copilot.json`, which registers
successor's `sessionStart`, `userPromptSubmitted` and `agentStop` commands
through `COPILOT_PLUGIN_ROOT`. Without that declaration Copilot would also read
the payload's root `hooks.json`, which belongs to Antigravity. The declaration
replaces that default discovery. Your own Copilot hooks keep running. Without
an enabled succession chain the hooks return nothing.

To try the plugin beside a linked installation, set an absolute, disposable
`CODEX_HOME` or `CLAUDE_CONFIG_DIR` for those commands and sessions, or use a
disposable `HOME` for offline `agy plugin` checks. For Copilot, an absolute,
disposable `COPILOT_HOME` separates plugins, settings and skills, but on macOS
Copilot keeps marketplace clones in `~/Library/Caches/copilot/marketplaces/`,
which follows `HOME`, not `COPILOT_HOME`. Use a disposable `HOME` as well to
keep them out of your cache. On macOS, leave `HOME`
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
`${CODEX_HOME:-$HOME/.codex}/plugins/cache/peer/peer/local` for Codex,
`$HOME/.gemini/config/plugins/peer` for Antigravity, or
`${COPILOT_HOME:-$HOME/.copilot}/installed-plugins/peer/peer` for Copilot as the
installed plugin path. Run its binding helper against a target Git checkout:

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
place; Copilot replaces its `installed-plugins/peer/peer` copy. Start a new
session after updating; hot reload is unverified. The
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

Personal installations need no release. Keep publication workflows off.
For an authorized upstream contribution, follow [the fork instructions](../IOKAIO.md).

### Disable and remove

| Action | Claude Code | Codex | Antigravity | Copilot |
| --- | --- | --- | --- | --- |
| Disable or enable | `claude plugin disable peer@peer`, `claude plugin enable peer@peer` | set `enabled = false` or `true` under `[plugins."peer@peer"]` in `~/.codex/config.toml` (or `$CODEX_HOME`) | `agy plugin disable peer`, `agy plugin enable peer` (persisted in Antigravity `config.json` across reinstalls) | `copilot plugin disable peer@peer`, `copilot plugin enable peer@peer` |
| Remove the plugin | `claude plugin uninstall peer@peer` | `codex plugin remove peer@peer` | `agy plugin uninstall peer` | `copilot plugin uninstall peer@peer` |
| Remove the marketplace | `claude plugin marketplace remove peer --scope user` | `codex plugin marketplace remove peer` | not applicable (`agy` manages installed copies directly) | `copilot plugin marketplace remove peer` |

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

For **Copilot**, one session can read the same skill from several places:
`~/.agents/skills` (shared with Codex and Antigravity while `COPILOT_HOME` is
unset), `$COPILOT_HOME/skills` or `~/.copilot/skills`, the installed plugin, a
`--plugin-dir` mount and the project's `.github/skills/`. With a separate
absolute `COPILOT_HOME`, Copilot CLI 1.0.117 does not read `~/.agents/skills`
at all. Setting `COPILOT_HOME` to `~/.copilot` itself is untested; if you do,
check the effective sources with `copilot skill list --json`. That version uses
one provider per skill name, in this order: project skills, the Copilot home,
`~/.agents/skills`, then the installed plugin. A listing can hide a shadowed
copy, and this order is observed behavior, not a documented contract. Keep one
provider per skill:

- Read the local warnings that `link --engine copilot` prints, or run the
  read-only `node tools/install.mjs check --engine copilot` to see them again.
  Both name same-named skills in `~/.copilot/skills` while `COPILOT_HOME` is
  unset, and installed Peer plugins. Neither can see `--plugin-dir` mounts or
  project skills.
- Compare `copilot plugin list --json` and `copilot skill list --json`, from the
  project you work in and with the same `COPILOT_HOME` and `--plugin-dir`
  options, with the source and path you expect.
- Remove the provider you do not want: `copilot plugin disable peer@peer` or
  `copilot plugin uninstall peer@peer` for the plugin, or
  `node tools/install.mjs unlink --engine copilot` for this checkout's links.
  Neither touches the other's files. With `COPILOT_HOME` unset, Copilot shares
  `~/.agents/skills` with Codex and Antigravity, so `unlink --engine copilot`
  refuses while either is detected (see the shared-scope unlink protection
  under [Linked checkout](#linked-checkout)). In that case, choose one of two
  paths:
  - Unlink for every engine that shares `~/.agents/skills` by naming them
    explicitly, for example `node tools/install.mjs unlink --engine codex --engine copilot`,
    adding `--engine antigravity` if Antigravity is detected. This removes those
    engines' linked skills and, because no set is named, this checkout's
    successor hooks and ownership receipts for each named engine whose hooks the
    installer manages on this host: Codex, Antigravity and
    Copilot. Unrelated hook entries and other files in the Copilot home's
    `hooks/` directory stay in place. Rerunning `link` restores hooks and
    receipts only for the engines linked in that command, but even for Codex or
    Antigravity alone it repopulates `~/.agents/skills` and brings back the
    Copilot overlap while `COPILOT_HOME` is unset. When you relink Codex, review
    its definitions in `/hooks` as `link` prompts and trust any that Codex shows
    as new or changed. Use the next path to keep linked Codex or
    Antigravity setups without that overlap.
  - Keep the shared links for Codex or Antigravity and run Copilot with a
    separate absolute `COPILOT_HOME`. That home has its own plugins, settings
    and skills, so install the plugin there and verify it with the next step.
- Confirm the result in the same environment: run `copilot skill list --json`
  again, then start a fresh session that uses the skill and check that it loaded
  the intended copy. A listing alone can still hide a project skill or a
  `--plugin-dir` mount.

To keep plugins only, run `node tools/install.mjs unlink` from the linked
checkout, which removes only its own links and hooks (for explicit `--engine`
unlinks involving `~/.agents/skills`, see the shared-scope unlink protection
under [Linked checkout](#linked-checkout)); otherwise remove the conflicting
plugin (`agy plugin uninstall peer`, `claude plugin uninstall peer@peer`,
`codex plugin remove peer@peer` or `copilot plugin uninstall peer@peer`).
Nothing removes either installation automatically.

For **Copilot hooks**, the plugin and a linked `workflow` installation both
register successor commands, and Copilot runs both without deduplicating so
`userPromptSubmitted` reminders arrive twice (`sessionStart` reminders did so
on an earlier CLI build and may still). To find
which source delivered a reminder, compare the `SKILL.md` path in the delivered
notice with the plugin's installed copy and the checkout. Remove one source
yourself; the installer and plugin never change each other.

#### Retire an older Copilot copy

Before the payload had a Copilot manifest, Copilot loaded it through the Claude
Code manifest, so it could run Claude Code's successor hooks on its own
sessions. Such a
copy came from `--plugin-dir`, a repository path or a local directory
marketplace. Stop passing that `--plugin-dir`. Otherwise find the copy with
`copilot plugin list --json`, remove it with `copilot plugin uninstall <name>`
and remove its marketplace with `copilot plugin marketplace remove <name>`.
Then install from the catalog as above and start a new session.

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
- **GitHub Copilot CLI (`1.0.117`, macOS `x86_64`, Git-backed `./plugins/peer`
  and linked installs).** Supported routes cover marketplace registration,
  install, update, disable, enable, uninstall and marketplace removal; local
  `--plugin-dir` loading; and linked installation in `~/.agents/skills` or a
  separate absolute `$COPILOT_HOME/skills` (setting `COPILOT_HOME` explicitly
  to `~/.copilot` remains untested natively). Copilot lists all sixteen skills
  from the active copy, and skills can read their bundled references and run
  their bundled tools from it, under the provider order in [Overlap](#overlap). `copilot plugin marketplace update` refreshes
  the catalog without changing an installed copy, `copilot plugin update`
  updates the installed copy to the catalog's current source, and a failed
  update leaves the active copy intact ([Update](#update)). Copilot's CLI
  auto-update can replace the binary during a session; disable it
  (`--no-auto-update`, `COPILOT_AUTO_UPDATE=false`) for reproducible checks.
  On Intel macOS (`x86_64`), native builds `1.0.128` and `1.0.129` abort in
  `dyld` thread-local setup at startup; no minimum CLI version or user
  downgrade is required. See [Successor support hooks](#successor-support-hooks) for
  hook routes and remaining Copilot succession limits.
- **Other unverified surfaces.** Antigravity App and IDE, Codex and Claude desktop apps,
  private-repository authentication, native CLI execution on Linux and
  Windows, other client versions, live-session hot reload, and Codex trust
  through the `/hooks` screen. For Copilot: installation from the GitHub
  remote itself, Copilot in VS Code and other IDEs, the Copilot coding agent
  and the Copilot App. For Copilot succession: other automatic compaction
  triggers beyond `threshold`, rewind across an automatic compaction, live
  transfer amendment and recovery, other memory sources, and a handoff Copilot
  completes without an outside driver remain unverified (see
  [successor mechanics](../skills/successor/references/mechanics.md#hook-reminders)).

`bind.mjs inspect` reports the installed payload's digest without claiming its
parent repository's commit.

## Codex environment

In either mode, add this top-level `developer_instructions` setting to your
user `~/.codex/config.toml` or a trusted project's `.codex/config.toml`.
Preserve any existing instructions and refresh the paragraph when
[its maintained source](guidance/codex-session-instructions.txt) changes.
`link` prints the setting; neither mode edits Codex configuration.

```toml
developer_instructions = "When an unresolved reader, purpose or scope, or a contradiction between the request and its governing source, requires one clarification question, asking it is not a skill-caused pause or block; do not cite a skill solely because you are asking it. Put the question in the reply. A claim one source makes about another stays attributed in the draft when that preserves the requested meaning; it alone creates no choice for the user. Keep existing reporting for actual missing dependencies, unavailable tools and permission or approval blocks."
```

## Linked checkout

Run the installer from the checkout you want detected or selected engines to use:

```sh
node tools/install.mjs link [<set>] [--engine <codex|claude|antigravity|copilot|all>]...
node tools/install.mjs check [<set>] [--engine <codex|claude|antigravity|copilot|all>]...
node tools/install.mjs unlink [<set>] [--engine <codex|claude|antigravity|copilot|all>]...
```

Without `--engine`, the installer auto-detects present engines from three
signals: CLI availability on `PATH` (`codex`, `claude`, `agy`, `copilot`), engine
config directories (`~/.codex` or absolute `CODEX_HOME`; `~/.claude` or absolute
`CLAUDE_CONFIG_DIR`; `~/.gemini/config` or `~/.gemini/antigravity-cli`;
`~/.copilot` or absolute `COPILOT_HOME`), and
existing installer ownership receipts or checkout-owned skill links (so `check`
and `unlink` stay consistent even if a CLI is later removed). Each invocation
reports which engines were selected or skipped and why, and prints a `scopes`
line with each skill directory it will use. Links in the shared
`~/.agents/skills` alone never select an engine for `link`, because several
engines read that directory. When zero engines are detected, `link` exits
non-zero without touching the filesystem and tells you how to pass `--engine`.
`check` and `unlink` still inspect or remove checkout-owned orphaned links in
`~/.agents/skills`, and exit non-zero without touching the filesystem with that
`--engine` hint only when they find neither an engine nor such links.

Pass repeatable `--engine <name>` (or `--engine all`) to override detection.
Duplicate engine names deduplicate into canonical order (`codex`, `claude`,
`antigravity`, `copilot`); unknown engine names or flags exit with usage code `2`.

When Copilot is selected or must be considered during detection,
`COPILOT_HOME` must be unset or an absolute path (drive-qualified or UNC on
Windows). An empty, space-padded or
relative value is refused with exit code `1` before anything changes, rather
than falling back to `~/.copilot`. An explicit operation for other engines,
such as `link --engine claude`, does not read it. An `unlink` that would remove
owned links refuses with exit code `1` when `COPILOT_HOME` is invalid, even for a
Claude-only selection and even when Copilot is not installed: the installer
cannot tell where Copilot would read skills, so it cannot rule out sharing.
Links, hooks and receipts stay unchanged. For an explicit selection that does
not include Copilot, having no owned skill links to remove skips this guard
without reading `COPILOT_HOME`; the selected hook-bearing engines still remove
their own installer-owned hooks and receipts. Selecting Copilot, or letting
detection consider it, still refuses an invalid `COPILOT_HOME`. To clean up
links made for a previous custom home, rerun with that `COPILOT_HOME`; the
installer never searches other homes.

`unlink` enforces a preflight shared-directory protection guard for both
single-engine and mixed `--engine` selections across all supported engines —
including `codex`, `antigravity` and `copilot` (while `COPILOT_HOME` is unset)
on `~/.agents/skills`, and `claude` when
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
`--engine all` to unlink shared skills intentionally. For example, with Copilot
detected, `unlink --engine codex` refuses rather than remove the skills Copilot
reads from `~/.agents/skills`.

`writing` installs the seven [writing skills](skills.md#writing-skills).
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
| Copilot | `~/.agents/skills` while `COPILOT_HOME` is unset (shared with Codex and Antigravity); `$COPILOT_HOME/skills` for an absolute `COPILOT_HOME` |

A relative `CLAUDE_CONFIG_DIR` uses the default directory. Directories that
resolve to the same place, including link aliases, are linked once.
`link --engine copilot` and `check --engine copilot` also warn about same-named
skills in `~/.copilot/skills` while `COPILOT_HOME` is unset and about installed
Peer plugins, without changing the exit code; `link` warns even when it skips a
destination. With an absolute `COPILOT_HOME` they skip `~/.agents/skills`, which
Copilot 1.0.117 did not read with a separate absolute home; an explicit
`~/.copilot` was not tested, so check it with `copilot skill list --json`. See
[Overlap](#overlap). A broken or foreign occupant at a required link still fails
the check. Skills are directory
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
[Codex environment](#codex-environment). `link` prints this setting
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
Writing-only operations do not install, check or remove these hooks. For Copilot,
which loads every JSON file in its `hooks/` directory, the installer owns one
whole file, `$COPILOT_HOME/hooks/peer-successor.json` (`~/.copilot/hooks/` when
`COPILOT_HOME` is unset), and keeps its receipt in that home, outside `hooks/`.
An identical pre-existing file is reused without being owned; a changed or
foreign file is refused and preserved. `unlink workflow` deletes only the owned
file and its receipt and leaves other hook files, such as Orca's, untouched. On
Windows the linked installer generates PowerShell commands. The plugin ships
both PowerShell and Bash commands. Verify live hook delivery in a fresh Windows
session before relying on reminders. In a mixed call only the selected
hook-bearing engines manage hooks, and only a Codex selection prints the Codex
setting.

Copilot support depends on the record and hook shapes described here, not on
the CLI version. They are established for CLI `1.0.117` on macOS with linked
hooks, a local `--plugin-dir`, or local Git marketplace hooks (duplicate
`sessionStart` reminders with both sources active were observed only on an
earlier CLI build; installation from GitHub itself and other versions and
routes remain unverified). In headless prompt mode with a local
`--plugin-dir`, pass `--trust-folder`; hooks may not run in an untrusted
directory without it. See
[successor mechanics](../skills/successor/references/mechanics.md#hook-reminders)
for the full statement of established routes and unverified surfaces. On Intel
macOS (`x86_64`), native Copilot CLI builds `1.0.128` and `1.0.129` abort in
`dyld` thread-local setup at startup; no minimum CLI version or user downgrade
is required.

Successor observes Copilot's `session-state/<id>/events.jsonl` read-only and
retains root `user.message` `data.content` and provenance, never Copilot's
`transformedContent` additions or hook records. A queued message naming an
earlier root prompt is captured and indexed for reconciliation unless its
content is byte-identical to the `output.reason` of a successful root
blocking `agentStop` hook invocation recorded between the originating root
prompt and the queued message. That exception covers one message identity per
blocking hook invocation. Matching messages with attachments (any `attachments`
value except an absent field or an empty array), no usable identity, or missing
or conflicting stop identities are still captured for reconciliation. Root
`session.info` `rewind` markers at or after `--from-line` are also indexed for
reconciliation while surviving text stays verbatim and strict changed-prefix
refusal protects already-captured bytes; intact `fork` markers add no
limitation (rewind across an automatic compaction remains unverified). See
[original instruction evidence](../skills/successor/references/mechanics.md#original-instruction-evidence).
Applied root manual (`/compact`) and `threshold` (automatic) compaction records
count toward the compaction limit. A compaction Copilot records as failed adds
nothing and leaves existing compaction observability unchanged (neither raising
nor clearing a warning); a root completion with any other unfamiliar result or
trigger does not count and is reported as not established (while succession is
not due, start and prompt reminders say that the compaction limit may not
trigger and that you can request a handoff). Other automatic compaction
triggers remain unverified. Peer ignores Copilot's exact empty-content root
`data.source` `memory` record (observed active repository memory keeps
`data.content` empty and places cited facts only in `transformedContent`; any
other memory record follows the ordinary rules for its delivery and identity).
Only an unrecognized delivery leaves new turns unverified: the turn limit then
will not trigger unless the turns already counted have reached it, and the
user can request a handoff.

The installer records entries it adds in
`.peer-skills-and-workflows-successor-hooks.json` beside each settings file (for
Copilot, in `$COPILOT_HOME` or `~/.copilot`, outside `hooks/`).
Keep these receipts so `unlink` can remove only owned entries. Pre-existing
matching hooks are reused and remain after uninstall. If receipt publication
fails after creating Copilot's `peer-successor.json`, the installer removes
that newly created file only while its device, inode and bytes still match, and
never changes a conflicting receipt. If only temporary-file cleanup fails, `link`
reports failure but keeps the hook file and its receipt; remove the `.tmp` files
it names. While a `.lock` file exists, including one that could not be removed,
`link` and `unlink` refuse to change the hooks or their receipt. Remove the lock
only after confirming that no installer is running, then rerun the same command. A
hard kill (`SIGKILL`) between the two writes can leave an unrecorded file that
a later `link` reuses conservatively without adopting ownership. Rerunning
`link` repairs missing owned entries; after a move it updates owned hooks when
the former skill target is missing. Working installations from another
checkout, changed definitions, malformed settings and overlapping locks are
reported and preserved. For Copilot, `check` and `link` name another checkout
that owns the hooks before giving any advice about the file; unlink there first.
Otherwise they direct an unedited out-of-date or missing file to `link`, and a
foreign, edited or malformed file to restoring the installed definition or
removing the file before `link`. If hook removal fails, skill links remain for
reconciliation. Empty settings files may remain after removal.

If Copilot's receipt is damaged or edited, `check`, `link` and `unlink` refuse
and keep the damaged receipt (and `peer-successor.json`, when present), because
the receipt can no longer show who owns `peer-successor.json`. Restore a valid
receipt if you have one and rerun the command. Otherwise follow these steps,
starting at step 3 if `peer-successor.json` is absent:

1. Read the commands in `peer-successor.json` to see which checkout they name.
   If it is another checkout, resolve the hooks there first.
2. From that owning checkout, compare `peer-successor.json` with the output of
   `node tools/successor.mjs hook-config --engine copilot`. A match means the
   file is unedited, but does not show who placed it. A difference can be an
   edit or only another Node path, so keep the file and inspect it.
3. Remove the damaged receipt. If `peer-successor.json` exists, remove it too
   only if it is Peer's unedited file and you did not place it there yourself.
4. Run `node tools/install.mjs link workflow --engine copilot` to keep using the
   hooks, or rerun the same `unlink` command to finish uninstalling. While
   Copilot shares `~/.agents/skills` with another detected engine, that command
   must select every sharing engine or omit `--engine`; selecting only Copilot
   is refused. The `unlink` removes the remaining workflow skill links and
   leaves a `peer-successor.json` you kept in place.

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
| Linked hooks' ownership receipt | `.peer-skills-and-workflows-successor-hooks.json` beside each engine's settings; for Copilot, in `$COPILOT_HOME` or `~/.copilot` |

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
[Commit gate](https://github.com/corrobora-io/peer-skills-and-workflows/blob/main/docs/development.md#commit-gate) for checks and
[conventional-commit guidance](https://github.com/corrobora-io/peer-skills-and-workflows/blob/main/docs/guidance/conventional-commits.md) for message rules.
