# Protect neighboring behavior

Before a fix, choose one behavior that should change and the closest behavior that must survive. Identify shared branches, validation order and state touched by both. Preserve prior regression fixtures through subsequent correction rounds.

## Example of a scoped edit

Assume a project requires authorized duplicate delivery to return the recorded receipt. Verify each applicable case at the public operation.

| Case | Visible result | State assertion |
| --- | --- | --- |
| First approved edit | Success and receipt | Exactly one intended chapter changed |
| Same authorized replay | Same durable receipt | No extra edit, event or version increment |
| Same key with different payload | Project-defined conflict | Original receipt intact |
| Request outside scope | Permitted refusal response only | No unauthorized effect |
| Authority changed since success | Follow current replay policy | No disclosure beyond current entitlement |

A blanket early rejection can break replay. A blanket early receipt lookup can expose information. Identify which checks govern disclosure and which apply only to performing a new edit.

## Compatibility checks

- Reuse old fixtures for CLI syntax, exit status, error categories, configuration and serialized records. Exercise old readers if the project supports them.
- Check dependent builds for exhaustive enum matches, trait bounds, public fields, feature combinations and minimum Rust version when relevant.
- Compare pre/post state at the affected boundary, including unrelated records. Normalize volatile fields only when the contract permits.
- For a correction, rerun the original failing case, a preserved success and affected earlier fixes. If execution belongs elsewhere, transfer all three with their expected observations.
