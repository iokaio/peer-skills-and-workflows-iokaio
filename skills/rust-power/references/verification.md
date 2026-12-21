# Verify the behavior and challenge the test

Check execution authority first. A build-only assignment permits exactly the builds the project authorizes. Never run a test under a different command to evade that policy.

## Select independent evidence

- For a defect, reproduce the original failure using the same test against an authorized baseline when feasible. Confirm the expected failure reason and verify the correction.
- For a transformation, compare against a small independent model, an explicit fixture or a property derived from the contract. A round trip can hide two matching mistakes. Include a known external value.
- For state changes, assert the observable return, effects and preserved state. For budgets instrument the unit being constrained.
- For integration, select the real consumer and relevant feature or target. Use the repository's commands and pinned toolchain. Record scope and omitted configurations.

Example command patterns for an authorized Cargo project, with placeholders replaced from the actual workspace:

```sh
cargo test -p PACKAGE --lib MODULE::TEST -- --exact
cargo test -p PACKAGE --test TARGET TEST_PATH -- --exact
```

Check test names and counts in the output. A successful process that ran zero selected tests is inconclusive. A build with `--no-run` establishes compilation only for the selected artifacts. Check whether project policy allows that build. Use the project suite at its assigned stage.

## Deliberate break procedure

1. State the defect, exact test and expected failing observation first. Prefer the historical bug when the corrected candidate and fixture can be compared safely.
2. In an authorized disposable copy of the exact candidate, including relevant uncommitted changes, establish a passing control. Isolate output directories and fixtures. Never modify a shared checkout, real data or live services for this exercise.
3. Change one behavior in that copy while leaving the test intact. For example, treat a truncated singleton as unique. Keep the variant compilable. Avoid undefined behavior, hazardous effects and changes to real access controls. Use a safe simulation when necessary and state its limits.
4. Run the same test with identical settings. Confirm it fails on the predicted assertion. A build error, unrelated panic, timeout or wrong assertion is inconclusive. A passing test against a verified behavior-changing variant means the challenge failed. Improve the fixture or assertion and repeat.
5. Restore the exact candidate in isolation, verify the diff against the saved candidate and rerun the control. Discard only owned temporary artifacts. Never commit the variant or overwrite concurrent edits.

Count the challenge as PASS only with a passing candidate, expected failure and passing restored candidate. A baseline regression test alone establishes only the observed comparison. Transfer any missing challenge if safe execution is unavailable.

## Evidence status

| Status | Meaning |
| --- | --- |
| PASS | The named check ran and established its scoped expectation. |
| FAIL | The check contradicted the expectation. Record the input and actual result. |
| INCONCLUSIVE | Execution produced insufficient evidence, including the wrong failure or unreliable setup. |
| NOT RUN | No execution. Give reason, next action and responsible role for required work. |

Keep failed build evidence separate from unexecuted behavior tests. Call a failure pre-existing only with comparable baseline evidence. Preserve failing output and any seeds. Rerun affected checks after changes and identify stale evidence.

## Scope and independence

For Tiers 2–3 cover affected supported configurations. Check defaults, supported no-default builds and relevant individual backends. Combine all features only if compatible. List omitted targets and configurations. Use existing property or model tools first. Consider controlled generated parser inputs and boundary fixtures where appropriate. Follow project policy for dependencies.

Audit expected values independently. Compute answers in a wider or checked domain. Check empty, singleton, zero, maximum, overflow edges and multibyte input where applicable. A slow reference that silently truncates can approve the same bug. Prefer controlled error injection for failure handling. Confirm restored files byte for byte, including test settings.

| Evidence | How far the conclusion reaches |
| --- | --- |
| Cargo check or Clippy | Selected build constraints or enabled diagnostics |
| Property tests or stress | Sampled values or schedules |
| Differential comparison | Agreement on exercised inputs, subject to shared errors |
| Miri | Supported executed paths in the interpreter |
| Bounded verification such as Kani | Stated properties, assumptions and exploration bounds |

To attribute an existing failure, compare the same command, inputs and environment on the unchanged starting revision in an isolated worktree when permitted. Avoid stashing concurrent edits. If the baseline is too expensive or prohibited, record FAIL with origin unverified and the baseline as NOT RUN.
