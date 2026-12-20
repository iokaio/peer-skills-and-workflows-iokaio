# Verification

## What each check establishes

| Check | Establishes | Does not establish |
|---|---|---|
| `cargo check` | Type, borrow, and trait correctness for the features and target checked | Behavior; other feature sets or platforms |
| The same check under another feature set | That the combination builds and passes | Combinations not run |
| `cargo clippy` | Absence of the enabled lint patterns | That flagged-free code is correct |
| Example tests | Behavior on the cases written | Behavior on other inputs |
| Property tests | The property on sampled inputs | The property on all inputs; that the property is the right one |
| Reference model | Agreement with the model | That the model is right |
| Differential test | Two implementations agree | That either matches the specification |
| Miri | No detected undefined behavior on executed paths | Unexecuted paths; FFI behavior |
| Kani or another verifier | The asserted property within the stated bounds | Properties not asserted; behavior beyond the bounds |
| Stress test | No failure on sampled interleavings | Absence of races or deadlocks |

Rust has no general built-in deductive verifier, but external tools exist. Use the ones the project already has; propose others at Tier 3 where they fit.

When a crate defines Cargo features, a check covers only the active set. At Tier 2 and 3, run the checks under each feature combination the project supports and that your change can affect, commonly the default set and `--no-default-features`. Use `--all-features` only where the features can be enabled together; mutually exclusive features, such as alternative backends, cannot. List combinations you did not run under `Not run`.

## Independent evidence

- **Reproduce first.** For a defect, write the failing test before the fix and watch it fail for the reported reason.
- **Reference model.** Compare against an obviously correct slow version or a well-known library.
- **Properties.** Round-trips, invariants kept by every operation, preservation of unrelated state, agreement with the model. Use `proptest` or `quickcheck` if the project has one; adding a dev-dependency follows project policy.
- **Boundaries.** Empty, one element, maximum values, zero, the overflow edge, non-ASCII text.
- **Preservation.** Populate unrelated state, run the operation, including a failing run and a repeated run, and compare.
- **Fuzzing.** Propose `cargo fuzz` for parsers of untrusted input.

### The oracle deserves more scrutiny than the code

A reference model that silently overflows or truncates can validate a defective implementation. Write oracle arithmetic in a wider type or with checked operations, and do not blanket-allow arithmetic and cast lints over test code that computes expected values.

## Deliberate-break testing

For significant or critical behavior, identify a plausible implementation defect that would violate the contract, and demonstrate that the test suite detects it.

1. **Choose a plausible defect**: reversed lock order, a dropped bounds check, an off-by-one in a scope filter, a skipped rollback. Not a random edit.
2. **Snapshot and isolate.** Before breaking anything, capture the intended change exactly: a scratch commit, a saved patch (`git diff > intended.patch`), or a separate git worktree or scratch copy to do the break in. Never overwrite unrelated work, never touch shared databases or services, and never run a mutation where another agent is building.
3. **Break and run** the specific test meant to catch it.
4. **Check the reason.** The intended test must fail because of the defect. A compile error shows nothing about the test. A failure from an unrelated timeout or a different assertion shows very little. Record such a result as inconclusive.
5. **Restore** the correct code and confirm it matches the snapshot byte for byte, including any timeout constant you shortened for the break. Then rerun the test to a pass.
6. **Report** the defect tried and the result under `Passed`, or under `Inconclusive` if step 4 did not hold.

Notes:

- A test that passes against a broken implementation may still check other valid properties. It fails to detect that one violation; strengthen it or add a test.
- Concurrency tests are the common weak case. One thread per direction often cannot produce the interleaving; use several, and give the test a timeout held in one constant so it can be shortened for the break.
- Prefer controlled fault injection (a failing writer, a full disk stub, a cancelled future) to editing production code when the property is about failure handling.
- One meaningful mutation at Tier 2. At Tier 3, one for each critical guarantee.

## Classifying results

| Outcome | Meaning |
|---|---|
| Passed | The check ran to completion and succeeded. |
| Failed | The check ran and reported a failure. |
| Inconclusive | The check ran but its result does not settle the question: flaky, timed out, failed for an unrelated reason, or passed without exercising the behavior. |
| Not run | The check did not run. State why: unavailable tool, unavailable platform, out of scope. |

Never report an inconclusive result as a pass.

## Showing that a failure is pre-existing

A diagnostic on a line you did not edit can still be caused by your change. To call a failure pre-existing, run the same check on the unchanged baseline in a temporary git worktree at the base commit, and observe the same failure. Do not use `git stash` for this: it changes the working tree and can collide with other work in progress. If the baseline run is not possible, or would mean a second full build of a large workspace that nobody asked for, report the failure as `Failed (origin unverified)` and say that the baseline was not run.
