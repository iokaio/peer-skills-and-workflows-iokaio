---
name: rust-power
description: Use when writing, debugging, refactoring, testing, or reviewing Rust, from small edits to public APIs, async delivery, persistence, unsafe code and FFI. Trace behavioral contracts through consumers, preserve existing guarantees, challenge tests and hand off checks under project execution rules.
---

# Rust power

Start with what a caller can observe. Find the smallest case where a plausible implementation would give the wrong answer. Follow that case through the code and verify the result at the boundary that matters.

## 1. Determine role, authority and risk

Read the assignment, applicable project instructions, decisions and touched code. Project rules override these defaults. Identify who may edit, build, run tests, review and accept. Respect build slots, file ownership and frozen revisions. Use existing project records. This skill requires no new tracking files, dependencies or agents.

For review-only work, use [review](references/review.md) first. Derive expectations independently and inspect the change without editing it. For verification-only work, use [verification handoff](references/verification-handoff.md) and [verification](references/verification.md). In solo work, perform authorized checks yourself and identify the limits of self-review.

Choose the highest applicable tier by consequence. Escalate if you discover a wider effect. Project checks still apply at every tier.

| Tier | Trigger | Minimum work |
| --- | --- | --- |
| 0 Trivial | Formatting, comments or proven behavior-neutral rename | Inspect diff and affected references. Report in one line. |
| 1 Routine | Local logic or refactor with stable external guarantees | Inspect callers, identify a preserved behavior, target tests and add regression coverage for defects. Report briefly. |
| 2 Significant | Changed behavior or errors across a boundary, parsing, public API, serialization, lock order, evidence interpretation or binding resource limit | Write the map below, cover change and preservation, challenge one plausible defect, check affected budgets and seek independent review where available. |
| 3 Critical | Authorization, deletion, migration, recovery, unsafe obligations, FFI or comparable risk of irreversible harm | Extend Tier 2 across components and failure paths. Use independent expectations where feasible, challenge each critical guarantee safely and require independent review when available. Record remaining exposure. |

A one-line change can alter authority. A private helper can change a public answer. A correction inherits the risk of the behavior it can break. For Tiers 2–3 inspect relevant manifests, features, edition, minimum Rust version, toolchain, lints, CI and downstream consumers. Reuse current findings for unchanged configuration.

## 2. Before editing, make the contract testable

Read [contracts](references/contracts.md) when behavior is disputed or crosses a boundary. Resolve intent from authorized requirements, decisions, fixtures and callers. Flag conflicts that affect correctness. Ask only when unresolved ambiguity blocks a consequential choice. Continue independent work.

At Tiers 2–3 write one compact row per consequential promise in the existing plan, task notes or working record. Use [contract propagation](references/contract-propagation.md) for transformations and [adversarial examples](references/adversarial-examples.md) to select cases. Name planned sites now and confirm actual symbols after editing.

| Promise and source | Enforcement → affected consumer → visible outcome | Counterexample and expected result | Preserved case and check |
| --- | --- | --- | --- |
| Example lookup contract requires complete evidence for uniqueness | Resolver → adapter → report | One visible writer after truncation yields indeterminate | One complete writer still yields unique. Assert both at report boundary. |

Include applicable preconditions, failure effects, progress, compatibility and budgets. For stateful code walk a retry and a second transition using [state transitions](references/state-transitions.md). For corrections identify the neighboring success path most likely to regress using [preservation](references/preservation.md). Choose expected results independently of the proposed implementation.

## 3. Implement and retrace

- Make the smallest coherent change. Preserve public and persisted behavior outside authorized scope. Report unrelated defects with a reproducer.
- Use [type design](references/type-design.md) when callers could bypass validation or drop information. Prefer an existing sound interface. Keep uncertainty and provenance intact. Never invent a plausible value for missing evidence.
- Locate each binding limit in executable code. Identify the unit and check it before the effect it governs. Account for arithmetic, indexing, casts and panic paths. Leave no reachable placeholder.
- After editing, read the diff from the observable result back to the source. Inspect alternate constructors, defaults, conversions, retries and error exits. Update the map with actual enforcement sites and test names. Fix missing enforcement within scope. Surface gaps outside it.
- On every correction, repeat the triggering case and the preserved case. Revisit affected callers and previously accepted behavior.

## 4. Verify and report

Follow [verification](references/verification.md). Execute the authorized portion of targeted tests, deliberate breaks and project checks. If execution is restricted, prepare permitted tests and use [verification handoff](references/verification-handoff.md) for outstanding work. Never treat compilation, a proposed challenge or a delegated check as a behavioral pass.

Use the project's report format where available. For Tiers 2–3 include the following once, referencing existing evidence. Put a blocking decision first. Omit empty categories when the project permits. Explicitly state whether required work remains.

- **Outcome and risk** — scope, tier, reason and revision.
- **Contracts** — changed and preserved behavior, failure outcome, compatibility and actual enforcement sites.
- **Evidence** — group named checks by PASS, FAIL, INCONCLUSIVE or NOT RUN. Include the challenge result, scope and review status.
- **Open work** — owner, next check, reason and acceptance impact for each outstanding requirement.
- **Assumptions and residual risk** — identify caller obligations, uncovered cases and unfinished implementation.

Separate implementation readiness from verification and acceptance. Never grant yourself release authority.

## Specialized references

Read only applicable guides. If a needed guide is unavailable, report the path and continue work that can be justified independently. Leave dependent claims open.

| Trigger | Guide |
| --- | --- |
| Disk, databases, receipts, restart or upgrade | [Persistence](references/persistence.md) |
| Locks, publication, atomics, async or cancellation | [Concurrency](references/concurrency.md) |
| Unsafe operations, unsafe traits or foreign interfaces | [Unsafe and FFI](references/unsafe-ffi.md) |
| Work, memory, latency, allocations, output or I/O limits | [Performance](references/performance.md) |
| Lint configuration, exceptions or tooling diagnostics | [Lints](references/lints.md) |
