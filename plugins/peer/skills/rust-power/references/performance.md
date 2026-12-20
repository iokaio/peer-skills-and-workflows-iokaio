# Performance and resource contracts

A function that returns the right answer while multiplying latency is a regression.

## Identify what the change can affect

- Hot paths and algorithmic complexity.
- Allocation count and size; cloning.
- Peak memory.
- Lock contention and synchronization.
- Disk reads and writes; database round trips and read amplification.
- Network traffic.
- Startup and shutdown time.
- For inference workloads: model load time, per-call latency, batch behavior, device memory.

If none apply, say so in one phrase and move on.

## Rules

- Preserve established performance characteristics unless the requested change justifies a tradeoff. If you trade, say what for what.
- Establish invariants once at a trusted boundary and let later operations rely on them. A validated newtype at the edge is cheaper and clearer than a check in every loop iteration.
- Do not introduce repeated validation, unnecessary cloning, extra allocations, or synchronization solely to satisfy a lint when an established invariant already guarantees correctness. Record the invariant instead (see `references/lints.md`).
- Checked arithmetic, `get`, and newtypes are usually free or close to it, but "usually" is not a measurement. In a hot loop, look at what the change does.
- Prefer borrowing to cloning, iterators to index loops, and reused buffers to per-call allocation, where the code stays clear.
- Do not hold a lock across I/O or a long computation.

## Measuring

- Measure consequential claims with a representative workload. "Should be faster" is not a result.
- Use the project's existing benchmarks first. If none cover the path, a small targeted benchmark is acceptable; say that it is new and what it models.
- Benchmark release builds. Run enough iterations to see the noise, and report it. Compare against the unchanged baseline on the same machine in the same session.
- Report the workload, the before and after figures, and the machine. A result within the noise is `Inconclusive`, not a pass.
- If a budget exists (latency, memory, throughput), check against it. If none exists and the path matters, report the measurement and let the owner decide.

## Reporting

Put performance evidence under `Passed`, `Failed`, or `Inconclusive` like any other check. Put unmeasured concerns under `Residual risk`.
