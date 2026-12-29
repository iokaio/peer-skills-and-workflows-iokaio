# Developing Peer

## Quality for this repository

Changes here follow the profiles selected in
[.quality/config.json](../.quality/config.json), including inherited obligations.
Authored JavaScript and TypeScript also follow the repository's
[code-placement requirements](qualities/code-placement.md).
Object collaborations also follow the
[object-design requirements](qualities/object-design.md).
Verification automation also follows the
[repository automation requirements](qualities/repo-automation.md).
Work that creates, changes or evaluates skills or their effective behavior also
uses the [local skill rubrics](qualities/README.md), including applicable
behavioral proof under [AW-SK-EV4](qualities/skill-evidence.md#aw-sk-ev4).
[Authoring guidance](skill-authoring-guidance.md) explains those choices.
These requirements govern this package, not repositories installing it.

Edit [shared writing guidance](writing-guidance.md) and record formats in
[docs/guidance](guidance), then regenerate their skill-local references:

```sh
node tools/generate-writing-references.mjs
```

All marketplace catalogs distribute the generated `plugins/peer` payload
(directly from Git for Codex and Copilot, and as a deterministic release archive
for Claude Code and Antigravity).
Install the [contributor toolchain](#verify), edit the authoring files at the
repository root, then regenerate and commit the payload with them:

```sh
node tools/generate-plugin.mjs
```

The generator copies the runtime files selected in
[plugin-payload.mjs](../tools/lib/plugin-payload.mjs), preserving their bytes and
executable modes. It excludes Git metadata, tests, authoring-only tools and the
root lockfile. The root `package.json` is the development manifest, so the
payload receives a derived `package.json` with only its runtime fields: name,
privacy, license, description and the Node.js engine. Development fields are
removed, and an unclassified field refuses generation. Before copying, it lints every authored JavaScript source
selected for the payload and refuses generation if lint fails or the toolchain
is missing. The gate proves those sources are all lint targets, then checks
payload byte and mode parity. Third-party `node_modules` remain manifest-pinned
and excluded from lint. The generator also refuses links in selected source
paths or existing output. Do not edit `plugins/peer` directly. Linked development
installations continue to use the authoring checkout.

## Verify

Contributor verification requires Node.js `^22.13 || >=24`, declared as the
root `devEngines`, and Git 2.31 or later, which evidence capture needs for
`--path-format=absolute`; CI uses Node 24. Installed plugin and linked runtime
tools keep their Node.js 22 minimum and need no authoring dependency install. The
authoring toolchain is the root package's locked development dependencies.
A new Orca worktree installs it automatically; otherwise install it once per
checkout, and again when `package-lock.json` changes:

```sh
npm ci --ignore-scripts
```

The root `.npmrc` disables dependency lifecycle scripts for every install,
including Orca's. `npm run lint`, `npm run verify` and `npm test` run the
commands below.

```sh
node tools/verify.mjs                   # complete local gate
node devops/scripts/lint.mjs --only=<check>
node tools/lint.mjs                     # authored JavaScript and formatting
node tools/validate.mjs                 # skill metadata
node tools/generate-writing-references.mjs --check
node tools/generate-plugin.mjs --check   # generated payload membership, bytes and modes
node tools/generate-vendor.mjs --check  # needs npm and registry access or --cache
```

The complete gate runs every check in the one [check suite](guidance/check-suites.md):
lint, metadata, generated writing references, vendored dependencies, native
plugin declarations, payload lint coverage and parity, package links, the
[house lints](guidance/house-lints.md) and all offline tests. A failing
check does not stop the others, so one run reports every independent failure.
Missing authoring tools fail with the install command, and only the checks that
need them are reported as not run; verification never installs them. Runtime
references must also resolve inside the installed payload. The gate does not
require personal skill installation.
`install.mjs check [<set>]` additionally checks personal links and hook definitions.
The [behavioral suites](../tests/skills/README.md) document paid model runs started
separately; offline checks do not establish model behavior.
To record the complete gate for a staged candidate so reviewers can validate
the result instead of rerunning it, run `node devops/scripts/evidence.mjs capture`;
[evidence records](guidance/evidence-records.md) describes selecting and
validating the record.

Lint selects tracked and unignored authored `.js`, `.mjs` and `.cjs` files plus
`.githooks/commit-msg`. It excludes every `node_modules` directory and the
generated `plugins/peer` copy, whose sources it checks instead. ESLint applies
JavaScript recommended and Node module rules against the Node.js 22 runtime
floor, with explicit CommonJS handling for the commit hook. Prettier runs last,
using single quotes and 120 columns. Any warning fails, and inline disables
cannot bypass the gate. Fix findings; rule exceptions belong in the explicit,
justified configuration in [eslint.config.mjs](../eslint.config.mjs).

Run lint before a focused test, for example:

```sh
node tools/lint.mjs && node --test tools/test/lint.test.mjs
```

## Dependency security

After installing the authoring toolchain, run the network-dependent review:

```sh
node tools/security-review.mjs
```

It checks vendor integrity and generated payload parity before reviewing two
graphs: development dependencies locked at the root, and shipped runtime
dependencies locked in `tools/vendor`. Runtime review installs the lockfile in isolated
temporary staging with scripts disabled, requires the installed bytes to
reproduce the committed vendor manifest, then checks the staged graph with npm's
hidden lock retained. It never runs npm inside `tools/vendor`. The identical
plugin copy is covered by parity rather than scanned as a third graph.

The command prints JSON evidence to stdout and verdict summaries to stderr.
Completed graph scans record their lockfile hash, scan time, Node/npm identity,
advisory findings and signature coverage; failed runtime installs retain their
lockfile hash and installation evidence. Exit status 0 requires both graphs and integrity
checks to pass: any advisory severity, invalid or missing signature, incomplete
coverage, malformed report or unavailable scanner fails with status 1. Usage
errors exit 2. Available attestation evidence is retained; a passing signature
verdict does not assert that every package has an attestation. The review never
runs `audit fix` or applies suppressions.

The separate [security workflow](../.github/workflows/security.yml) runs weekly,
on manual dispatch and on dependency, scanner or security-workflow changes in
pull requests. It pins npm 11.16.0, whose scanner flags and report shapes were
verified with Node 24. Security stays outside the offline gate and commit hook.

## Commit gate

Commits follow [conventional-commit guidance](guidance/conventional-commits.md).
Install the repository hook once per clone:

```sh
node tools/install-hooks.mjs
```

Each commit attempt lints the message and runs the complete local gate. Install
the authoring toolchain from [Verify](#verify) first; the hook fails if it is
missing and never installs packages. The hook tests the working checkout; when
staging only part of a change, ensure the staged change is complete.
`node tools/commit-verify.mjs <message-file>` runs the same gate directly. Git
commit hooks are separate from the agent support hooks.
