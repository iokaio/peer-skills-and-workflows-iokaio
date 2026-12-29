# Install the iokaio peer workflows

Use this fork for personal iokaio projects. Keep one permanent clone on the host
that runs your agents. Linked skills and hooks are user-wide and remain dependent
on that path. An install affects other projects opened with the same profiles.
Use separate profiles or a separate OS account if you need isolation.

**For an Orca ADE agent, follow [the Orca instructions](docs/orca-ade.md).**
Codex and Claude Code use links. On Windows the installer uses the local
`plugins/peer` package for Antigravity because its CLI can skip junctions.
On other hosts Antigravity defaults to links. Use one mode per engine.
Copilot and Grok use the shared Codex skills by default. An explicit `COPILOT_HOME`
selects a separate skill directory. Setup manages Copilot successor hooks in
`hooks/peer-successor.json` under the Copilot home and preserves other hook files.
Grok gets no successor hooks.

## Start here

Use Git 2.31+ and Node 22+ (22.13+ with working `node:sqlite` for Antigravity).
No npm install, build, release, administrator access or GitHub publication is
needed for normal use. Run as the account that starts the agents.

```powershell
git clone https://github.com/iokaio/peer-skills-and-workflows-iokaio.git
Set-Location peer-skills-and-workflows-iokaio
.\install.ps1 doctor
```

For an existing clone, keep its directory in place so installed links still work.
Check `git remote get-url origin`. If it points to the former standalone repository,
switch it to the fork before updating.

```powershell
git remote set-url origin https://github.com/iokaio/peer-skills-and-workflows-iokaio.git
git pull --ff-only
```

The wrapper checks that `origin` identifies `iokaio/peer-skills-and-workflows-iokaio`
and expects a regular clone with its own `.git/config`.
Use `node tools/setup.mjs doctor` on any supported platform without PowerShell.
Actions take the same names. Use `--from`, `--repo` and `--preview` for the Node CLI.

The first diagnostic normally exits 1 on a new machine. It checks the generated
payload, detected engines, links, hook definitions, common plugin locations,
Orca executable and installed orchestration skill. It reports the configured
plan workers and where their defaults came from. Pass `-Repo <project-root>`
for project overrides. It cannot establish model availability, hook trust,
runtime access or which skills a running agent has loaded.

For a detected Codex engine, add `-CheckHooks` to `doctor` or `setup-orca`
(`--check-hooks` in Node). The check runs this checkout's linked commands
in a temporary registered session through PowerShell on Windows or `sh`
elsewhere. It checks both reminders, Stop continuation and loop prevention,
and rejection of a different transcript. Windows also exercises extended
paths. The check removes the temporary session and leaves real counters,
settings and trust alone. Setup runs the check before writing changes.
Doctor reports installed definitions separately. Verify delivery in a real
session using [successor mechanics](skills/successor/references/mechanics.md#hook-reminders).

## Orca setup

For an existing installation, follow [Upgrade an Orca host](docs/orca-ade.md#upgrade-an-orca-host).
The PowerShell entry point is unchanged. Direct Node callers should use
`tools/setup.mjs` after updating the checkout.

From the permanent clone with Orca running, run `.\install.ps1 setup-orca -Preview`.
Review proposed changes and stop any other sessions using the old links.
Run `.\install.ps1 setup-orca` and then `.\install.ps1 doctor -Live`.
Use `node tools/setup.mjs setup-orca` and `doctor --live` without PowerShell.
Setup checks live models for all assigned roles and detects a single old
linked checkout. It backs up affected hook settings, receipts and a link
manifest under `~/.agents/.iokaio-backups` before changing them. It installs
Orca orchestration for the selected engines and verifies the linked skills.
Keep backups local. If needed, use the manifest to restore original links and
reconcile settings with subsequent edits. It never modifies hook trust.
The ordinary doctor runs offline. Live checks require the local Orca runtime.
Missing recommendations produce warnings. Override them in the task prompt
before dispatch. To check a one-off override, run
`.\install.ps1 doctor -Live -Assign 'planning-peer=opus-high'`. Define a
temporary profile with `-WorkerProfile 'guest=agent,model,effort'` and use
`-Assign 'planning-peer=guest'`. Node accepts repeated `--profile` and
`--assign` options. Explicit unavailable choices fail live validation.

### Windows Antigravity

Keep `agy` on PATH. The installer checks the full package contents and
`agy plugin list --json`. It removes only owned Antigravity linked hooks.
To do that separately, run `.\install.ps1 unlink-hooks -Engine antigravity -Preview`,
then repeat without `-Preview`. Shared links stay intact. The Node equivalent
is `node tools/setup.mjs unlink-hooks --engine antigravity`.

An exact manual package is accepted. Run `update` to record its fingerprint.
If an older manual copy has no receipt, first verify its source and preserve
any local edits. For a confirmed disposable iokaio copy, run
`agy plugin install ./plugins/peer` once from this clone, then `update`.
Subsequent updates refresh an unchanged managed package automatically.
Use `-Antigravity linked` or `-Antigravity packaged` (`--antigravity` in Node)
consistently to override the platform choice. Remove a verified package with
`agy plugin uninstall peer` before switching back to linked mode.

## Replace an original installation

1. Stop work using the old hooks. Keep the old checkout for recovery. Record the
   existing plugin sources, versions and scopes. Back up the affected user
   settings and hook receipts before switching. Respect absolute `CODEX_HOME`
   and `CLAUDE_CONFIG_DIR` overrides.
2. Check each detected engine's plugin manager. For a packaged installation,
   confirm it came from `corrabora/peer-skills-and-workflows` using its registered
   marketplace URL or install records. A matching name or cache alone is
   insufficient. Remove only confirmed original copies in their installed scope.
   The commands below cover the usual user installations. Remove a Corrabora
   marketplace only if no other plugin needs it. Preserve unrelated entries.

   | Engine | Remove confirmed original | Remove unused original marketplace |
   | --- | --- | --- |
   | Codex | `codex plugin remove peer@peer` | `codex plugin marketplace remove peer` |
   | Claude Code | `claude plugin uninstall peer@peer` | `claude plugin marketplace remove peer --scope user` |
   | Antigravity | `agy plugin uninstall peer` | No marketplace step |

   The wrapper never deletes a cache. Claude versions marked `.orphaned_at`
   with no registration in `installed_plugins.json` produce a warning.
   Restart sessions still holding the old plugin. Resolve other conflicts
   through the plugin manager before proceeding.
3. For existing linked skills, use the original checkout path shown by `doctor`.
   This example uses the original Windows clone on the iokaio workstation.

   ```powershell
   .\install.ps1 migrate -From "$HOME\source\repos\corrabora\peer-skills-and-workflows" -Preview
   .\install.ps1 migrate -From "$HOME\source\repos\corrabora\peer-skills-and-workflows"
   ```

   Inspect the first command's proposed changes before running the second.
   A successful preview covers links and hooks. Run `doctor` separately for
   Orca readiness.

   Migration verifies the original Git remote, checks destinations and previews
   hook changes before writing. It retargets matching links and replaces exact
   installer-owned hooks using their receipts. It also installs missing skills.
   After checking the shared links it removes confirmed old junctions in
   `~/.copilot/skills` and `~/.grok/skills`. Unknown copies are preserved.
   No code runs from the old clone. Unknown directories, edited hooks or other
   owners need inspection. Never force-delete a skills directory. If interrupted,
   correct the reported issue and rerun the same migration. Each link and hook
   file is updated separately.
4. For a fresh host or after removing a packaged copy with no old links or
   hook receipts, run `.\install.ps1 install` instead.

## Verify and update

- Follow [Orca ADE setup](docs/orca-ade.md) for peer work. Missing Orca support
  is a warning during linking and fails `doctor`. Writing alone needs no Orca.
- Run `.\install.ps1 doctor` again. Expect exit 0 for full readiness on disk.
  Review the [Codex session instructions](README.md#codex-environment) and
  merge them with existing instructions. Review changed hooks in `/hooks`
  personally. Start fresh sessions, confirm one copy of each skill and verify
  readable references. Refresh any changed project bindings before resuming work.
- To update a clean clone, run `git pull --ff-only`, then `.\install.ps1 update`
  and `.\install.ps1 doctor`. Update rechecks the current checkout and repairs
  its installation. It never fetches, resets local changes or publishes.
- To remove a packaged Antigravity installation, run `agy plugin uninstall peer`.
  To remove this linked installation, run `node tools/install.mjs unlink` from
  this fork. For recovery, restore the prior links from the known previous
  checkout or reinstall the recorded plugin through its manager. Reconcile
  settings with backups, preserving later edits.
- Maintainers changing shipped files should [regenerate the payload](README.md#verify)
  and commit it alongside the sources. The installer and verification gate
  reject drift. For engine-specific details see [installation reference](docs/installation.md).
