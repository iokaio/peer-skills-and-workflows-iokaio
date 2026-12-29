# rust-power: contract-driven Rust engineering for coding agents

The maintained package was replaced on 20 December 2026 by a restructured
source with no version number. It follows version 4.1, which followed version
4.0. Version 4.0 succeeded `rust-contracts` 3.1 and incorporated Tyler
Jensen's review. Version 4.1 followed a second review of 4.0. The sections
on 4.0 and 4.1 below describe those versions, not the current files.

## Summary

`rust-power` asks coding agents to make a change's contract testable before
editing, trace each promise to the consumer that observes it, preserve
neighboring behavior, verify in proportion to risk, and hand off checks their
role may not run. Agents load fourteen references from the 71-line core as
their tasks require.

The current package reorganizes the core into four steps: role, authority and
risk; a testable contract map; implementation and retracing; and verification
and reporting. Each tier now states its trigger and minimum work in one row.
Six references are new: adversarial examples, contract propagation,
preservation, state transitions, type design and verification handoff. The
source records no agent trials of it.

Version 3.1 taught defensive Rust at the function level. Version 4.0 puts
required behavior first and adds preservation, failure and recovery,
compatibility, performance, and independent review. It moves the Rust
mechanics into references and repairs invalid YAML in the 3.1 description
by using a folded scalar.

The v4.1 source records no agent trials of 4.0 or 4.1. It reports that the
front matter passed the skill validator and the Rust example compiled.
On Clippy 0.1.97, the baseline lint set, the `clippy.toml` switches, and the
test-file `allow` snippet passed `cargo clippy --all-targets -- -D warnings`.
The on-demand diagnostic flagged the example's cast, a workspace member
inherited a root lint, and `--locked` failed on a crate with no lockfile.

## Package layout

| File | Lines | Responsibility |
|---|---:|---|
| [`SKILL.md`](../../skills/rust-power/SKILL.md) | 71 | Role, authority and risk tiers; contract map; implementation and retracing; verification and report; index of specialized references |
| [`references/contracts.md`](../../skills/rust-power/references/contracts.md) | 47 | Observation point, worked example, Rust operations that need a bound, progress and input bounds |
| [`references/contract-propagation.md`](../../skills/rust-power/references/contract-propagation.md) | 25 | Tracing a fact from producer to every consumer, with a worked example |
| [`references/adversarial-examples.md`](../../skills/rust-power/references/adversarial-examples.md) | 16 | Choosing a counterexample that separates a plausible wrong implementation |
| [`references/state-transitions.md`](../../skills/rust-power/references/state-transitions.md) | 25 | Retries, second transitions and histories that affect the outcome |
| [`references/preservation.md`](../../skills/rust-power/references/preservation.md) | 24 | Protecting neighboring behavior during a fix, compatibility checks |
| [`references/type-design.md`](../../skills/rust-power/references/type-design.md) | 46 | Types that stop callers bypassing validation or dropping information |
| [`references/verification.md`](../../skills/rust-power/references/verification.md) | 56 | Independent evidence, deliberate-break procedure, evidence status, scope and independence |
| [`references/verification-handoff.md`](../../skills/rust-power/references/verification-handoff.md) | 38 | Transferring a check the assigned role cannot run, for writers, verifiers and coordinators |
| [`references/persistence.md`](../../skills/rust-power/references/persistence.md) | 28 | Write boundary, interruption testing, formats and migration |
| [`references/concurrency.md`](../../skills/rust-power/references/concurrency.md) | 27 | Locks and atomics, publication, async and shutdown |
| [`references/unsafe-ffi.md`](../../skills/rust-power/references/unsafe-ffi.md) | 29 | Local soundness, foreign boundaries, safe verification |
| [`references/performance.md`](../../skills/rust-power/references/performance.md) | 26 | Resource limits, two practical checks, measurement |
| [`references/lints.md`](../../skills/rust-power/references/lints.md) | 48 | New crate defaults, focused inspection, test code and final checks |
| [`references/review.md`](../../skills/rust-power/references/review.md) | 31 | Reviewer role, findings and corrections, division of responsibility, coordination |

The maintained files live under [`skills/rust-power/`](../../skills/rust-power/).
See the [installation guide](../installation.md) for package and linked-checkout installation.

### Source adaptations

The verification handoff example uses a generic project policy in place of
the source project's name and decision number. The core's
[specialized references](../../skills/rust-power/SKILL.md#specialized-references)
section tells agents to report the path of an unavailable guide and leave
dependent claims open, which meets [AW-SK-CT1](../qualities/skill-context.md#aw-sk-ct1)
without the sentence the 4.1 adaptation added.

## How the first review was incorporated (4.0)

| # | Review recommendation | What 4.0 does | Where |
|---:|---|---|---|
| 1 | Understanding the required behavior matters more than defensive style | Opening principle; workflow step 1 forbids inventing or dropping requirements | `SKILL.md` |
| 2 | Fix the invalid YAML; drop the claim that contracts are mechanically checked | Folded-scalar description; the claim is gone, and the description now says the skill reports evidence and gaps | `SKILL.md` |
| 3 | Eight contract dimensions, with Preserves | Table of eight; the preservation sentence is included verbatim | `SKILL.md`, `contracts.md` |
| 4 | Contracts at five levels; diff size is not risk | Levels in step 3 and in the reference; the diff-size rule sits under the tier table | `SKILL.md`, `contracts.md` |
| 5 | No default permission to break public APIs; compatibility beyond signatures | The proposed replacement text is used; the eleven compatibility surfaces are listed; `mean` is reworked as an additive migration | `SKILL.md`, `contracts.md` |
| 6 | Four explicit verification tiers | Tier table with selection examples, escalation rule, and "project checks apply at every tier" | `SKILL.md` |
| 7 | Keep deliberate-break testing, make it safe | Six-step procedure: plausible defect, isolation, expected-reason check, restore, rerun, report. The "checking nothing" claim is corrected | `verification.md` |
| 8 | Performance as an obligation | Rules in step 5; a dedicated reference with the proposed text and measurement rules | `SKILL.md`, `performance.md` |
| 9 | Failure, recovery, cancellation contracts | The ten questions and the six-guarantee table; practices for transactions, files, formats, migrations; fault-injection checks | `persistence.md`, `concurrency.md` |
| 10 | Ten technical corrections | All ten applied (table below) | several |
| 11 | Less aggressive lints; protect the test oracle | Three categories; small baseline for new crates; defensive lints on demand; arithmetic and cast lints stay on for test oracles | `lints.md`, `verification.md` |
| 12 | Independent contract review for multi-agent work | Reviewer derives the contract before reading the implementer's; disagreements resolved against evidence; coordination and orchestrator rules | `review.md` |
| 13 | Better closing report | Eleven-field report with Passed, Failed, Inconclusive, Not run; "pre-existing" requires a baseline run; short forms for Tier 0 and 1 | `SKILL.md`, `verification.md` |
| 14 | Change how the skill is evaluated | Wording corrected below; combined cost table added; the four-configuration plan is recorded as the next evaluation. Not yet run | this document |
| 15 | Split into a short core plus references; move history out | 131-line core, eight references, and this document as the companion | package |

### Technical corrections (review section 10)

| 3.1 said | 4.0 says |
|---|---|
| Rust has no prover | Rust has no general built-in deductive verifier; external tools exist |
| `#[must_use]` prevents silent dropping | It produces a diagnostic and does not enforce completion |
| Taking `self` gives exactly-once use | At most once through that method; the value can still be dropped or forgotten |
| Arithmetic panics in debug, wraps in release | Behavior depends on the profile's `overflow-checks` setting |
| A nonzero divisor covers division | Signed division and remainder must also handle `MIN` with `-1` |
| A fixed lock order rules out deadlock | It prevents circular waits among ordered locks; other deadlocks are listed |
| Recover a poisoned lock only if no partial update is possible | Also when the invariant can be validated or repaired first |
| A long function has no local contract | Length is a maintainability signal; split when the guarantee cannot be stated |
| `cargo check` proves nothing | It establishes type and borrow correctness for the configuration checked |
| Unfinished code is `todo!()` | No reachable unfinished behavior in production paths without explicit agreement |

The `Percent` example and the conversion guidance now agree: `From` when lossless, `try_from` when the bound depends on runtime values, and `as` only when a type invariant in the same module proves the bound and the bound is written beside the cast.

### Where 4.0 departs from the first review, or adds a caution

- **Name.** The review proposed keeping `rust-contracts`; the skill is named `rust-power` as requested.
- **History is outside the package.** The review suggested a companion `README.md`. This document carries that history outside the generated plugin payload.
- **Test-file lint exceptions are kept for panics only.** The `allow` snippet for integration test helpers remains for `unwrap`, `expect`, `panic`, and indexing. The arithmetic and cast lints are no longer allowed across test files.
- **Independent review cannot be enforced by a skill.** `review.md` describes the workflow, but an orchestrator has to assign the reviewer and withhold the implementer's conclusions. The skill only tells each agent how to behave in its role.

## Changes in 4.1 (second review of 4.0)

A second review of 4.0 raised sixteen points. Eleven were adopted as proposed, three were adopted in part, one was not adopted, and one needed no change.

| Point | Decision | What 4.1 does |
|---|---|---|
| Step 1 reads all project config before the tier is chosen | Adopted | Triage is now step 1. Tier 0 and 1 skip build, toolchain, lint, and CI config unless the edit touches them. Every tier still reads `AGENTS.md` or `CLAUDE.md`. |
| Tier examples classify by where code lives | Adopted | Examples now describe what the change alters, with counterexamples in both directions (body of a `pub fn`, code near a `Mutex` or database). |
| `--locked` in the example gate | Adopted in part | Removed from the example, with a note on when to add it. Verified: it fails on a crate with no lockfile and passes once a lockfile exists, even uncommitted, so the failure is narrower than the review stated. |
| `git stash` to prove a failure is pre-existing | Adopted | Temporary git worktree only; `git stash` is ruled out. |
| Allow skipping the baseline run for cost | Adopted | A second full build of a large workspace is not required unasked; report `Failed (origin unverified)`. |
| Restore check wording in deliberate-break step 5 | Adopted | Snapshot the intended change first; restore byte for byte, including any shortened timeout constant. |
| Omit report fields whose value is "none" | Not adopted | Every field stays at Tier 2 and 3. An explicit `none` costs two words and shows the field was considered; a fixed schema is easier for an orchestrator to parse. |
| Overlap between `Not run` and `Residual risk` | Adopted | Both are now defined so they do not overlap. |
| "One line per field" collides with listing unsafe blocks | Adopted | Fields may run to a line or two, with indented continuation lines for enumerations. |
| Evaluation notes inside reference files | Adopted | Removed from four files. The note in `lints.md` about benign findings stays, because it justifies not gating on those lints. |
| Inconsistent reference paths | Adopted | All cross-references use `references/<file>.md`. |
| `[workspace.lints]` and the Cargo 1.74 requirement | Adopted | Both added to `lints.md`; inheritance verified on the toolchain. |
| Drop `missing_errors_doc` and `missing_panics_doc` | Adopted in part | Kept, but scoped to library crates with a public API. They are the only mechanical check that failure behavior is documented. |
| Windows and POSIX differ on replace-by-rename | Adopted | Caveat added to `persistence.md`, with an instruction to test on Windows where it is supported. |
| Feature-flag coverage | Adopted in part | Added, but as "each supported combination the change can affect". `--all-features` is not prescribed, because mutually exclusive features cannot be enabled together. |
| The description, not the name, drives triggering | Noted | No change. Whether the description triggers the skill unprompted is still untested. |

## Open risks

- **Tier selection is unproven.** In the earlier evaluation, agents told to "scale rigor to risk" applied nearly everything. The tier table gives concrete criteria, and 4.1 adds counterexamples in both directions, but whether agents classify well is unmeasured.
- **Reference files help only if they are read.** The core has an index with triggers. Whether agents load the right file at the right time is untested.
- **Cost may rise for Tier 2 and 3 work.** The skill asks for more analysis than 3.1 on significant changes. The intended saving is on Tier 0 and 1, where 3.1 was most wasteful.
- **Five references are unexercised advice:** persistence, async and atomics, unsafe and FFI, performance, and multi-agent review.

## Evaluation history: `rust-contracts` versions 1 to 3

The source identifies these trials of `rust-contracts` as the evidence that motivated 4.0.

### Method

- Three tasks, each given to a fresh subagent with the skill and without it: a TLV parser for untrusted input, a bug fix plus new function in an existing statistics crate, and a thread-safe bank with per-account locks.
- Every output was graded by one script: fmt, Clippy with `-D warnings`, tests, and a common strict lint set on library code. A separate program differential-fuzzed the two parsers and probed extreme values.
- One run per configuration, on a two-core machine, with cargo 1.97.0. Nightly, Miri, and cargo-fuzz were unavailable.

### Findings

- **No correctness difference was detected by the evaluation.** The two parsers agreed on 300,000 differential inputs, and both `metrics` versions matched on extreme values. Agreement does not rule out a shared misunderstanding of the specification.
- **The skill changed the evidence delivered with the code:** a consistent report of what was checked and assumed, strict lints left in new crates, and deliberate-break checks.
- **Every strict-lint finding on new code was benign.**
- **The deliberate break found one weak test.** In round 3, the bank run's first deadlock test passed against a reversed lock order; the run strengthened it. The no-skill bank's tests caught the same injected bug three times out of three.
- **A pre-existing Clippy failure was filed under "Not checked"** in round 3, because the report had no field for a check that ran and failed. The 4.0 report has one.

### Cost

| Task | No skill | v1 | v2 | v3 | v3 additional time |
|---|---:|---:|---:|---:|---:|
| TLV parser | 85 s | 107 s | 228 s | 126 s | 48% |
| Metrics fix | 28 s | 47 s | 92 s | 72 s | 157% |
| Bank transfer | 67 s | 120 s | 143 s | 154 s | 130% |
| **Combined** | **180 s** | **274 s** | **463 s** | **352 s** | **96%** |

Reported tokens for version 3 rose from 226,600 to 264,700 across the three tasks, about 17%. Those totals include fixed context overhead, so they understate the relative increase.

## Next evaluation (not yet run)

Four configurations, to separate where the value comes from:

| Configuration | Purpose |
|---|---|
| A: no skill | Baseline |
| B: contract and report only | Value of explicit reasoning and disclosure |
| C: contract, report, and deliberate break | Value of testing the tests |
| D: full `rust-power` | Added value of tiers and references |

Harder tasks, with seeded defects, repeated runs, and independent grading:

- Interrupted database migration.
- Incremental indexing with overlapping scopes.
- Concurrent readers during index replacement.
- Backward-compatible serialization changes.
- Async cancellation during state mutation.
- Recovery following partial disk writes.
- Unsafe buffer handling across an FFI boundary.
- Configuration migration between installed versions.
- Authorization changes involving inherited permissions.
- Performance regression under a representative workload.

The primary measure is consequential defects prevented or discovered per unit of engineering cost. Lint counts, test counts, and report completeness are secondary. Two further measures are specific to this design: whether the agent chose the right tier, and whether it loaded the relevant reference file.

## Independent review workflow

```mermaid
flowchart TD
    A["Requirement and existing behavior"] --> B["Implementing agent"]
    A --> C["Independent reviewer"]
    B --> D["Proposed contract and implementation"]
    C --> E["Independent contract and failure cases"]
    D --> F["Compare contracts and evidence"]
    E --> F
    F --> G{"Material disagreement?"}
    G -->|Yes| H["Resolve against requirements"]
    H --> F
    G -->|No| I["Integration and verification"]
```

## Origins

The v4.1 source traces the first version to Anthropic's Rattle, which it
describes as a research-preview Rust-like language with machine-checked
`requires` and `ensures` contracts, published 17 December 2026. The first
version applied those ideas to ordinary Rust tooling through per-function
contracts, operator obligations and an explicit trusted base. Those ideas
survive in [the contracts reference](../../skills/rust-power/references/contracts.md)
and the closing report. The source cites Rattle's `rattle/README.md` and
`rattle/docs/GUIDE.md` as the materials consulted for that work. Its account
leaves Rattle's reported Agent Skills unevaluated.
