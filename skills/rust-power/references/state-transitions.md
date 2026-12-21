# Check behavior across operations

Name the initial state, event, permitted next state, returned value and durable effects. Include identities and versions when they distinguish a retry from a new request. Select sequences whose history affects the outcome.

## Use different values for historical roles

Suppose revision must use the selection immediately preceding the latest switch.

| Sequence | Current | Revision selection |
| --- | --- | --- |
| Start A, switch B | B | A |
| Start A, switch B, switch C | C | B |
| Start A, switch B, reject C | B | A, assuming rejection preserves history |

The first row alone accepts an implementation that always uses A. Assert the selection actually passed to revision. A coincidentally identical verdict cannot establish the right model was used.

## Choose additional histories

- Repeat success with the same logical request. Then change the identity or payload to test the deduplication boundary.
- Fail before commit and retry. Separately lose the reply after commit and retry. Compare effects and receipts.
- Cancel after acquiring a resource. Confirm cleanup and progress of a subsequent request.
- Interleave two operations at a shared decision. State which orderings the contract allows.
- Restart after a durable transition. Reconstruct state from storage and compare the next operation with uninterrupted execution.

For longer histories use a small independent model tracking only externally relevant state. Compare after each event and retain the shortest failing sequence. Avoid adding a framework for a defect that two deterministic rows expose.
