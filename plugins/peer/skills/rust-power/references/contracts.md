# Establish the contract

Find the decision that defines a correct outcome. Record its identifier or a stable source location. Distinguish a requirement from a convention, an observed behavior and a proposed improvement. An existing test may reproduce the very defect under repair.

## Choose the observation point

Identify the highest affected level. A parser may return an error correctly while its caller silently loads defaults. A transaction may commit successfully while a retry duplicates its effects. Test the outcome that matters to the caller.

| Dimension | Question to settle |
| --- | --- |
| Requires | Which actor, input, state, version and evidence are valid? Who checks them? |
| Ensures | What exact output, state and provenance establish success? |
| Preserves | Which IDs, ordering, receipts, permissions and unrelated state survive? |
| Failure | What is visible after rejection, partial completion, interruption or retry? |
| Effects | Which writes, notifications and responses are allowed, and in what order? |
| Progress | What bounds waiting, cancellation, retries and shutdown? |
| Resources | Which units, scope, cap and exhaustion behavior apply? |
| Compatibility | Which downstream builds, formats, commands and old data must still work? |

Use only rows that can affect the decision. Resolve conflicting expectations through the applicable project authority. If an API cannot express an honest result, identify the incompatible case, assess additive alternatives and describe migration before changing it.

## Example

A missing optional setting may legitimately select a documented default. A malformed explicit setting may require refusal. Trace absent, malformed and valid input separately through loading and the final command. Check the error and any state already modified. Use a default only for cases the contract permits.

For changes to authority, enumerate permitted operations and their scope. Follow the project's rules for unknown variants. Where permission must be explicit, a new variant cannot acquire permission merely by falling outside a list of exclusions.

## Rust operations that need a bound

| Operation | Establish before relying on it |
| --- | --- |
| Integer addition, subtraction and multiplication | Widen with a proven bound or handle checked failure. Specify wrapping or saturation only when intended. Build profiles may differ. |
| Integer division and remainder | Exclude zero and signed minimum with −1, or use checked operations. |
| Narrowing and sign changes | Prefer lossless `From` or fallible `TryFrom`. For an infallible `as` cast, show the range locally. Keep conversion failure distinct from a valid empty result. |
| Index or slice | Prove bounds and UTF-8 boundaries. Consider iterators, slice patterns or `get`. |
| Float comparisons | Define NaN and infinity policy. Use `total_cmp` when a total order is intended. |
| Errors and panics | Propagate actionable errors. Document deliberate discards. Reserve `expect` for a demonstrable internal invariant when policy allows. |

Example — For a percentage validated in 0 through 100 and a `u32` total, multiply in `u64` before dividing by 100. The product fits and the rounded-down answer cannot exceed the total. A check on the final conversion alone would miss overflow in an earlier narrow multiplication.

Document applicable public `# Errors`, `# Panics` and `# Safety` sections. Runtime checks protect external inputs in release builds. A debug assertion can document an internal proof. Keep reachable unfinished behavior out of production unless expressly authorized and reported.

## Progress and input bounds

For complex loops identify what stays true and what brings the loop closer to termination. Bound input-driven recursion through parsing, traversal, formatting, cloning, equality and destruction. Split functions where doing so clarifies a separate guarantee.

Before allocation, compare declared lengths with available data and permitted size. Bound nesting, counts and expansion independently. Define handling of empty fields, duplicates, unknown fields and trailing bytes. Reject malformed units with a useful location unless the protocol calls for partial recovery. Report any limits delegated to callers.
