# Orca ADE setup for iokaio

Give the agent running inside Orca this instruction.

> Install the iokaio peer workflows for the engines on this host. Follow
> INSTALL.md and docs/orca-ade.md in the permanent iokaio clone. Replace
> confirmed Corrabora copies, preserve unrelated settings and report the
> verification results and any approvals I need to make. Do not publish,
> create a PR, or install peer from an upstream marketplace.

## Run on the agent host

1. Work in a permanent clone of `https://github.com/iokaio/peer-skills-and-workflows-private.git`.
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
   Review the configured [role table](../IOKA.md). From a quiet profile run

   ```powershell
   .\install.ps1 setup-orca -Preview
   .\install.ps1 setup-orca
   .\install.ps1 doctor -Live
   orca skills get orchestration
   ```

   Stop on any failure. Inspect the preview before applying it. The setup
   command verifies live assignments, backs up settings, installs the bundled
   orchestration skill where needed and migrates recognized links and hooks.
   Grok and Copilot are review workers. They receive explicit review briefs
   and paths to the canonical references. The native linked hook targets are
   Claude, Codex and Antigravity. Do not install this as an Orca IDE plugin.
4. Use one linked installation across the detected engines. Check both the
   shared Codex and Antigravity skills and Claude's separate directory. Remove
   confirmed upstream packaged duplicates through each engine's own manager.
   The Claude and Antigravity archive catalogs still point to upstream.
   If a packaged plugin is specifically required, see [plugin options](installation.md#plugin)
   and keep the corresponding linked skills and hooks out of that profile.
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
   ask each engine to locate `peer-review/SKILL.md` and its workflow references
   without launching a peer. Verify the path resolves into the fork. Distinguish
   on-disk checks from actual session verification in the report.
