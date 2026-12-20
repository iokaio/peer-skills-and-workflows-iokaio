# Concurrency and async

## Locks

- When more than one lock exists, fix an acquisition order, document it where the locks are declared, and follow it everywhere. This prevents circular waits among the locks that follow the order. It does not prevent other deadlocks: a lock outside the order, re-locking a non-reentrant mutex, waiting on a channel or join handle while holding a guard, or a callback that takes a lock.
- Hold a guard for the shortest span that keeps the invariant. Do not call unknown code, perform blocking I/O, or wait on another thread while holding one.
- Compute fallible results first and write last, so a panic or early return cannot leave a half-applied update.
- State what another thread can observe mid-operation, for example that reading two values one after the other may see a total that is briefly off.

### Poisoning

A poisoned lock means a thread panicked while holding it. Decide what that means for the data:

- Recover with `PoisonError::into_inner` when no critical section can panic partway through an update, or when the invariant can be validated or repaired before the data is reused.
- Otherwise propagate the poison as an error.

State the argument where you recover.

## Atomics

- Justify each `Ordering`. Do not default to `SeqCst` out of caution or to `Relaxed` out of optimism.
- A sequence of atomic operations is not atomic as a whole. If two values must change together, use a lock or a single atomic that encodes both.

## Async

- Do not hold a `std::sync` guard across an `.await`. Narrow the guard's scope, or deliberately use an async-aware lock and know that it permits suspension while held.
- Do not block the executor: no blocking I/O, long computation, or `std::thread::sleep` on an async task. Move it to a blocking pool.
- **Cancellation.** A future can be dropped at any `.await`. For each await point inside a state-changing operation, ask what state is left if execution never resumes. `select!` branches and timeouts cancel the losing futures.
- Make multi-step mutations cancellation-safe: complete them in a task that is not cancelled with the caller, or structure them so each await point leaves consistent state.
- Bound queues and concurrency. An unbounded channel or unbounded task spawning turns load into memory growth.
- Shutdown is a contract: say what in-flight work does when shutdown begins.

## Unsafe concurrency

`unsafe impl Send` or `Sync` needs the full treatment in `references/unsafe-ffi.md`: name the invariant that makes sharing sound and why it holds.

## Testing

- Use several threads per direction or role; one each often cannot produce the interleaving.
- Give tests that could hang a timeout, held in one constant.
- Stress tests sample interleavings. Report them as sampling, and list exhaustive tools (`loom`, ThreadSanitizer) under `Not run` when they were not used.
- For cancellation, drop the future at each await point in a test and check the state afterward.
