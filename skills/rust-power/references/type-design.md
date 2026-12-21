# Make ordinary Rust usage preserve the invariant

Ask whether a caller using the simplest available API can accidentally make an unjustified claim. Prefer a small change at the boundary where the fact is known.

## Example of a resolution boundary

For a contract requiring completeness before exact classification, keep raw rows private to the resolver. One possible internal representation follows. Assume the input contains distinct confirmed writer IDs.

```rust
#[derive(Debug, PartialEq, Eq)]
enum Resolution {
    Absent,
    Unique(u64),
    Multiple,
    Indeterminate,
}

fn resolve(ids: &[u64], complete: bool) -> Resolution {
    if !complete {
        return Resolution::Indeterminate;
    }
    match ids {
        [] => Resolution::Absent,
        [id] => Resolution::Unique(*id),
        _ => Resolution::Multiple,
    }
}
```

In a real API carry any required reason, partial results or lower bound. Take completeness from the same lookup as the rows. Expose the resolution to downstream code and exhaustively match it through formatting. Adding a public enum variant can break downstream exhaustive matches.

## Pick only the mechanism that earns its cost

| Failure mode | Option | Check for bypass |
| --- | --- | --- |
| Invalid text constructed | Private newtype with fallible constructor | Deserialization, mutable access, builders and defaults |
| Bytes confused with items | Distinct units and checked conversion | Cast before validation or mixed accounting |
| Missing fact looks observed | Recorded, derived and unknown variants | Defaults and wire mappings |
| Stale publication | Guard tied to validated generation | Guard dropped before visible effect |
| Phase order violated | Explicit enum or typestate for stable transitions | Recovery and cancellation paths |

Use `TryFrom` for fallible conversion. Keep `From` infallible. A derived deserializer may bypass constructor validation. Route it through the checked path where required. A `#[must_use]` warning on a whole value cannot prevent dropping one field. Prefer a private function or focused test when stronger modeling adds complexity without preventing a realistic error.

Use standard types such as `NonZeroU32` when they capture the whole invariant. Where invalid input is routine, return a meaningful `Result` or `Option`. Keep signatures stable when required. For an existing mean function returning a bare integer, consider an additive fallible companion for empty input and describe any remaining compatibility problem.

Consuming a non-Copy value limits reuse through that binding. Callers can still abandon or forget a value. Arrange safe cleanup on normal drop, verify completion explicitly at commit and ensure memory safety even if destruction never runs.
