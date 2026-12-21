# Concurrency, publication and cancellation

Define which state must appear together, when an operation takes effect and which intermediate observations are allowed. Separate safety from progress. A correct result that can wait forever still violates a deadline.

## Locks and atomics

- Document the acquisition order near the locks. Check all paths including callbacks, error cleanup and destructors. Release in the order the invariant requires. Check joins, channel waits and recursive acquisition separately.
- Prepare fallible work before changing shared state. Keep protection through the last dependent action. Avoid blocking I/O, foreign callbacks, arbitrary user code and long computation under a guard.
- For a poisoned lock, propagate failure unless the protected invariant can be shown intact or repaired before reuse. Justify recovery locally. Absence of poisoning alone proves little.
- For each atomic ordering, name the data published and which observation synchronizes access, or explain why the atomic value alone suffices. Multiple atomic reads can mix generations. Use a coherent snapshot, lock or validated protocol where necessary.
- Treat unsafe Send or Sync implementations as critical. Review all safe paths that can mutate shared state.

## Publication example

If a tree page must belong to the generation current at enqueue, identify the enqueue as the observable boundary. A check made after enqueue cannot retract the page. A check just before enqueue can still race with replacement.

Arrange a deterministic test using barriers or a controlled sender. Prepare generation A, pause, publish B and resume A. Inspect the first output and any receipt. Verify the contract permits the actual outcome, such as retry against B or a stale result with no page. Exercise the unchanged generation and contention paths.

Coordinate validation with the enqueue or use a protocol that binds the generation to the accepted result. Do not extend a blocking lock across network delivery. If the promised boundary is actual delivery, establish that separately.

## Async and shutdown

Avoid standard mutex guards across await points. Use a scoped critical section or a deliberate async synchronization design. Move blocking work off the executor. Bound queues, task counts and retries. Define behavior under backpressure and shutdown.

At each consequential await, consider a dropped future, a losing selection branch or a timeout. Check cleanup, durable state and whether detached work may still commit. Use consistent checkpoints or explicitly supervised completion. Test cancellation at controlled suspension points and confirm a later request progresses.

Use multiple workers per competing role when needed. Keep timeouts centralized and bound hangs. Stress tests sample schedules. Report explored bounds for Loom and the exercised configuration for ThreadSanitizer when used. Record applicable missing checks.
