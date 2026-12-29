# iokaio projects

Personal use exclusively on iokaio projects. Preserve the original license.
Push branches only to `iokaio/peer-skills-and-workflows-iokaio`. Keep the standalone
backup read-only. For an authorized upstream PR, branch from `upstream/main`,
review the diff for fork-specific content and open the PR from this fork.
Do not push directly to upstream or publish releases.

Use [Orca ADE setup](docs/orca-ade.md) and [installation](INSTALL.md). Changes
to global links apply to all projects using these profiles. Review hook trust
personally. Project instructions govern implementation and acceptance. Read
applicable `PLAN-GUIDANCE.md` before [planning](skills/peer-plan/SKILL.md).
Use the project's existing evidence and handoff locations.

## Recommended workers

These pairings are suggestions. Follow explicit instructions to the agent
for this task, including a different host, peer, model or effort. Keep
compatible settings for fields left open. A one-off change leaves future
runs and other roles alone. If the requested choice is unavailable, report
the mismatch before dispatch and let the operator choose a replacement.

| Role | Engine and model | Effort |
| --- | --- | --- |
| Planning | Codex Astra 6.3 | High |
| Planning peer | Claude Fable 5.2 | High |
| Implementation | Codex Sol 6.2 | Medium |
| Implementation peer | Antigravity Gemini 4 Neon | Medium |
| R1 | Grok 4.7 | High |
| R2 | Copilot Sonnet 5.5 | High |
| R3 | Fresh Claude Opus 5.5 | High |
| R4 | Fresh Antigravity Gemini 4 Neon | High |
| Both independent adjudicators | Codex Astra 6.3 | Max |
| Investigation | Codex Sol 6.2 | High |

[Defaults](defaults.yaml) use Max for the highest independent reasoning setting.
Ultra enables automatic delegation. Persistent changes task duration. Keep
adjudicators independent. Honor explicit choices and the [configuration
layers](workflow/ORCA.md#configuration). Check live engine, model and effort
support and record what actually ran. Stop on mismatch. Never silently substitute.
A companion's work earns no independent review credit.
