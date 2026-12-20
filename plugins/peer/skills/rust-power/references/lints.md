# Lints

A lint is a prompt to establish something. It is not the proof, and a clean lint run is not correctness. In evaluation, every finding the defensive lints raised on new code was benign, so use them to direct attention, not as a gate.

## Three categories

| Category | Policy |
|---|---|
| Baseline correctness | Follow project policy. In a genuinely new project, enable the set below. |
| Defensive diagnostic | Run selectively against the code you changed during verification. Do not install by default. |
| Specialized domain | Enable persistently only where the project's experience shows value, such as a parser of untrusted input or money arithmetic. |

In an existing project, do not add or change lint configuration as a side effect of other work. Offer it separately.

### Baseline, for a new crate

```toml
[lints.rust]
unsafe_code = "forbid"            # only in crates with no unsafe; otherwise remove this line
unsafe_op_in_unsafe_fn = "warn"
unused_must_use = "deny"

[lints.clippy]
undocumented_unsafe_blocks = "warn"
missing_safety_doc = "warn"
await_holding_lock = "warn"
missing_errors_doc = "warn"       # library crates with a public API only
missing_panics_doc = "warn"       # library crates with a public API only
```

Remove lines that cannot apply: the unsafe lints in a crate that forbids `unsafe`, `await_holding_lock` without async, and the two documentation lints in binaries and internal crates, where they add friction without protecting a consumer.

The `[lints]` table needs Cargo 1.74 or later. Set `rust-version` in `Cargo.toml` when you create a crate, and check it before adding the table to an existing one.

In a workspace, define lints once at the root and inherit them, so member crates cannot drift:

```toml
# workspace Cargo.toml
[workspace.lints.clippy]
undocumented_unsafe_blocks = "warn"

# each member's Cargo.toml
[lints]
workspace = true
```

### Defensive diagnostics, run on demand

```
cargo clippy --lib -- \
  -W clippy::arithmetic_side_effects -W clippy::indexing_slicing \
  -W clippy::cast_possible_truncation -W clippy::cast_sign_loss \
  -W clippy::cast_possible_wrap \
  -W clippy::unwrap_used -W clippy::expect_used -W clippy::panic
```

Read the findings in the lines you wrote. For each, either change the code or confirm the bound that makes it correct. These lints are noisy in numerical code, parsers, and indexing engines; a finding is a question, not a defect.

## When the lint cannot see your proof

Do not add validation, a clone, or a checked operation with an unreachable error path only to quiet a lint.

- If the project has that lint enabled, mark the smallest item with `#[expect(clippy::lint_name, reason = "the bound")]`. This needs Rust 1.81 or later; check `rust-version`.
- If it does not, a comment stating the bound is enough.
- Never silence a lint to get a clean run without recording why it is safe.

## Tests

Tests may panic, unwrap, and index. With `unwrap_used`, `expect_used`, `panic`, or `indexing_slicing` enabled, add a `clippy.toml`:

```toml
allow-unwrap-in-tests = true
allow-expect-in-tests = true
allow-panic-in-tests = true
allow-indexing-slicing-in-tests = true
```

These switches cover `#[test]` functions and `#[cfg(test)]` modules, not helper functions in `tests/*.rs`. For those, allow the same four lints at the top of the file:

```rust
// Test helpers may panic.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
```

Do not blanket-allow the arithmetic and cast lints across test files. Code that computes expected values is an oracle, and an oracle that overflows or truncates can approve a defective implementation. Write oracle arithmetic in a wider type or with checked operations. If a specific helper needs wrapping arithmetic, such as a seeded random generator, allow the lint on that one function and say why.

## Running the project's gate

Run what the project runs. Take the exact commands from its CI config or contributor docs. Absent those, a common form is:

```
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

Add `--locked` only when the project commits `Cargo.lock` and its own gate uses the flag. It fails on a crate with no lockfile yet, such as one you have just created.

Under `-D warnings`, default lints in test code become failures too. Fix them in code you wrote. For failures elsewhere, see "Showing that a failure is pre-existing" in `references/verification.md`.
