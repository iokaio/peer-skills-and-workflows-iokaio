# Persistence, failure, and recovery

A service can be entirely panic-free and still corrupt its data. For any operation that changes durable state, the failure contract matters more than the success path.

## Questions for state-changing operations

- What happens if the operation fails halfway through?
- What happens if the process is terminated?
- What happens if disk space is exhausted?
- What happens if the operation is cancelled?
- What happens if the caller retries?
- What happens if the same request arrives twice?
- What happens if a dependency becomes unavailable?
- What happens after a restart?
- Can the operation be safely resumed?
- Can a failure leave persistent state inconsistent?

## Guarantees

Decide which of these the operation actually needs. Then implement and verify those, and state the ones it does not provide.

| Guarantee | Meaning |
|---|---|
| Atomicity | The operation completes entirely or its changes do not take effect. |
| Idempotency | Repeating the operation has the same intended effect. |
| Recoverability | Interrupted work can be recovered to a consistent state. |
| Durability | Committed changes survive the failures covered by the contract. |
| Isolation | Concurrent operations cannot observe prohibited intermediate state. |
| Cancellation safety | Cancelling the operation preserves its stated guarantees. |

## Practices

- **Transactions.** Group changes that must land together in one transaction. Know what the store actually guarantees at commit (journal mode, sync settings) and list it under `Assumed` if you did not verify it.
- **Scope.** Deletes and updates carry an explicit scope. Test that rows or files outside it are untouched. An incremental update must not behave like a full rebuild that drops everything it did not see.
- **Files.** Replace a file by writing a temporary file in the same directory, syncing it, and renaming it over the original. Know whether the directory entry must also be synced for the durability you promise.
- **Platform differences.** Replace-by-rename does not behave the same everywhere. On Windows, renaming over an existing file can fail while another process has the target open, and directory syncing works differently from POSIX. If the project supports Windows, handle and test that case there, and state the durability each platform actually provides.
- **Order of effects.** When an operation spans two stores (a database and an index, a file and a queue), decide which is the source of truth, write so a crash between them is detectable, and make the repair step idempotent.
- **Retries and duplicates.** Give retried operations a stable identity so a repeat is recognized.
- **Resource exhaustion.** Treat a full disk and a failed allocation of a large buffer as ordinary errors with a defined state afterward.

## Formats and migrations

- A persisted or transmitted format is a public interface. Version it. State what older and newer readers do with data they do not understand.
- A schema or format migration must define: forward steps, whether a rollback exists, behavior if interrupted, and behavior if run twice.
- Keep the previous installation usable until the new state is committed. Do not delete the old data until the new data has been verified.
- Test a migration against data produced by the old version, not data produced by the new code.

## Verifying failure behavior

- Inject the failure: a writer that errors after N bytes, a transaction that aborts, a process killed between two steps, a future dropped at an await point.
- After each injected failure, check three things: committed state is intact, unrelated state is unchanged, and the operation can be retried to success.
- Restart tests: stop after commit, reopen, and confirm state is present exactly once.
- What you could not exercise (real power loss, real disk exhaustion) goes under `Residual risk`.
