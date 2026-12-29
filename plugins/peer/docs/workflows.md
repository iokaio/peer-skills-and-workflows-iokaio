# Configuring supervised plan workflows

## Configure

[defaults.yaml](../defaults.yaml) assigns named worker profiles (agent, model and
optional effort) to plan roles and review seats. Local overrides live in
`.peer-skills-and-workflows/config.yaml` and
`.peer-skills-and-workflows/plans/<plan>.yaml`, with optional phase sections;
operator overrides take precedence.

```sh
node tools/resolve.mjs --repo <checkout> --run <orca-run-id> [--plan <name>] [--phase <id>]
```

The coordinator resolves settings from its own checkout and passes effective
values and absolute record paths to workers.
[Configuration precedence and launch checks](../workflow/ORCA.md#configuration)
define the contract. Configuration and skill frontmatter use UTF-8 YAML 1.2 Core
with a restricted plain-data model; the [YAML reader](../tools/lib/yaml.mjs) owns
accepted constructs and diagnostic rules.

## Bind a repository

Invoke `bind-agent-workflow` for the target checkout. It discovers repository
guidance, quality selection and verification requirements, then records a local
source map in the ignored `.peer-skills-and-workflows/` directory. Adoption
changes no tracked files. Check mode reports currentness and readiness without
changing project files or workflow records.

The coordinator establishes or refreshes this binding before dependent plan
work. Missing quality profiles require operator initialization. See the
[binding contract](../workflow/BINDING.md) for storage, readiness and recovery.
Plan run records stay in the coordinator's checkout; disposable scratch stays
outside it. [Records](../workflow/RECORDS.md) owns their layout and lifetime.

## Workflow references

| Reference | Owns |
| --- | --- |
| [Process](../workflow/PROCESS.md) | Roles, phases, execution releases and landing |
| [Review](../workflow/REVIEW.md) | Quality allocation, seats, rounds, findings and severity |
| [Adjudication](../workflow/ADJUDICATION.md) | Independent assessment and paired reconciliation |
| [Orca mapping](../workflow/ORCA.md) | Configuration, runtime mapping and worker communication |
| [Binding](../workflow/BINDING.md) | Local source maps, readiness and snapshots |
| [Records](../workflow/RECORDS.md) | Retained state, evidence, scratch and templates |
