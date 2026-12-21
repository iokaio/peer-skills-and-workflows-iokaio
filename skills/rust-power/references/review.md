# Independent review and paired delivery

Use the assigned role. Respect read-only scopes, execution limits and existing review ownership. A solo second pass is self-review. Keep that distinction visible.

## Reviewer

1. Read the request, governing decisions, baseline and relevant callers. Before reading the writer's explanation where possible, derive the observable guarantee, one case likely to defeat a naive implementation and a behavior that must survive.
2. Check the premise itself. Compare any coordinator summary against the underlying decision. Surface disagreement before propagating it across assignments.
3. Inspect the diff and final code. Trace a strong claim backward to its evidence. Walk an error or retry forward to the first externally visible effect. Look for bypasses through adapters, alternate constructors, early returns and disabled features.
4. Inspect tests for copied predicates, fixtures that miss the branch and assertions that check only success. Choose an independent challenge when warranted. Execute only authorized checks or supply exact instructions to the verifier.
5. Compare with the writer's map and assumptions. Record uncovered consumers and consequences. Separate defects, missing evidence and optional design improvements.

## Findings and corrections

For each finding give severity under project rules, file and symbol, triggering input or sequence, expected and observed behavior, source of the expectation and a minimal acceptance check. Label reasoned predictions separately from reproduced outcomes.

Example finding — The report adapter consumes a truncated singleton as unique. A fixture with one visible writer and a cut should yield indeterminate. Retain the complete singleton as a positive control. State whether this was observed in a run or inferred from the branch.

For corrections, recheck the original finding, the nearest valid path and earlier guarantees touched by the fix. Track remaining gaps by revision. Confine review to the assignment and report unrelated issues separately.

## Division of responsibility

The writer owns implementation and targeted fixtures. The reviewer independently tests the interpretation. The phase verifier owns assigned execution and integrated checks. The coordinator reconciles open items against project acceptance rules. Combine roles only as permitted. Do not duplicate expensive suites or invent independent approval.

## Coordination and evidence

Record the starting revision. Give both roles the original requirement. Compare independently derived expectations before judging the patch. Resolve disagreements against authoritative evidence or escalate the specific unsettled choice to the requirements owner. Check for invented obligations as carefully as missing ones.

Rank issues by consequence. Prioritize wrong outcomes, lost data, unsafe assumptions and unauthorized compatibility changes. Then examine input failures, cancellation, resource regressions and maintainability. Coordinate shared interface changes with the responsible owner before integration.

Check run records or repeat authorized checks before relying on another report. Preserve the four evidence categories in aggregate reports. Verify the combined revision at integration even if each branch passed alone.
