# Orca ADE setup for iokaio

Give the agent running inside Orca this instruction.

> Install the iokaio peer workflows for the engines on this host. Follow
> INSTALL.md and docs/orca-ade.md in the permanent iokaio clone. Replace
> confirmed Corrabora copies, preserve unrelated settings and report the
> verification results and any approvals I need to make. Do not publish,
> create a PR, or install peer from an upstream marketplace.

## Run on the agent host

1. Work in a permanent clone of `https://github.com/iokaio/peer-skills-and-workflows-iokaio.git`.
   On the iokaio Windows host use `D:\code\Github\peer-skills-and-workflows`.
   Never link a temporary Orca worktree. For WSL, SSH or a paired server, first
   identify where the agents run. Install separately on each requested host.
   Use the same account and config paths as the agent sessions.
2. Follow the installed `orca-cli` skill to select the executable for the
   current session. Commands below show Windows `orca`. Substitute the
   session's `ORCA_CLI_COMMAND` when set. Outside Orca on Linux use `orca-ide`.
   Read `orca skills get orca-cli`, then inspect `orca agent installed --json`
   and `.\install.ps1 doctor`. Compare detected engines with the intended host.
   If the runtime is unavailable, check `orca status --json`. With the app
   closed, local skill installation and filesystem checks still work. Defer
   runtime discovery and fresh-session checks until the app is running.
3. Verify any packaged originals and remove confirmed duplicates using
   [the migration instructions](../INSTALL.md#replace-an-original-installation).
   Review the configured [role table](../IOKAIO.md). From a quiet profile run

   ```powershell
   .\install.ps1 setup-orca -Preview
   .\install.ps1 setup-orca
   .\install.ps1 doctor -Live
   orca skills get orchestration
   ```

   Stop on any failure. Inspect the preview before applying it. The setup
   command checks the live catalog, backs up settings, installs the bundled
   orchestration skill and confirms that no more operations are needed.
   Worker pairings are recommendations. Explicit instructions to the agent
   override them for the task. Check the requested combination before launch.
4. On Windows expect Codex and Claude links and a local Antigravity package
   with one `peer-successor` group. Check `agy plugin list --json`. Antigravity
   may skip Windows junctions. Other hosts default to links. Never add a
   second successor hook source or install this as an Orca IDE plugin.
   Grok and Copilot share Codex skills by default. An explicit `COPILOT_HOME`
   selects a separate directory. Setup keeps Orca hooks and adds a separate
   Copilot successor file. Verify delivery in a new session. Grok has no successor hooks.
   See [migration](../INSTALL.md#replace-an-original-installation).
5. Before starting an owned run, verify that the target project's
   `.peer-skills-and-workflows/` directory is untracked and ignored. With
   project authorization run `node tools/bind.mjs exclude --repo <project-root>`
   to establish its local exclusion. Verify the result before creating run
   records. An unignored directory blocks succession even when the files are
   untracked.
6. Run `.\install.ps1 doctor -Live -Repo <absolute-project-root>` for an iokaio Git
   checkout. Report the fork path and commit, engine list, replaced entries,
   unresolved conflicts, worker settings and remaining human approvals.
   Never grant hook trust on the user's behalf. In fresh Orca agent sessions,
   ask each engine to list its available skills without using tools or
   launching a peer. Expect one copy of each skill in `skills/`. Check `copilot skill list`
   and `grok inspect` where supported. Linked Claude uses `/peer-review`.
   Codex may display `peer:peer-review`. Verify references against the checkout
   or its managed package. Report session discovery separately from doctor.

## Upgrade an Orca host

Run on the host and account that own the existing installation. Resolve the
Orca CLI as in step 2 above. Finish active writes and pause work using the
linked skills before changing the permanent clone. Keep the existing chain,
hook receipts, settings and backups. The links read the checkout immediately.

1. Check `git status -sb` and `git remote get-url origin`. Use the permanent
   iokaio clone on a clean `main` after the update merges. Record `git rev-parse HEAD`
   and run `git pull --ff-only origin main`. If local edits or divergence block
   the update, preserve them and report the conflicting paths or commits.
2. For a host with linked Codex, run the following commands one at a time.
   Omit `-CheckHooks` without Codex. Keep any existing Antigravity mode
   override on all three calls.

   ```powershell
   .\install.ps1 setup-orca -Preview -CheckHooks
   .\install.ps1 setup-orca -CheckHooks
   .\install.ps1 doctor -Live -CheckHooks
   ```

   Without PowerShell use `node tools/setup.mjs` with the same actions and
   `--preview`, `--check-hooks` and `--live`. Stop on a failure. Before applying,
   inspect any package refresh or link replacement in the preview. Preserve
   edited packages and unknown hooks for review. An in-place upgrade needs
   no `-From` argument.
3. Record the new revision and backup location. Verify one source per engine
   as in steps 4 and 6. Report the synthetic hook result separately from
   operator trust and a fresh session's actual reminder. Keep checking
   `observe` explicitly for an active chain until delivery is confirmed.
