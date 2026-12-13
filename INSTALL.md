# Install the iokaio peer workflows

Use this fork for personal iokaio projects. Keep one permanent clone on the host
that runs your agents. Linked skills and hooks are user-wide and remain dependent
on that path. An install affects other projects opened with the same profiles.
Use separate profiles or a separate OS account if you need isolation.

**For an Orca ADE agent, follow [the Orca instructions](docs/orca-ade.md).**
Use the linked installation for Codex, Claude Code and Antigravity. It supplies
the 17 skills, workflow files, runtime tools and successor hooks. Installing
a second copy of the `peer` plugin can duplicate skills and hook execution.

## Start here

Use Git 2.31+ and Node 22+ (22.13+ with working `node:sqlite` for Antigravity).
No npm install, build, release, administrator access or GitHub publication is
needed for normal use. Run as the account that starts the agents.

```powershell
git clone https://github.com/iokaio/peer-skills-and-workflows-private.git
Set-Location peer-skills-and-workflows-private
.\install.ps1 doctor
```

Reuse an existing clone if available. Confirm `git remote get-url origin`
identifies `iokaio/peer-skills-and-workflows-private`. The wrapper checks the clone's
local origin and expects a regular clone with its own `.git/config`.
Use `node tools/ioka.mjs doctor` on any supported platform without PowerShell.
Actions take the same names. Use `--from`, `--repo` and `--preview` for the Node CLI.

The first diagnostic normally exits 1 on a new machine. It checks the generated
payload, detected engines, links, hook definitions, common plugin locations,
Orca executable and installed orchestration skill. It reports the configured
plan workers and where their defaults came from. Pass `-Repo <project-root>`
for project overrides. It cannot establish model availability, hook trust,
runtime access or which skills a running agent has loaded.

## Orca setup

From the permanent clone with Orca running, run `.\install.ps1 setup-orca -Preview`.
Review proposed changes and stop any other sessions using the old links.
Run `.\install.ps1 setup-orca` and then `.\install.ps1 doctor -Live`.
Use `node tools/ioka.mjs setup-orca` and `doctor --live` without PowerShell.
Setup checks live models for all assigned roles and detects a single old
linked checkout. It backs up affected hook settings, receipts and a link
manifest under `~/.agents/.iokaio-backups` before changing them. It installs
Orca orchestration for the selected engines and verifies the linked skills.
Keep backups local. If needed, use the manifest to restore original links and
reconcile settings with subsequent edits. It never modifies hook trust.
The ordinary doctor runs offline. Live checks require the local Orca runtime.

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

   The wrapper flags nonempty standard plugin caches for review. It never
   deletes a cache. If the origin is unclear, or a cache remains after removal,
   resolve that engine's installation through its manager before proceeding.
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
- To remove this linked installation, run `node tools/install.mjs unlink` from
  this fork. For recovery, restore the prior links from the known previous
  checkout or reinstall the recorded plugin through its manager. Reconcile
  settings with backups, preserving later edits.
- Maintainers changing shipped files should [regenerate the payload](README.md#verify)
  and commit it alongside the sources. The installer and verification gate
  reject drift. For engine-specific details see [installation reference](docs/installation.md).
