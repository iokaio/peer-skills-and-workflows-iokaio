# Contracts, types, and obligations

## Levels

| Level | Example |
|---|---|
| Function | A calculated offset cannot exceed the buffer length. |
| Type | A validated identifier cannot hold an invalid value. |
| Component | An index update preserves existing unrelated records. |
| System | A failed upgrade leaves the previous installation usable. |
| Operational | Restarting a service recovers committed state without duplication. |

Work at the highest level the change affects. A small edit to a serialization function is a system-level change if its output is persisted: it touches upgrades, backward compatibility, and existing installations.

## Preservation

A function can index every changed file, return the right count, never panic, and still delete records outside the requested scope. It meets its positive contract and breaks a component invariant.

For each state-changing operation, list what may change. Everything else must be unchanged on success, on failure, on interruption, and on retry. Test preservation directly: populate unrelated state, run the operation, and compare the unrelated state before and after.

## Contracts in types

A precondition in a comment must be re-established by every caller. One carried by a type is established once, at construction. Prefer, in order:

1. A type that makes the bad state unrepresentable: `NonZeroU32`, an enum instead of flag pairs, a non-empty wrapper.
2. A newtype with a private field and a checked constructor (`new` or `TryFrom`).
3. A `Result` or `Option` return when callers can legitimately pass bad input.
4. A documented precondition with `debug_assert!`, when the first three cost too much.

A signature the user specified overrides this ladder. So does compatibility: do not retype an existing public parameter without authorization.

```rust
/// A percentage in 0..=100.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Percent(u8);

#[derive(Debug, PartialEq, Eq)]
pub struct OutOfRange(pub u8);

impl TryFrom<u8> for Percent {
    type Error = OutOfRange;
    fn try_from(v: u8) -> Result<Self, OutOfRange> {
        if v <= 100 { Ok(Self(v)) } else { Err(OutOfRange(v)) }
    }
}

impl Percent {
    /// Returns `total * self / 100`, rounded down. Never panics.
    pub fn of(self, total: u32) -> u32 {
        // Invariant of this type: self.0 <= 100, so the quotient is <= total.
        (u64::from(total) * u64::from(self.0) / 100) as u32
    }
}
```

### What ownership does and does not guarantee

- Taking `self` by value means a non-`Copy` value can be used through that method at most once. It does not make the caller use it: the value can be dropped or forgotten.
- `#[must_use]` produces a compiler diagnostic. It does not enforce completion.
- If abandoning a value must be safe, make `Drop` do the safe thing (roll back, release). If completion is required, check for it explicitly where the work is committed.

## Narrowing conversions

- Use `T::from(x)` when the conversion is lossless.
- Use `T::try_from(x)` when the bound depends on runtime values, and propagate the error in a fallible function.
- Use `as` only when an invariant visible in the same module proves the bound, the function is infallible, and the bound is stated beside the cast, as in `Percent::of`. Hot paths may prefer this form.
- Do not fold an "impossible" conversion failure into a value that already means something else, such as the `None` that means "empty input".

## Operator obligations

| Operation | Risk | Options |
|---|---|---|
| `+`, `-`, `*` on integers | Overflow. Whether it panics or wraps depends on the profile's `overflow-checks` setting, so behavior can differ between builds | `checked_*` with handling; `wrapping_*` or `saturating_*` when that is the intended arithmetic; widen to a type that cannot overflow and state the bound |
| `/`, `%` | Zero divisor; for signed types also `MIN / -1` and `MIN % -1` | `checked_div` / `checked_rem`; an unsigned `NonZero*` divisor; an earlier guard covering both cases |
| `v[i]`, `&s[a..b]` | Out of bounds; string slices also fail off a char boundary | Iterators, `get`, `split_at_checked`, `chunks_exact`, slice patterns; plain indexing where the loop bound is the length |
| `unwrap`, `expect` | Panic | `?`, `ok_or`, `let ... else`; `expect("invariant")` only for a real internal invariant |
| Floats | NaN breaks ordering and equality | Reject NaN at the boundary, or use `total_cmp` |
| `let _ = fallible()` | Discards an error | Handle it, or state why ignoring is correct |

Choose with the hot path in mind. One validated boundary is better than a checked operation on every iteration.

## Panics and unfinished code

- Libraries and long-running services should not panic on any input. A panic is for a broken internal invariant.
- Public functions document `# Errors`, `# Panics`, and for `unsafe fn`, `# Safety`.
- Do not put reachable `todo!()` or `unimplemented!()` in a production path without explicit agreement. If agreed, list each one under `Incomplete`.

## Loops, recursion, and function size

- For non-trivial loops, know the invariant and the quantity that decreases.
- Bound recursion over input-controlled depth. Recursive data types also recurse in derived `Drop`, `Clone`, `Debug`, and `PartialEq`.
- Function length is a maintainability signal, not a correctness rule. Some long state machines have clear contracts. Split a function when you cannot state what it guarantees.

## Untrusted input

- Bound everything the input controls: total size, nesting depth, element counts, and allocation sizes taken from length fields. Check a declared length against the bytes present before allocating.
- Watch for amplification, where a small input yields a large structure. Say which limits the code enforces and which the caller must.
- Reject malformed input as a whole, with an error that locates the problem, unless lenient parsing was requested.
- Decide the open cases (trailing bytes, duplicates, empty values, unknown fields) deliberately and report the choices.

## Changing a public interface

Suppose `pub fn mean(values: &[i32]) -> i32` panics on an empty slice.

1. The contract cannot honestly cover empty input: any `i32` it returns would look like real data.
2. Additive option: add `try_mean(&[i32]) -> Option<i32>`, move internal callers to it, and deprecate `mean` according to project policy.
3. If `mean` itself must stop panicking, a behavioral incompatibility remains. Put the choice to the user: change the signature (breaking), or define and document a value for empty input. Do not pick silently.
4. Report the migration impact: which callers, which crates, which persisted or published behavior.
