# Resource limits and performance

For each relevant limit name the unit, scope, enforcement point, exhaustion behavior and observable evidence. Check where the cost is incurred. A bounded result vector can coexist with an unbounded scan.

| Promise | Measure | Inspect |
| --- | --- | --- |
| Output | Rows, serialized bytes or tokens emitted | Final encoding and truncation signal |
| Retained or peak memory | Live bytes including scratch space | Input buffering, clones, capacities and intermediate collections |
| Work | Candidates, comparisons or join iterations | Every costly inner path, including discarded candidates |
| Time | Elapsed time or deadline | Blocking operations, cancellation intervals and overshoot |
| I/O | Bytes, calls or round trips | Retries, prefetch, caching and amplification |
| Concurrency | Active tasks and queued work separately | Admission, backpressure and permit release |

## Two practical checks

**Join budget.** Supply many candidates after an output cap is reached. Count visited candidates separately from emitted claims. If only output is bounded, describe that accurately. If a work limit applies, account before the next unit of work and propagate the cut. Include paths yielding zero results. Do not stop a scan early if doing so would silently change ranking or completeness.

**Outline limit.** Establish whether length means UTF-8 bytes, scalar values, graphemes or another unit. For a positive maximum N test N−1, N and N+1 where representable, plus empty and multibyte text. Exercise alternate constructors and deserialization. Check whether validation before storage also needs a separate bound before input allocation. Verify the specified failure and unchanged state.

Check zero capacity, exact exhaustion, arithmetic overflow and scope resets across pages, retries and workers. Saturation can hide overruns. Use checked accounting where an excess must be distinguished from exact capacity.

## Measure material changes

Inspect complexity, repeated validation, allocations, locking, database calls, startup and shutdown. Prefer borrowing and buffer reuse where clear. For inference distinguish model load, warm latency, batch throughput and peak device memory.

Use an existing representative release benchmark when authorized. Compare the baseline and candidate on the same machine, toolchain, features, dataset and cache conditions. Repeat runs and report spread, workload and actual values. A difference within noise is inconclusive. Evaluate an explicit budget separately from relative change. Without a target, report the tradeoff and avoid inventing a threshold. Record unmeasured risks.
