# Unsafe and FFI

Any change here is Tier 3.

## Unsafe

- Use `unsafe` only when safe code cannot do the job or a measured cost justifies it. Try the safe form first and keep the measurement.
- Each `unsafe` block gets a `// SAFETY:` comment naming every obligation of the operations inside and why each holds here: pointer validity, alignment, aliasing, initialization, lifetime, bounds, thread safety. If you cannot write it, the block is not justified.
- Keep blocks minimal. Wrap them in a safe function whose signature and checks make misuse impossible, so the proof lives in one place.
- `unsafe fn` documents `# Safety`: exactly what the caller must guarantee.
- `unsafe impl Send` or `Sync` states the invariant that makes sharing sound.
- Safe code in the same module can break an unsafe block's assumptions by changing a field. Keep the fields an unsafe block relies on private, and treat the whole module as part of the proof.
- Safe Rust may forget a value without running its destructor. Unsafe code must not rely on a destructor running for soundness.

## FFI

A foreign function is an assumption you cannot check from Rust. Next to each declaration, record what you assumed about:

- Ownership: who frees what, and with which allocator.
- Nullability and validity of every pointer, in and out.
- Lengths and units (bytes or elements), and whether strings are NUL-terminated and in what encoding.
- Threading: which thread may call it, and whether it is reentrant.
- Errors: how failure is signalled, and what state remains after it.
- Callbacks: what they may do, and what happens if one panics. A panic must not unwind across a foreign frame unless the ABI is declared to allow it.

Also:

- Validate everything that comes back before building Rust references or slices from it.
- Match the foreign library's layout with `#[repr(C)]` and the exact integer types; do not assume `usize` and a C `int` agree.
- Wrap each handle in a Rust type whose `Drop` releases it, and decide what double release or use after release looks like and how it is prevented.
- GPU and inference runtimes: device memory, context lifetime, and thread affinity are part of the contract. Record which provider and version were actually tested.

## Verification

- Run Miri over tests that exercise unsafe code when it is available. It does not see through FFI calls.
- Sanitizers (address, thread) are the nearest check for FFI paths. List them under `Not run` if unused.
- Deliberate-break targets: remove a bounds check, shorten a lifetime, skip an initialization. Confirm a test or Miri catches each.
- Report every `unsafe` block added or changed, and every FFI assumption, under `Assumed`, one per indented continuation line.
