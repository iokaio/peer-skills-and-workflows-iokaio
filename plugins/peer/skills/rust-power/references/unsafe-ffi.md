# Unsafe Rust and foreign interfaces

Treat changes to unsafe obligations and foreign interfaces as Tier 3. First examine the safe alternative. Document a capability gap or measured cost before introducing unsafe code.

## Establish soundness locally

1. Minimize each unsafe region. Put a `// SAFETY:` explanation next to it covering each relevant requirement and the fact establishing it at that point.
2. Check provenance, alignment, validity, initialized range, allocation bounds, aliasing, lifetime and concurrent access. Inspect safe constructors and mutators in the entire module that can invalidate the proof.
3. Hide representation and provide safe operations only where the interface enforces all obligations. Document remaining caller duties under `# Safety` on unsafe functions. Keep operations explicit even inside unsafe functions.
4. Explain unsafe trait implementations individually. For Send justify transfer, and for Sync justify shared references across threads. Address callbacks, interior mutability, destruction on another thread and thread-affine resources.
5. Check panic paths, partial construction and abandoned values. Resource cleanup can rely on normal destruction. Memory safety must survive a forgotten value.

## Document each foreign boundary

| Area | Evidence needed |
| --- | --- |
| ABI and representation | Calling convention, layout, alignment, exact integer widths, valid tags and supported library versions |
| Buffers | Null rules even for zero length, length units, checked byte count, capacity, initialization, encoding and terminators |
| Ownership | Borrow duration, retained pointers, allocator pairing, handle transfer and exactly one release on ordinary paths |
| Execution | Thread affinity, reentrancy, callback registration and quiescence before freeing context |
| Failure | Return codes, partial outputs, cleanup and permitted unwind behavior |

Use ABI-appropriate representations such as `#[repr(C)]` where required. Validate raw values before creating typed Rust values. Numerical bounds alone cannot establish that foreign memory is live. Track that guarantee explicitly. Prevent unwinding across incompatible boundaries. For asynchronous inference, keep buffers and device context alive through actual completion and identify the backend and version tested.

## Verify safely

Exercise safe wrappers with controlled foreign stubs for partial output, invalid reported sizes and cleanup. Challenge a safe precondition classifier with dummy data before any unsafe operation. Never execute deliberately invalid pointers, data races or use-after-free as a challenge.

Use Miri on supported Rust paths when permitted. Exercise the native ABI with supported sanitizers and integration tests where available. Document untested native behavior. Report each changed unsafe site, its justification, remaining foreign assumptions and verification gaps separately.
