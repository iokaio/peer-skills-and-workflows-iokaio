---
name: rust-power
description: >-
  Contract-driven engineering for Rust. Use when implementing, modifying,
  debugging, or reviewing Rust code, including small edits, unsafe, FFI,
  async, persistence, and public API changes. Identifies behavioral
  requirements, invariants, failure modes, compatibility constraints, and
  resource budgets; scales verification to the risk of the change; and
  reports evidence, assumptions, and unresolved gaps.
---

# Rust power

Correctness is measured against the intended contract, not against how careful the code looks. Defensive Rust that implements the wrong requirement is still wrong.

- Establish what the software must do, what it must preserve, how it must fail, and what resources it may consume.
- Encode invariants in types where practical. Use independent evidence for the rest.
- Preserve compatibility and existing behavior outside the authorized scope of change.
- Scale verification to the consequences of failure.
- Challenge your own assumptions. Demonstrate that consequential defects can be detected.
- Report what was established, what failed, what remains uncertain, and what the caller must guarantee. Never claim more than the evidence supports.

## Workflow

### 1. Triage

Read the request and the code it touches, plus `AGENTS.md` or `CLAUDE.md` if present. Project policy wins over this skill's defaults. Then classify the change, using the highest tier any part of it reaches.

| | Tier 0 Trivial | Tier 1 Routine | Tier 2 Significant | Tier 3 Critical |
|---|---|---|---|---|
| Examples | Comments, formatting, renames with no behavior change | Logic changes that keep every existing contract: a function body, a private helper, an internal refactor | Changes to a public signature or error contract, parsing of untrusted input, what is persisted or serialized, how locks are taken | `unsafe`, FFI, authorization, recovery, migrations, data deletion |
| Contract analysis | Implicit | Local | Explicit | Explicit, across components |
| Targeted tests | As applicable | Required | Required | Required |
| Regression test | As applicable | For defects | Required | Required |
| Independent reference or properties | No | Optional | Where applicable | Expected where feasible |
| Deliberate break | No | Optional | One meaningful mutation | Targeted critical mutations |
| Performance check | No | If relevant | If affected | Required for affected budgets |
| Independent review | No | Optional | Recommended | Required when available |
| Closing report | One line | Brief | Structured | Structured, with residual risk |

The tier follows what the change alters, not where the code lives.

- Rewriting the body of a `pub fn` while keeping its signature, errors, and documented behavior is Tier 1. Changing any of those is Tier 2.
- An edit in a crate that uses a `Mutex` or a database is Tier 1 if it does not change what is locked, stored, or queried. Changing lock acquisition, a schema, or a stored format is Tier 2 or 3.
- The size of a diff is a poor measure of its risk. A one-line change to an authorization check is Tier 3.
- Escalate when new information reveals more risk. Do not pick a lower tier to save effort.
- Project-mandated checks (CI, required lints, required tests) apply at every tier.

### 2. Understand to the tier's depth

- **Tier 0 and 1:** the request, the code, and its immediate callers are enough. Skip build, toolchain, lint, and CI configuration unless the edit touches them.
- **Tier 2 and 3:** also read `Cargo.toml` (`[lints]`, edition, `rust-version`, features), `clippy.toml`, `rust-toolchain.toml`, CI config, and the consumers of what you are changing.

If the request is ambiguous about behavior, resolve it from documentation, tests, and callers. If it stays ambiguous and a wrong guess would be costly, ask. Do not invent requirements, and do not drop ones that are inconvenient.

### 3. State the contract

Identify the highest level the change affects: function, type, component, system, or operational (restart, upgrade, recovery). Then answer the questions that apply. At Tier 2 and 3, write the answers down before coding.

| Dimension | Question |
|---|---|
| Requires | What must be true before execution? |
| Ensures | What must be true after successful execution? |
| Preserves | What must remain unchanged? |
| Failure | What happens on failure, including partial failure? |
| Effects | What external state, resources, or systems are affected? |
| Progress | What guarantees termination, progress, or cancellation? |
| Resources | What are the time, memory, allocation, and I/O constraints? |
| Compatibility | What existing behavior and interfaces must remain intact? |

For every state-changing operation, identify what is permitted to change and what must remain unchanged. Verify preservation of unrelated state, including when the operation fails, is interrupted, or is retried.

### 4. Protect compatibility

Preserve existing public interfaces and documented behavior unless the requested work explicitly authorizes a breaking change or the project's established compatibility policy permits it.

When the existing contract cannot honestly represent the required behavior, identify the incompatibility, evaluate additive alternatives, and determine the migration impact before changing the interface. Never conceal an invalid result behind a plausible default.

Compatibility covers more than Rust signatures: public APIs, CLI commands and arguments, configuration files, environment variables, database schemas, serialized data, wire protocols, exit codes, error semantics, supported platforms, and the minimum supported Rust version.

Fix what the request and your change touch. Report defects you notice in neighbouring code with the input that triggers them; do not fix them unasked.

### 5. Implement

- Put invariants in types and establish them once at a trusted boundary, so later code can rely on them without re-checking.
- Treat arithmetic, casts, indexing, and unwraps as obligations: choose the form that states your intent, or record the bound that makes the plain form correct.
- Keep established performance characteristics. Do not add validation, clones, allocations, or locks only to quiet a lint when an invariant already guarantees correctness.
- Do not introduce reachable unfinished behavior into production paths without explicit agreement. Never leave a silent stub that returns a plausible value.

### 6. Verify to the tier

Seek evidence that is independent of your own reasoning: a reference model, properties, a reproduced defect, a reviewer who derived the contract separately. Tests written from the same understanding as the code share its mistakes.

Run the project's full check set before reporting. Each check establishes something specific and nothing more: `cargo check` establishes type and borrow correctness for the features and target checked; tests establish behavior on the cases they run.

For Tier 2 and 3, show that the tests can detect a plausible defect (see `references/verification.md` for the safe procedure). A break counts only if the intended test fails for the expected reason, the correct code is restored, and the test passes again.

### 7. Report

Classify every check as passed, failed, inconclusive, or not run. Never turn an inconclusive result into a pass because the code compiled or a different test passed. Call a failure pre-existing only with evidence, such as the same failure on the unchanged baseline; a diagnostic on a line you did not edit is not evidence.

```text
Outcome:       <what was delivered>
Risk:          Tier N, <why>
Contracts:     <what changes; what is preserved; how it fails>
Passed:        <checks that ran and passed>
Failed:        <checks that ran and failed; evidence for any "pre-existing" claim>
Inconclusive:  <checks whose result does not settle the question>
Not run:       <checks skipped, and why>
Assumed:       <what callers, dependencies, or the platform must guarantee>
Residual risk: <known gaps in the evidence>
Compatibility: <interfaces, formats, or behavior changed, or "none">
Incomplete:    <unfinished work, or "none">
```

Tier 0: one line. Tier 1: two or three lines covering outcome, checks, and anything uncertain. Tier 2 and 3: the full form with every field present; write `none` where a field is empty, so the reader can tell it was considered. Keep each field to a line or two, and use indented continuation lines when a field must enumerate items, such as each `unsafe` block or FFI assumption. `Not run` lists checks that apply and were not executed; `Residual risk` lists ways the change could still be wrong that no listed check covers. Put anything the reader must act on, such as a compatibility question, before the report. Do not repeat the report in prose.

## Reference files

Read a file when the change touches its subject. Do not load them all.
If you cannot read a required reference, report its path and pause the work
that depends on it.

| File | Read when |
|---|---|
| `references/contracts.md` | Designing types and invariants, arithmetic and casts, untrusted input, changing a public interface |
| `references/verification.md` | Choosing tests, reference models, deliberate breaks, classifying results, proving a failure is pre-existing |
| `references/persistence.md` | Anything written to disk or a database: transactions, formats, migrations, recovery, retries |
| `references/concurrency.md` | Locks, atomics, threads, async, cancellation |
| `references/unsafe-ffi.md` | Any `unsafe` block, `unsafe impl`, or foreign function |
| `references/performance.md` | Hot paths, allocation, memory, complexity, I/O volume, benchmarks |
| `references/lints.md` | Creating a crate, adding or silencing a lint, lint noise in tests |
| `references/review.md` | Reviewing Rust, or working alongside other agents |
