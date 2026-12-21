# Trace a promise from source to consumer

For each consequential fact, find its producer and every affected path that can convert it into a decision. Search for constructors, destructuring, trait implementations, adapters, collection operations, cache reads, serializer defaults and final renderers. Include feature-specific paths in scope.

1. Identify the original evidence, its validity period and its scope.
2. Follow each transformation. Record what survives filtering, aggregation, limits and error conversion. Inspect discarded fields, `..` patterns, `.ok()`, `flatten` and fallback branches in context.
3. Identify the first point where the result becomes externally actionable. Confirm that its strength is justified there.
4. Walk backward from each strong claim. Find the condition that permits the claim on every reachable path. If a caller outside the assignment must provide it, name the caller and leave an explicit obligation.
5. Test at the last boundary that could corrupt the distinction. A producer-only test cannot cover an adapter.

## Worked example

Assume a complete search is required for a definitive absence or unique writer. Distinct confirmed identities are counted once.

| Visible identities | Complete | Permitted conclusion |
| --- | --- | --- |
| None | Yes | Absent |
| None | No | Unknown |
| A | Yes | Unique A |
| A | No | Indeterminate |
| A and B | No | At least two, if both are confirmed. Exact total unknown. |

Keep all visible rows identical while toggling completeness. Assert the resulting report category and any cut reason required by the contract. Repeat through a cache or serialization round trip if it can erase that fact.

For readiness displays, distinguish a recorded event from an inference based on other fields. A derived indicator can be useful when labeled and authorized. Never attribute a timestamp or direct observation to an event that was never recorded.
