# Skill reference

## Writing skills

Use these skills for prose within any task; they need no plan or Orca Run.

| Skill | Use it to |
| --- | --- |
| [clarify-artifact](../skills/clarify-artifact/SKILL.md) | Resolve consequential uncertainty about an artifact's reader, purpose or scope |
| [write-for-humans](../skills/write-for-humans/SKILL.md) | Write explanations, documents and reports people can use |
| [write-for-agents](../skills/write-for-agents/SKILL.md) | Write instructions, task briefs and handoffs a fresh agent can execute |
| [maintain-glossary](../skills/maintain-glossary/SKILL.md) | Resolve consequential vocabulary ambiguity and maintain project meanings |
| [record-decision](../skills/record-decision/SKILL.md) | Record or revise decisions as ADRs, or migrate existing records when asked |
| [write-issue](../skills/write-issue/SKILL.md) | Write bug reports, proposed changes and exploratory issues with observable completion criteria |
| [write-pr](../skills/write-pr/SKILL.md) | Explain the actual change and verification, accounting for associated issue criteria |

The audience skills apply [shared writing guidance](writing-guidance.md)
and load one another for mixed artifacts. Load the appropriate skill before
drafting or substantially revising prose; use clarification when unresolved
reader, purpose or scope would materially change it.

`record-decision` honors explicit recording requests and repository requirements.
Offer an unsolicited ADR only when reversal would be costly, the choice would
surprise a future reader without its context, and a real trade-off exists.
Records preserve context, rationale, alternatives and consequences without
inventing acceptance or implying delivery. The [ADR format](guidance/adr-format.md),
[glossary format](guidance/glossary-format.md) and
[adoption guidance](guidance/record-format-adoption.md) own record structure
and revision rules.

## Peer review

Ask to “conduct a peer review” for [peer-review](../skills/peer-review/SKILL.md).
The host and one fresh, read-only companion assess the same work independently,
then seek explicit agreement. The existing writer applies agreed corrections
within its authority. Unresolved disagreement returns to the operator after at
most three paired discussion rounds.

## Peer decision making

Ask to “resolve this decision with a peer” for
[peer-decision-making](../skills/peer-decision-making/SKILL.md). Two peers compare
options and return a joint recommendation with its reason, trade-off and
material uncertainty, or both positions when they cannot agree.

## Peer implementation

Ask to “implement this with a peer” for
[peer-implementation](../skills/peer-implementation/SKILL.md). Two authorized writers
alternate checks and implementation on shared work until both assess the result
as complete. Non-executable work uses explicit inspection conditions.

The peer skills need Orca, but no plan or workflow binding. Companion selection
follows [peer-review's field precedence](../skills/peer-review/SKILL.md#establish-the-review):
explicit operator choices per field, then compatible `peer-companions` user
participant defaults when available, then Claude↔Codex fallback (while other
unmapped host engines such as Antigravity and Copilot ask the operator rather than
guessing), deriving any still-unsupplied model and effort for the chosen
engine. Peer agreement preserves
existing execution, publication and formal review gates. The skills own their
protocol; [acceptance scenarios](https://github.com/corrobora-io/peer-skills-and-workflows/tree/main/tests/skills/scenarios) exercise
its boundaries.

## Context succession

Use [successor](../skills/successor/SKILL.md) to enable automatic context replacement
for the current task, or request an immediate handoff by asking for “successor now”.
The default thresholds are 3 completed compactions or 40 turns. Successors
inherit the task's decisions, authority and unfinished work. Succession must be
enabled explicitly; discussing context limits does not enable it. Handoffs
retain task-scoped original messages in chain records that persist after the
task ends; treat those records as potentially sensitive.

The plugin and the linked workflow set provide
succession hooks for Claude, Codex, Antigravity and Copilot.
Review new or changed Codex definitions in `/hooks` and
verify live delivery for the active engine.

On Copilot, applied root manual (`/compact`) and `threshold` (automatic)
compactions count toward the compaction limit. A compaction Copilot records as
failed adds nothing and leaves existing compaction observability unchanged
(neither raising nor clearing a warning); any other unfamiliar root compaction
result or trigger does not count and is reported as not established. If the log
contains a message Peer does not recognize, new turns stop counting. The turn
limit then will not trigger unless the turns already counted have reached it;
the reminder says so, and you can request a handoff. Peer ignores Copilot's
exact empty-content root memory record (including observed active repository
memory, which places cited facts only in `transformedContent`). Copilot
reminders are unavailable on Windows, and some surfaces—including other
automatic compaction triggers and unguided Orca handoff—remain unverified. See
[installation](installation.md) and the
[mechanics reference](../skills/successor/references/mechanics.md).

## Supervised plan workflow

Use these skills when running a repository plan through supervised Orca workers.
The coordinator dispatches fresh workers and reports each review outcome at the
operator gate. A review wave has four direct reviewers; findings go to two peer
adjudicators before the report. [The process](../workflow/PROCESS.md) defines
execution releases; [Review](../workflow/REVIEW.md) defines the rotation.

| Skill | Role |
| --- | --- |
| [bind-agent-workflow](../skills/bind-agent-workflow/SKILL.md) | Establish, refresh or check the operator's local binding to a checkout |
| [plan-coordinator](../skills/plan-coordinator/SKILL.md) | Coordinate workers, records and operator decisions |
| [plan-responsible-party](../skills/plan-responsible-party/SKILL.md) | Implement, correct or land authorized work, alone or in an operator-directed pair |
| [plan-reviewer](../skills/plan-reviewer/SKILL.md) | Review one assigned quality set without editing |
| [review-adjudicator](../skills/review-adjudicator/SKILL.md) | Independently assess findings and reconcile with an equal peer |
