# Orca ADE setup for iokaio

Give the agent running inside Orca this instruction.

> Install the iokaio peer workflows for the engines on this host. Follow
> INSTALL.md and docs/orca-ade.md in the permanent iokaio clone. Replace
> confirmed Corrabora copies, preserve unrelated settings and report the
> verification results and any approvals I need to make. Do not publish,
> create a PR, or install peer from an upstream marketplace.

## Run on the agent host

1. Work in a permanent clone of `https://github.com/iokaio/peer-skills-and-workflows.git`.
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
3. Install Orca's bundled orchestration prerequisite. For the three Windows
   engines use the commands below, narrowing the agent list to those present.
   Inspect the dry run before installing. Preserve changed skills and report
   skips. Do not use `--force`.

   ```powershell
   orca skills install --skill orchestration --agent codex,claude,antigravity --dry-run --json
   orca skills install --skill orchestration --agent codex,claude,antigravity --json
   orca skills get orchestration
   ```

   The last command verifies the bundled runtime guide. Check the installed
   skill separately. `orca skills install` handles Orca's bundled skills.
   `peer` is an agent plugin for Codex, Claude Code and Antigravity. It has
   no native Orca ADE plugin manifest. Do not run `orca plugin install` on it.
4. Follow [Replace an original installation](../INSTALL.md#replace-an-original-installation).
   Run the migration with `-Preview` first. If it passes, repeat without
   `-Preview`. Use one linked installation across the detected engines. Check both the
   shared Codex and Antigravity skills and Claude's separate directory. Remove
   confirmed upstream packaged duplicates through each engine's own manager.
   The Claude and Antigravity archive catalogs still point to upstream.
   If a packaged plugin is specifically required, see [plugin options](installation.md#plugin)
   and keep the corresponding linked skills and hooks out of that profile.
5. Run `.\install.ps1 doctor -Repo <absolute-project-root>` for an iokaio Git
   checkout. Report the fork path and commit, engine list, replaced entries,
   unresolved conflicts, worker settings and remaining human approvals.
   Never grant hook trust on the user's behalf. In fresh Orca agent sessions,
   ask each engine to locate `peer-review/SKILL.md` and its workflow references
   without launching a peer. Verify the path resolves into the fork. Distinguish
   on-disk checks from actual session verification in the report.
