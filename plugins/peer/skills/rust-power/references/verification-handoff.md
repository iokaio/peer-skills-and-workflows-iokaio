# Transfer an outstanding verification obligation

Use this when the assigned role cannot run a required check. Follow the project's existing report, queue or phase record. Group checks with the same owner and revision. A handoff records an obligation. Only the authorized recipient can confirm execution.

## Writer

Identify the exact candidate, test selector, environment, expected observation, control and reason execution is pending. Include the challenge and the assertion it should trip. If approval or capacity is missing, state it. Use an actual assigned role or mark the owner unassigned. Never imply someone accepted work without evidence.

Example for an AIRK-style decision that reserves execution for the phase verifier. Replace illustrative values with actual ones. Apply Decision 181 only if it governs this assignment.

```yaml
id: lookup-uniqueness
candidate: "<frozen revision or immutable patch identifier>"
contract: "A partial singleton cannot establish uniqueness."
scope: "report adapter, default features, project toolchain"
status: NOT RUN
reason: "Decision 181 reserves execution for phase verification"
owner: phase-verifier
required_for: phase-acceptance
checks:
  - command: "cargo test -p example --lib report::tests::partial_singleton -- --exact"
    expected: "One test runs. Report is indeterminate with a cut reason."
  - command: "cargo test -p example --lib report::tests::complete_singleton -- --exact"
    expected: "One test runs. Report identifies the sole writer."
challenge:
  change: "In isolation, ignore the cut when resolving a singleton."
  expected: "partial_singleton fails because the report says unique."
  restore: "Confirm candidate equality and rerun both controls."
```

If policy allows building tests only, record the build separately. Do not execute the controls, list tests via an executable or alter the frozen submission.

## Verifier and coordinator

1. Match the candidate and environment. If integration changed relevant code, identify the new revision and reassess scope. Keep the old result attached to the old candidate.
2. Execute the authorized checks and safe challenge procedure. Record actual commands, counts, observations and evidence locations. Report control, variant and restored results separately.
3. Return failures with the smallest reproducer. Keep inconclusive and unrun requirements open. Record any authorized waiver with decision maker, scope and rationale separately from passes.
4. Reconcile every required item before claiming phase acceptance. A writer may finish a permitted handoff while phase verification remains pending. Flag unassigned work explicitly.
