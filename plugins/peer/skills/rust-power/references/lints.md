# Rust diagnostics and project gates

Use the repository's pinned tools, CI commands, feature matrix and existing exceptions. Keep lint policy changes separate unless the assignment calls for them. A diagnostic identifies code worth inspecting. Resolve it by establishing the bound, correcting behavior or documenting a narrow justified exception.

## New crate defaults

In an existing workspace inherit the approved root policy using `[lints]` with `workspace = true` in participating members. Define shared groups under `[workspace.lints.rust]` and `[workspace.lints.clippy]`. Check the declared minimum version. Cargo manifest lints require Cargo 1.74 or newer.

For an independent new crate, select applicable entries from this example.

```toml
[lints.rust]
unused_must_use = "deny"
unsafe_op_in_unsafe_fn = "warn"

[lints.clippy]
undocumented_unsafe_blocks = "warn"
missing_safety_doc = "warn"
await_holding_lock = "warn"
missing_errors_doc = "warn"
missing_panics_doc = "warn"
```

For a crate that excludes unsafe Rust, consider `unsafe_code = "forbid"` under the Rust group and omit redundant unsafe diagnostics. Tailor async and public documentation lints to the crate. Keep specialized checks local unless project evidence warrants a wider policy.

## Focused inspection

Where permitted, use selected warnings for changed code. For example, in a library crate run the relevant subset of this command.

```sh
cargo clippy --lib -- -W clippy::arithmetic_side_effects -W clippy::indexing_slicing -W clippy::cast_possible_truncation -W clippy::cast_sign_loss -W clippy::cast_possible_wrap -W clippy::unwrap_used -W clippy::expect_used -W clippy::panic
```

Inspect real ranges and panic paths. Avoid redundant checks, allocations or clones merely to silence a diagnostic. Where policy allows and the toolchain supports it, prefer a narrowly scoped `#[expect(..., reason = "...")]` from Rust 1.81 onward. Give the specific invariant. Check for stale expectations and avoid broad suppressions.

## Test code and final checks

Follow the project's test policy. Where permitted, Clippy configuration can allow unwrap, expect, panic and indexing in tests using `allow-unwrap-in-tests`, `allow-expect-in-tests`, `allow-panic-in-tests` and `allow-indexing-slicing-in-tests`. Check integration helpers separately and scope any exceptions to the affected test helper. Keep expected-value arithmetic and conversions independently checked.

If no project gate is defined and execution is authorized, typical workspace checks are:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

Adapt to supported packages and features. Use `--locked` when required with a tracked lockfile. Treat test-target warnings as part of the applicable gate. Record failures outside the diff with their actual baseline status. Transfer checks reserved for another role.
