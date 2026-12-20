# Review and multi-agent work

When one agent derives the requirement, writes the code, and writes the tests, a misunderstanding produces a wrong specification, a wrong implementation, and passing tests that agree with each other. Independent review exists to break that correlation.

## Independent contract review

Use at Tier 2 when available and at Tier 3 whenever a second agent or person is available.

1. **Reviewer derives first.** Before reading the implementer's contract, tests, or summary, the reviewer derives the expected behavior from the original request, documentation, existing consumers, and the relevant code, and writes down the contract and the failure cases it expects.
2. **Compare.** Set the reviewer's contract beside the implementer's contract and evidence.
3. **Resolve disagreements against the requirements and evidence**, not by negotiation or by which agent is more confident. If the sources do not settle it, the question goes to the person who owns the requirement.
4. **Then review the implementation** against the agreed contract.

Agreement between two agents is useful information. It does not establish correctness; both may share a misreading.

## What the reviewer looks for

- Missing requirements.
- Invented requirements.
- Incorrect assumptions.
- Unintended behavior changes.
- Unverified preservation guarantees.
- Tests that reproduce the implementation's reasoning instead of checking it.
- Failure modes omitted from the contract.
- Evidence that does not support the reported conclusion: a "passed" that was inconclusive, a "pre-existing" failure with no baseline run, a deliberate break that failed for the wrong reason.

## Reviewing Rust code

Order findings by consequence:

1. Contract errors: the code does the wrong thing, or changes what it should preserve.
2. Data loss or corruption on failure, interruption, or retry.
3. Compatibility breaks that were not authorized.
4. Unsafe blocks without a sound justification.
5. Input-reachable panics, overflow, lossy casts, discarded errors.
6. Concurrency: lock order, guards across awaits, cancellation.
7. Performance regressions on paths that matter.
8. Style.

For each finding, give the concrete input, sequence, or interleaving that triggers it, and say whether you ran it or reasoned it. An unverified suspicion is reported as one.

## Working alongside other agents

- **Scope.** Know which files and interfaces are yours for this task. Do not edit another agent's area; report what you need changed.
- **Shared interfaces are contracts.** A change to a type, function, schema, or format that another agent consumes needs the orchestrator's agreement before it lands, even if it compiles.
- **Isolation.** Run deliberate breaks and experiments in your own worktree or scratch copy. Never leave a mutation where another agent can build on it.
- **Baseline.** Record the commit you started from. Integration failures are judged against it.
- **Handoff.** The closing report is the handoff. An orchestrator should be able to act on it without rereading the diff: what is established, what failed, what is assumed about other agents' work, and what remains open.
- **Do not accept another agent's summary as evidence.** Treat "tests pass" from another agent as a claim until you see the run or rerun it.

## For orchestrators

- Give implementer and reviewer the original requirement, not each other's paraphrase.
- Require the four-way classification (passed, failed, inconclusive, not run) in every report, and reject reports that merge them.
- When integrating, rerun the checks on the combined change. Each agent's evidence covers only its own branch.
