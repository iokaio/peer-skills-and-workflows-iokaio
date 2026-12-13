---
name: peer-plan
description: Draft or revise a project plan using repository guidance, measurable acceptance criteria and an optional independent planning peer. Use for planning before implementation. Use plan-coordinator for execution of an approved supervised phase.
---

# Plan a change

Read the request and applicable project instructions first. Locate the target
Git root, scoped agent instructions, root and applicable scoped `PLAN-GUIDANCE.md`,
current assignment and linked decisions. Read the existing plan before revising it.
When binding is available use [binding](../../workflow/BINDING.md) to check
currency. Inspect relevant code, tests and verification commands. Identify
conflicts or missing decisions that change scope. Do not infer authorization
from historical roadmaps, unchecked boxes or completed campaigns.

Use the project's headings, numbering, storage location, phase boundaries and
approval rules. When it is silent use [the compact planning guide](references/plan.md).
For a small task a short inline plan is sufficient. Respect requests for an
answer in chat. Only persist a plan when requested or required by the project.
Do not start implementation, publish or create a run solely to draft prose.

## Independent planning

Treat planner and peer recommendations as suggestions. An explicit instruction
to plan here or to use a named peer overrides the corresponding recommendation
for this task. For paired planning, use [peer review](../peer-review/SKILL.md) with the
`planner` and `planning-peer` assignments resolved from the target checkout
under [Orca configuration](../../workflow/ORCA.md#configuration). Check the
actual host's settings. If it differs, use the configured planner for the draft
and remain the coordinator, or disclose the mismatch before relying on the work.
Never silently substitute a participant. Use one writer and a fresh read-only
peer. Send both the request, scope, applicable guidance paths, stable criteria
and evidence sources. Have each identify the guidance they actually received.
A missing source or different rubric invalidates the comparison.

Ask the peer to challenge feasibility, missing dependencies, weak checks,
false positives and scope creep. Resolve findings against governing evidence.
Keep the peer-review disagreement limit. Record any unresolved decision for the
operator, with its effect on the plan. Return the plan and review outcome.
Independent planning earns no implementation or formal review credit. Leave
execution to a separately authorized step.
