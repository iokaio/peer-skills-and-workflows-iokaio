# Default iokaio plan

Adopt the project's own structure when present. Otherwise use the headings
below. Scale the detail with risk and uncertainty. Keep identifiers stable
through review and distinguish proposed checks from results already observed.

## Outcome and scope

Name the user-visible outcome, current behavior, affected consumers and
non-goals. Link the current assignment and governing constraints. Separate
decisions already made from assumptions and open choices.

## Milestones

Describe dependencies, responsible role and handoff for each deliverable.
Detail the next independently verifiable slice. Keep later work at outcome
level until its prerequisites are settled. Include any generated copies,
registrations, documentation or deployment inputs that change with the source.

## Acceptance and evidence

| ID | Expected observable outcome | Check and independent expectation | What passing proves and leaves open |
| --- | --- | --- | --- |
| A1 | Describe what a real consumer can do | Give an applicable command or scenario and its expected result | Name the evidence and its limits |

Include failure cases and regressions. Run cheap checks before expensive ones.
Zero selected cases, a skipped check or unavailable dependency is not a pass.
For integration work include the actual consumer path. A successful build
alone cannot establish delivery to an agent or a user.

## Decisions and handoff

State any stop condition, approval, recovery action or deferred item. For each
follow-up record the trigger, owner and evidence needed to close it in the
project's existing tracking location. Leave enough context for a fresh session.
