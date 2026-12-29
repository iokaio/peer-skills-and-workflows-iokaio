# Increment 2: Native plugin, catalog and linked installer

**Delivered.** This increment builds on
[Plan 007, Increment 1](01-portability-binding-and-harness.md) and follows
[operator decisions 1–3](00-copilot-support.md#operator-decisions).
[Delivered evidence](#delivered-evidence) maps each acceptance boundary to its
tests and native observations on Copilot CLI `1.0.117`.

## Outcome

A macOS user can install Peer from a Git-backed Copilot CLI marketplace or
link a development checkout, tell which copy a session will use, update it
and remove it without damaging another engine's setup. Both routes must
keep Claude Code and Antigravity hooks out of Copilot sessions.

The plugin and full linked installation expose the same sixteen skills.
Fifteen are supported on Copilot. The shared package includes `successor`,
but Copilot session capture, reminders and handoff belong to
[Plan 007, Increment 3](00-copilot-support.md#delivery-by-increment).
Keep Copilot opt-in for behavioral tests. The verified platform and standing
engines stay as defined in the overview.

## Marketplace installation

Define one entry, `peer@peer`, in the repository's
`.github/plugin/marketplace.json`. Give the marketplace an owner and the
entry the relative source `./plugins/peer`. Author `.github/plugin/plugin.json`
with `name` set to `peer` and a nonempty description. Use the default
`skills/` directory. Omit a version on both the entry and the manifest
because the marketplace can advance independently of an archive release.

The [payload generator](../../../tools/lib/plugin-payload.mjs) copies the
manifest to `plugins/peer/.github/plugin/plugin.json` and leaves the catalog
at the repository root. Keep a single payload. Extend the
[package checks](../../../tools/lib/plugin-package.mjs) to reject a missing,
misplaced or shadowed declaration, unexpected fields, a different source
or skill set, and any active Copilot hook. In particular, keep the portable
`.plugin/` declarations, root `plugin.json`, `hooks/hooks.json` and symlinks
out of the payload. Check the repository for catalogs that take precedence
over the proposed one.

### Hook isolation

Selecting the Copilot manifest closes the Claude manifest fallback, but
the [Copilot plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
also lists root `hooks.json` as a default hook location. Antigravity needs
that file. Start with no hook declaration and test what the supported CLI
actually loads. If it discovers another engine's handlers, use an explicit
Copilot-only empty hook file **only if** the CLI demonstrably replaces
default discovery with that file. Include the override in generation,
validation and source identity. If neither layout isolates hooks, stop
and return the packaging choice to the operator. Disabling all hooks would
hide the defect and disable the user's own hooks.

**Outcome.** Without a declaration, Copilot CLI `1.0.117` read the payload's
root `hooks.json` for both a marketplace install and a `--plugin-dir` mount.
It rejected the Antigravity file only because that file's shape is not
Copilot's (`hooks must be an object`). A valid Copilot-shaped file at the same
path was registered. The manifest therefore declares `./hooks/copilot.json`,
which holds `{"version": 1, "hooks": {}}`. With that declaration the error
disappeared, and even a valid root `hooks.json` was no longer registered: the
declaration replaces default discovery. Package validation requires exactly
this declaration and an empty `hooks` object.

### Updates and identity

Distinguish refreshing a marketplace from updating an installed plugin.
Establish which steps advance the loaded copy and when a new session sees
it. A local directory marketplace on Copilot CLI `1.0.117` loaded the
directory in place. Editing it cannot demonstrate a Git update.

Run the installed copy's `tools/bind.mjs inspect --repo <checkout>` and report the source
path, digest scope and `workflowSource.digest`. Include the Copilot manifest,
catalog where present and any override in the
[workflow source identity](../../../tools/lib/bind.mjs). A change confined
to any one of those files must change the identity. An installed payload
without the catalog remains valid. The digest identifies the covered files.
It neither pins the download nor identifies every byte in a release archive.

Preserve the existing catalog sources, manifest versions, hooks and
[release checks](../../../tools/lib/release-workflows.mjs) for the other
engines. This increment changes the bytes of the next archive. Leave
published pins and the versioned release process alone. A Codex user may
need to review hook trust again after the payload changes.

## Linked installation

Add `copilot` to the [installer descriptors](../../../tools/lib/install-engines.mjs).
The descriptor resolves its configuration and skill directories and whether
it shares them for the current invocation. The [installer](../../../tools/install.mjs)
keeps its existing `link`, `check`, `unlink`, set selection, repeatable
`--engine` and `--engine all` behavior.

| Environment | Configuration | Link destination | Also check |
| --- | --- | --- | --- |
| `COPILOT_HOME` unset | `~/.copilot` | `~/.agents/skills` | Same names in `~/.copilot/skills` |
| Absolute `COPILOT_HOME` | That directory | `$COPILOT_HOME/skills` | Aliases of the destination |

With a separate absolute `COPILOT_HOME`, Copilot CLI `1.0.117` neither listed
nor loaded skills from `~/.agents/skills` in controlled tests, so shared links
are not another provider there. Setting `COPILOT_HOME` to `~/.copilot` itself
was not tested natively; the installer still treats it as an absolute home, and
users who set it should check effective sources with `copilot skill list --json`.
Both rows also check for a local Peer plugin.

Detect Copilot by its CLI on `PATH`, its active configuration directory or
checkout-owned links in a dedicated scope. Shared links alone cannot
identify the engine. Preserve orphaned shared links as candidates for
`check` and `unlink` after CLI removal, without selecting a new engine
for `link`. Explicit selection works without the CLI.

Reject an empty, relative or ambiguous override before mutation when
Copilot needs to be resolved. Never silently redirect it to the default home. An unrelated
explicit operation that needs no Copilot scope stays independent. Show
the effective destination. Count each physical directory once, including
aliases shared with another engine. Preserve the existing distinction
between usage errors (exit 2) and failed checks or unsafe operations (exit 1).

Keep the [existing set and ownership rules](../../installation.md#linked-checkout).
Writing-only installs link seven skills. Workflow installs include their
writing dependencies. For Copilot, report that succession is unsupported
when workflow support is selected. Create, check and remove no Copilot
hook definitions or ownership receipts. In mixed calls only the selected
hook-bearing engines manage hooks. Only Codex selection prints Codex setup.

### One active provider per skill

Two engines reading the same link is normal. Two providers offering the
same skill to one session make the source uncertain. Handle both cases
without choosing a winner by presumed search order.

- **Local checks.** Keep installer operations independent of a running CLI,
  network access and session logs. For Copilot, report colliding skill paths,
  other known link locations and signs of a local Peer plugin. Distinguish
  a broken or foreign target at a required link (failed check) from another
  possible provider (warning with inspection steps). An inactive home or
  plugin directory alone cannot establish a conflict in a live session.
- **Session checks.** Compare `copilot plugin list --json` and
  `copilot skill list --json` with the expected source and path in the
  intended home and project, including any `--plugin-dir` mounts. A listing
  can hide a shadowed copy. Confirm where the skill actually loaded from.
  Resolve competing or unknown providers before claiming a supported setup.
  The user can disable the unwanted plugin or explicitly unlink the owned
  copy. The installer must leave other checkouts' files and the user's
  plugin settings alone.
- **Removal.** Before removing an owned link, apply the
  [shared-directory guard](../../installation.md#linked-checkout) to all
  detected, unselected engines, including Copilot. For example, a Codex-only
  unlink now refuses if it would take shared skills away from detected
  Copilot. Name the affected engines and path. Refuse indeterminate sharing
  before changing links, hooks or receipts. Keep the no-owned-removal case
  a no-op for this guard. To remove shared links intentionally, select all
  affected engines. To clean up a previous custom home, rerun with that
  environment. Never search arbitrary previous homes.

## Acceptance and verification intent

The following scenarios distinguish delivery from a package that merely
lists its skills. Use isolated homes and disposable repositories. Retain
CLI versions, candidate and installed identities, expected and observed
results and relevant traces in review evidence.

| Boundary | Evidence required before landing |
| --- | --- |
| Package and identity | Extend the package, payload, distribution and [source identity tests](../../../tools/test/bind-plugin-source.test.mjs). Mutate one declaration at a time, introduce a higher-priority catalog, drop a hidden directory and redirect a hook. Detect each defect. Verify the generated and unpacked copies retain the manifest and resolve all skill references and bundled tools. |
| Git marketplace | Over a real Git transport, install commit A, publish distinguishable B to the fixture, refresh and update, then verify the loaded path and content in a fresh session. Exercise a failed update, inspect what remains active, then disable, enable and uninstall. A controlled HTTPS or SSH remote can prove that transport. Claim GitHub-specific behavior only after observing it there. |
| Hook isolation | Exercise the marketplace install, a direct `--plugin-dir` mount and linked use with hooks enabled. Observe registration and execution at session start, prompt submission and stop. Require a harmless witness to fire on the same events in the same session. Verify no Peer handler loads or runs. A missing witness makes the result inconclusive. |
| Installer | Use the [engine tests](../../../tools/test/install-engines.test.mjs) and [support tests](../../../tools/test/install-support.test.mjs) for auto, explicit, repeated, mixed and all-engine selections. Cover unset, explicit default, custom, empty and relative homes, a changed home, removed CLI, identical, symlink and case aliases, absent paths and lookup errors. Check both exit status and filesystem effects, including untouched neighboring hooks and receipts after refusal. |
| Link ownership | Link twice, move the checkout and repair a dangling link. Preserve a working foreign link. Unlink the workflow set and verify writing remains. Remove the last owned shared link with every affected engine selected, then repeat the no-op. Confirm that a Copilot-only operation never edits other engines' settings. |
| Effective provider | Try both link destinations, a same-named personal skill, a plugin alongside shared links created by Codex, a disabled plugin and a project override. Check diagnostics against native inventory and actual loading. Remove one provider deliberately and confirm the intended copy works alone. |
| Skill behavior | Verify the full inventory and resolution of all fifteen supported skills. Under [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4), exercise representative success and boundary cases through the installed plugin and each linked scope. Include a writing skill that reads a bundled reference and a workflow skill that resolves a bundled tool. Attribute execution to the installed copy. |
| Other engines | Preserve Claude Code and Antigravity archive selection and Codex Git selection. Exercise package and release checks with changed candidate bytes, including refusal of a stale digest. Verify each engine still selects its own hooks. Use native evidence wherever loading changes or inspection cannot establish unchanged behavior. |

The [Increment 1 harness](../../../tests/skills/README.md) isolates personal
skills and plugins and disables hooks. Keep it for the behavior it exercises.
Use separate native sessions for actual installation and hook evidence.
An unavailable required execution leaves the corresponding gate open.

## Delivered evidence

Offline tests run in `node tools/verify.mjs`. Native observations used Copilot
CLI `1.0.117` on macOS x64 with auto-update disabled, a disposable
`COPILOT_HOME`, disposable Git repositories and the `gpt-6.1-terra` model. The
repeated marketplace lifecycle, the registration inventories and the later
sessions also used a disposable `HOME`. The first marketplace lifecycle and the
retained marketplace (s1) and `--plugin-dir` (l10) sessions inherited the
operator's `HOME`. A user-level witness hook and a logging `node` wrapper on
`PATH` recorded which handlers ran.

| Boundary | Offline tests | Native observation |
| --- | --- | --- |
| Package and identity | [package tests](../../../tools/test/plugin-package.test.mjs): the Copilot contract test and the drift mutations for a shadowing `.plugin/` catalog or manifest, a catalog copied into the payload, a version on either declaration, a different source, a missing or redirected hook declaration and an active Copilot hook; [source identity tests](../../../tools/test/bind-plugin-source.test.mjs) for each Copilot file and a payload without the catalog; payload parity, archive and release tests with the new files | The installed copy kept the manifest and empty hook file. `tools/bind.mjs inspect` on it reported the installed path, `all-files` scope and a digest that changed with the payload. |
| Git marketplace | none (native) | A loopback smart-HTTP `git http-backend` remote served commits A and B. `marketplace update` left A installed; `plugin update` installed B, and a fresh session read B's marker. With the remote stopped, both updates exited 1 and B stayed active. Disable removed the skills, enable restored all sixteen, and uninstall and marketplace removal left none. The lifecycle passed again under two disposable `HOME`s, and each clone stayed in that home's `Library/Caches/copilot/marketplaces/`. The first run had written its clone to the operator's cache. GitHub transport was not exercised. |
| Hook isolation | Package mutations above | Before the declaration: [Outcome](#hook-isolation). With it, `/env` on the marketplace install, `--plugin-dir ./plugins/peer`, linked skills with `COPILOT_HOME` unset and a dedicated linked home listed sixteen Peer skills from the expected source and only the witness hook on all four events. Their loader logs showed no hook errors. Fresh `copilot -p` sessions on the same kinds of route recorded `sessionStart`, `userPromptSubmitted`, `agentStop` and `sessionEnd` from the witness in the same session, and the `node` wrapper recorded no `successor.mjs` call. |
| Installer | [engine tests](../../../tools/test/install-engines.test.mjs) for Copilot scopes, unset, explicit default, custom, empty, padded and relative homes, unrelated explicit engines, link aliases and lookup errors, plus the existing auto, explicit, repeated, mixed and all-engine selections; [support tests](../../../tools/test/install-support.test.mjs) | Linking with `COPILOT_HOME` unset and with an absolute home produced all sixteen skills in `copilot skill list --json`, from `personal-agents` and `personal-copilot` respectively. |
| Link ownership | Engine tests for repeat links, `unlink workflow` keeping writing, orphaned shared links, the no-op unlink, Codex-only and Copilot-only refusals and the combined selection; the seeded engine test `copilot-only operations preserve other engines settings, receipts and skill links across separate and default homes`, which runs Copilot-only link, check and unlink with a separate absolute `COPILOT_HOME`, at the default home beside Codex, Claude and Antigravity, where unlink refuses, and at the default home beside Claude alone, and confirms after each command that other engines' settings, receipts and skill links are unchanged; existing move, repair and foreign-link tests | Covered offline; the native runs used the installer only to create links. |
| Effective provider | Engine tests for overlap warnings, no shared-link warning under an absolute `COPILOT_HOME` and the failed check with a foreign occupant | Copilot listed one provider per name. Marked sessions on shared links created by `link --engine codex` loaded `write-for-humans` from the personal skill in `~/.copilot/skills` over the shared link, and from the shared link over an enabled or a disabled Peer plugin. Each recorded the skill source and the winning copy's marker. A project skill was listed ahead of personal skills. `check --engine copilot` warned about the personal skill and the installed plugin. After uninstalling the plugin, it no longer warned, and a session loaded the linked copy. With a populated, separate absolute `COPILOT_HOME`, a session loaded that home's `write-for-humans`, and a skill present only in `~/.agents/skills` was not found. An explicit `COPILOT_HOME` of `~/.copilot` was not tested. |
| Skill behavior | Package reference resolution for every skill | Each route listed sixteen skills. Through the installed plugin, `--plugin-dir`, linked `~/.agents/skills` and linked `$COPILOT_HOME/skills`, `write-for-humans` read its bundled `references/writing-guidance.md` from the selected copy. Through the installed plugin, with only `peer@peer` installed and no tool path in the prompt, `bind-agent-workflow` loaded with skill source `plugin` and plugin `peer`, ran the installed `tools/bind.mjs inspect --repo .` and created no files. The linked routes ran it from their own copy. A project override was selected over the linked copy. |
| Other engines | Existing Claude, Codex and Antigravity package, payload, release and archive tests, including refusal of a stale digest after payload bytes change | No engine's loading path changed. The payload gained only Copilot-specific files. |

Limits: `view` events on the selected copy's
`references/writing-guidance.md` attribute the reference reads in s1
(marketplace), l10 (`--plugin-dir`), l11 (linked, `COPILOT_HOME` unset) and
l13 (dedicated linked home). The session answers corroborate them. The
tool-level attribution comes from the logged `node` command. An earlier
marketplace session, l09, failed to load `bind-agent-workflow`. Its fixture
most likely lost the plugin registration while rewriting Copilot's managed
`config.json`, and its model then ran the tool through a shell. The repeat left
that file untouched. Copilot keeps marketplace clones in
`~/Library/Caches/copilot/marketplaces/`, which follows `HOME`, not
`COPILOT_HOME`. Copilot's auto-update replaced the command-line binary during
the native runs; that build failed to start on this machine. Later sessions
used a separately installed `1.0.117` with auto-update disabled.

## Exit criteria

Replace the interim [installation warning](../../installation.md) with the
verified routes, prerequisites, update and removal steps, overlap recovery,
hook limitations and tested versions. Explain how to retire an older copy
that selected the Claude manifest. Keep unsupported platforms and routes
explicit. Regenerate the payload and check its parity with the source.

Map the criteria to named tests and native scenarios, complete the
[repository verification and review requirements](../../../PLAN-GUIDANCE.md#verification),
and update the overview and this document together in the delivery commit.
No version bump, publication or Copilot succession work belongs to this
increment.

Proposed landing subject — `feat(copilot): add native plugin, Git catalog and linked installation`
