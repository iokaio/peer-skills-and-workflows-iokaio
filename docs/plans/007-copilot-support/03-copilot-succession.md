# Increment 3: Copilot succession

Status: **In progress**. Builds on the delivered
[Plan 007, Increment 2](02-native-plugin-catalog-and-linked-installer.md)
package and installer and keeps the
[operator decisions](00-copilot-support.md#operator-decisions) in force:
macOS-only verification, opt-in Copilot behavioral tests with
`standingEngines` unchanged, shared skill links by default and the
`COPILOT_HOME` rules Increment 2 delivered. This document supplies no
execution release.

## Outcome

An operator can enable `successor` in a GitHub Copilot CLI root session,
observe its turn and compaction limits, and hand the task to a fresh Copilot
session through Orca when a limit is reached. The successor receives the
original instructions, including corrections and stop boundaries that
predate compaction. Session-scoped reminders reach the session from either the
native plugin or the linked workflow installation. Claude Code, Codex and
Antigravity succession, and Increment 2's hook isolation for every engine,
stay unchanged, except for two succession changes shared by all four engines:
the error reported when the chain lock cannot be created for a reason other
than `EEXIST`, and use of the session spelling the log records, including when
a command is given a session UUID in another case.

The increment extends the existing observer, instruction capture, hook
handler, installer and transfer protocol with a `copilot` engine. It adds no
new record format, store, transfer phase or cache unless implementation shows
one is necessary.

## Copilot runtime behavior

Copilot support depends on the record and hook shapes described here, not on
the CLI version. They are established for CLI `1.0.117` on macOS with linked
hooks, a local `--plugin-dir` or local Git marketplace hooks, though not every
behavior on every route. Inline `explore` subagent and custom-agent log
records, and their exclusion from root counts, were observed there with linked
hooks. Three behaviors are established only on an earlier CLI build: raw
subagent hook input fields, delivery of `sessionStart` `additionalContext` to
the model (where `1.0.117` records hook output emission only), and duplicate
`sessionStart` reminders. GitHub-hosted marketplace transport and other
versions and routes are unverified.

- **Log location and records.** Each session writes
  `$COPILOT_HOME/session-state/<session-id>/events.jsonl` (`~/.copilot` when
  `COPILOT_HOME` is unset). Every record is a JSON object with `type`, `id`,
  `parentId`, `timestamp` and `data`. A session log begins with `session.start`
  naming `sessionId`, schema `version` `1`, `producer` `copilot-agent` and
  `copilotVersion`.
- **Prompts and model steps.** A submitted prompt is a `user.message` whose
  `data.content` holds the text as typed and `data.transformedContent` holds
  the text Copilot sent to the model (including prepended metadata and hook
  reminders). Each prompt carries `messageId`, `interactionId` and `delivery`
  (`"idle"` for a new prompt). An `assistant.turn_start` marks a model step,
  not a user turn. `parentAgentTaskId` appears on root prompts and does not
  identify a subagent.
- **Environment identity and resume.** Shell commands in a session receive
  `COPILOT_AGENT_SESSION_ID`, matching the `session.start` `sessionId` and log
  directory name. Hook commands receive `sessionId` only in their JSON input.
  A resumed session keeps its `sessionId` and log, appends `session.resume`
  without a second `session.start`, fires `sessionStart` with `source`
  `"resume"`, and runs `userPromptSubmitted` before writing the resumed prompt.
- **Non-operator records and inline subagents.** The system prompt
  (`system.message`), loaded custom instructions (`instruction.update`),
  invoked skill bodies (`skill.invoked`), tool activity and hook runs
  (`hook.start`, `hook.end`) are written to the same log. On CLI `1.0.117` with
  linked hooks, inline `explore` subagent and custom-agent records carried a
  top-level `agentId` (with `data.source` `agent-<root session id>` on
  `user.message`), which distinguishes them from root records. The raw
  subagent hook input fields `sessionId` (equal to `agentId`), `agentType` and
  `parentAgentId` were observed only on an earlier CLI build.
- **Memory lookup record.** Interactive sessions write a root `user.message`
  with `data.source` `memory`, empty `data.content`, no `delivery`, `messageId`
  or `__copilotOriginatingMessageId`, and absent or empty `attachments` before
  a prompt. Observed active repository memory uses this same empty-`content`
  shape and places cited memory facts only in `transformedContent`.
- **Compaction.** Manual `/compact` writes `session.compaction_start`
  followed by `session.compaction_complete` sharing `data.compactionAttemptId`,
  with `data.success` `true`, `data.outcome` `applied` and `data.trigger`
  `manual`. Automatic background compaction at the context threshold writes the
  same applied root completion shape with `data.trigger` `threshold`. Other
  automatic triggers remain unobserved.
- **Rewind and fork.** On CLI `1.0.117`, an end-of-session `/fork` created a
  separate session directory whose `session.start` kept the original record
  `id` but had its own `sessionId` and `timestamp`. The other earlier records,
  including every prompt, were copied in order with their `id`s. The original
  session stayed intact, and `session.info` with `data.infoType` `"fork"` was
  appended to both logs. A conversation-only `/rewind` deleted the rewound
  events (and any rewound-past `fork` record) from `events.jsonl` in place and
  appended root `session.info` with `data.infoType` `"rewind"`. File-restoring
  rewind, rewind to the first prompt, rewind across a manual compaction, and an
  earlier-point fork (via forking, rewinding the copy and forking again) were
  also observed on CLI `1.0.117`; rewind across an automatic compaction remains
  unverified.
- **Hooks, output and trust.** User hook files in `$COPILOT_HOME/hooks/*.json`
  (`{"version": 1, "hooks": {...}}`, `type: "command"`, `bash` string) can fire
  on `sessionStart`, `userPromptSubmitted`, `agentStop` and `sessionEnd`. Peer
  registers only `sessionStart`, `userPromptSubmitted` and `agentStop`, through
  both plugin `hooks/copilot.json` (expanding `${COPILOT_PLUGIN_ROOT}`) and
  linked `$COPILOT_HOME/hooks/peer-successor.json`. Hook
  inputs carry `sessionId`, `timestamp` and `cwd`, plus event-specific fields
  (`source`/`initialPrompt`, `prompt`, or `transcriptPath`/`stopReason`/`stop_hook_active`).
  `userPromptSubmitted` can fire before `sessionStart`, so handlers cannot rely
  on cross-event order. Top-level `{"additionalContext": "…"}` is emitted on
  `sessionStart` and `userPromptSubmitted` and reaches the model on
  `userPromptSubmitted` (appended to `transformedContent` as
  `<system_reminder>` without altering `content`); model receipt of
  `sessionStart` `additionalContext` was established only on an earlier CLI
  build. On an earlier CLI build, a Claude-style `hookSpecificOutput` wrapper
  did not reach the model on `sessionStart` or `userPromptSubmitted`, so Peer
  emits top-level `additionalContext`.
  `{"decision": "block", "reason": "…"}` on `agentStop` continues the model
  once as a `queued` `user.message` carrying top-level
  `__copilotOriginatingMessageId`, followed by `agentStop` with
  `stop_hook_active: true`. In headless prompt mode with a local
  `--plugin-dir`, pass `--trust-folder`; hooks may not run in an untrusted
  directory without it. Interactive and saved folder trust prompts and local
  Git marketplace hooks were observed on CLI `1.0.117`; GitHub transport was
  not. With both plugin and linked
  hooks active, Copilot runs both without deduplicating `userPromptSubmitted`
  reminders; duplicate `sessionStart` reminders were observed on an earlier CLI
  build and may still occur.

An unfamiliar message delivery leaves new turns unverified, and an unfamiliar
compaction result is not counted. Other unknown record types are ignored, so
agent, rewind or fork shapes not yet observed could go unnoticed. The
implementation never infers an event name or field.

## Contract

### Session source and root identity

- Add a `copilot` adapter to the
  [session observer](../../../tools/lib/succession.mjs) and its
  [locator](../../../tools/succession.mjs). Resolve the log under the same
  home the session uses: `COPILOT_HOME` when it is an absolute path, otherwise
  `~/.copilot`. An empty, padded or relative `COPILOT_HOME` is refused, as the
  installer refuses it, never redirected to the default.
- Establish the session from `COPILOT_AGENT_SESSION_ID` when the session's
  commands receive it, from an explicit `--session`, or through the existing
  marker procedure. A log is the root's own only when its directory name, every
  `session.start` `sessionId` in it and the requested identity agree. The
  `transcriptPath` in an `agentStop` input corroborates the path; it does not
  replace that check. Never choose a log by recency.
- Read a log whose `session.start` declares schema `version` 1 from
  `copilot-agent`, whatever its `copilotVersion`, and report the producer
  version with each observation. Ignore record types the adapter does not use.
  Refuse a log with no `session.start`, an unknown schema version or producer,
  or contradictory session identities; an unrecognizable log is an error, not
  an empty count. The version must equal 1 exactly as written: `1.0` is
  accepted, but `1.0000000000000001`, which parsing rounds to 1, is not.
- Count only the root session. Another session directory, a subagent's or
  custom agent's activity and a forked or copied session never contribute to
  the root's counts or instruction evidence, whichever way Copilot records
  them. If live proof shows child activity inside the root's log, the adapter
  excludes it by the identifiers Copilot actually records; until then a
  record that cannot be attributed to the root is not counted.

### Counting turns and compactions

- Count one turn per root `user.message` submitted as a new prompt,
  identified by `messageId` (falling back to the record `id`). Model steps,
  tool calls, hook runs, system and instruction records, and replayed or
  repeated lines add no turn. A compaction request is not a turn.
- Input sent while a turn is running, a queued prompt or another way of
  steering the current turn contributes its original text but adds no turn,
  as for the other engines. CLI `1.0.117` records input sent during a running
  turn as a `queued` `user.message` whose top-level
  `__copilotOriginatingMessageId` names an earlier root `messageId`. That shape
  leaves turn verification unchanged, and capture keeps its text verbatim with
  a reconciliation limitation unless it matches a blocking `agentStop` reason.
  A `user.message` whose `delivery` value or other marker the adapter does not
  recognize leaves new turns unverified: the observation
  reports `turns.verified: false` with the reason, keeps the last established
  turn count, and still records compactions and instruction text. An
  established count at the limit still makes succession due; an unverified
  observation supplies no new due evidence. While turns are unverified and
  succession is not due, `sessionStart` and `userPromptSubmitted` reminders say
  that new turns are not being counted, that the turn limit will not trigger for
  the rest of the session and that the user can request a handoff.
- The one exception is the empty record Copilot writes for its own memory
  lookup: a root `user.message` with `data.source` `memory`, `data.content` `""`,
  no `delivery`, `messageId` or `__copilotOriginatingMessageId`, and absent or
  empty `attachments`. It adds no turn, leaves turn verification unchanged and
  is not captured. Any deviation keeps the ordinary rules, because it could be
  operator input. Everywhere in this contract, a message is attachment-free only
  when `attachments` is absent or an empty array; any other value counts as an
  attachment.
- Count each completed compaction once, by the identity of the record that
  shows it completed. Count only the observed applied root completions
  (`manual` and `threshold`). An explicitly failed compaction (`data.success`
  `false`), a start record, a subagent record and a replay add none and leave
  compaction observability unchanged, neither raising nor clearing a warning.
  A root completion with any other result or trigger, such as an outcome of
  `skipped` or `cancelled` without `data.success` `false`, does not count: it is
  reported as not established and keeps the established count. While that is so
  and succession is not due, `sessionStart` and `userPromptSubmitted` reminders
  say that some compactions are not being counted, that the compaction limit may
  not trigger and that the user can request a handoff. Later `manual` and
  `threshold` completions still count, so the limit can still be reached. When
  turns are also unverified, one reminder gives both warnings and offers the
  handoff once. Checkpoint files or a summary counter in session metadata
  do not count on their own; they may corroborate a completed compaction only
  after live proof shows how they correspond to it.
- A resumed session keeps its counts. A fresh successor gets its own counts and
  source boundary while its predecessors' history is retained. A truncated
  already-established log remains a lower bound, and the existing deduplication
  and monotonic counts apply.

### Original instructions and provenance

- Add a `copilot` adapter to
  [instruction capture](../../../tools/lib/successor-instructions.mjs) using
  the existing version 1 source record: task boundary and rationale, ordered
  entries with their source lines and record identities, content digests,
  source-prefix integrity and limitations.
- Capture each root `user.message` `data.content`, in log order, except the
  [empty memory record](#counting-turns-and-compactions), including
  steering, corrections and amendments within the task boundary. Record its
  `id`, `parentId`, `messageId` and `interactionId` as provenance. Never use
  `transformedContent`: Copilot's additions are not operator input.
- Exclude system prompts, loaded custom instructions, skill bodies, tool
  results, hook inputs and outputs, injected reminders and compaction
  summaries. The `initialPrompt` and `prompt` fields of hook input are copies,
  not a source. A queued `user.message` naming an earlier root prompt is
  excluded from capture and limitations only when its `data.content` is
  byte-identical to `output.reason` of an unconflicted, identifiable,
  successful root-level (non-subagent) blocking `agentStop` hook invocation
  between the first occurrence of the originating root prompt (tracked across
  the whole log, including lines before `fromLine`) and the queued message,
  with each blocking hook invocation excusing one distinct message identity
  bound to its originating prompt (replays stay excluded while the invocation
  remains unconflicted; conflicting or unidentified root stop records excuse
  nothing, and queued messages with
  [attachments](#counting-turns-and-compactions), no usable identity, reused
  identities naming a different prompt, or any mismatch keep verbatim capture
  and reconciliation). A root queued message naming a prompt the log does not
  record earlier, or reusing an excused identity without naming a prompt, is
  also captured verbatim and indexed for reconciliation. Any other queued
  message that names no prompt is captured without that limitation. A
  user-channel message still needs the existing authority reconciliation; its
  channel does not establish who wrote it.
- Content that is not a string, an attachment without text and any marker
  showing that text was shortened or replaced become indexed source
  limitations (retaining available text, never filling from
  `transformedContent`, a summary or another record). No such marker is
  established for Copilot's `user.message`, so capture cannot report one yet.
  When an observed record or Copilot's published schema establishes one, add
  detection and a deterministic test for that shape, including reconciliation
  before transfer.

### Ambiguous, incomplete or changing logs

- Copilot appends to the log while the session runs. A partial final record or
  non-lossless UTF-8 byte sequence is refused across all Copilot reads without
  changing counts or the committed capture (marker scans record unrelated
  invalid-UTF-8 logs as excluded without aborting discovery); re-observe or
  retry capture against a settled snapshot, and report a persistent failure.
  A malformed record elsewhere, a changed or shortened prefix of captured
  bytes and an identity conflict refuse and leave the last committed capture
  intact.
- Each root `session.info` with `data.infoType` `"rewind"` at or after
  `fromLine` (excluding subagent records and tolerating absent or non-object
  `data`, never matching `data.message`) is reported as an indexed source
  limitation requiring reconciliation before transfer, recording its one-based
  line, reason and original non-blank record `id` (or `null`), without
  `infoType`. Surviving root `user.message` text stays verbatim, removed
  prompts are never reconstructed, and strict changed-prefix refusal still
  protects already-captured bytes. An intact separate-session `/fork`
  (`data.infoType` `"fork"`) copies complete history and leaves the original
  intact, so it adds no limitation; a fork shape that omits or replaces earlier
  prompts would require reassessment.
- Unrecognized ambiguity that affects instructions is a source limitation
  handled through `reconcile-source` or a transfer amendment, under the
  existing [successor mechanics](../../../skills/successor/references/mechanics.md).

### Compaction and reminders

- Decode Copilot hook input in the
  [hook adapter](../../../tools/lib/successor-hook-events.mjs) and deliver
  reminders through the existing `hook` command in
  [tools/successor.mjs](../../../tools/successor.mjs). Prefer Copilot's own
  events, whose inputs are observed: `sessionStart` restores context when a
  session starts, `userPromptSubmitted` restores context before the
  prompt is handled, and `agentStop` requests at most one continuation, guarded
  by `stop_hook_active`, when established counts make succession due or the
  observation fails. Unverified turns alone do not continue a stop; the
  `sessionStart` and `userPromptSubmitted` reminders report them. Copilot also
  runs hooks registered under Claude Code event names with Claude Code's field
  names; either registration satisfies this contract if live proof shows it
  delivers the reminder.
- Hook output schemas follow the
  [Copilot runtime behavior](#copilot-runtime-behavior) above. All remaining
  native proof items must complete before landing; if no supported output
  delivers reminders on a tested CLI version, implementation stops and returns
  the reminder outcome to the operator rather than relabeling explicit checks
  as automatic reminders.
- Hooks look up the chain by the exact engine and session pointer. Unregistered,
  disabled and completed chains, other sessions and any subagent event produce
  no reminder or continuation. A hook may run before Copilot records the prompt
  or a finished compaction, so a not-due reminder asks for an explicit
  `observe` before task work. Counts come only from the log; a hook never
  increments them, transfers ownership, edits task files or changes the UI.
  Because Copilot runs overlapping hook sources for one event, on `.lock`
  `EEXIST` a Copilot hook watches the lock's parent directory, immediately
  rechecks exclusive creation to cover a release during setup, and rechecks on
  each directory change (keeping the watch open if another waiter wins and
  closing it on every exit). The 30-second whole-command hook limit remains the
  outer safeguard: waiting ends 20 seconds after process start, reserving 10 of
  the 30 seconds for the final attempt, log observation and contention report.
  On notification failure or wait exhaustion (including a missed notification,
  which delays acquisition only until that point), the hook makes one final
  exclusive attempt; if the lock is still held, it preserves `.lock`. After a
  wait, the hook answers from the chain state read under the lock, so a chain
  disabled, completed, transferred or retired meanwhile gets the response for
  its new state. If it cannot create the lock or read the state under it, it
  reads the state once more without the lock or a further wait, and reports the
  first error (the original `EEXIST` cause for a held lock) unless that read
  shows such a change. Only exclusive creation grants ownership, and elapsed
  time never proves abandonment. Explicit commands and other engines fail
  immediately on `EEXIST`, whose message is unchanged.
- For all four engines, any other error creating the chain lock fails
  immediately without waiting, or ends a Copilot hook's wait at once. The
  report names the lock path, the actual error and the advice to resolve it
  before retrying. Its detail is the message when that already starts with the
  error code, the code followed by the message when it does not, whichever of
  the two exists alone (the code also when the message only repeats it), or
  `unknown error` when neither does. The original error is kept as `cause` and
  `.lock` is left untouched. Commands and Antigravity hooks exit with status
  `1`, leave stdout empty and write the report to stderr. Copilot, Claude and
  Codex hooks exit with status `0` and deliver the report as an unverified
  observation, except that a stop with `stop_hook_active` set to true returns
  `{}` and a Copilot hook follows the reread rule above.
- After compaction, the next prompt's reminder restores the chain location and
  observed counts. Whether Copilot fires `sessionStart` on resume, and with what
  `source`, is confirmed live; the first resumed prompt's reminder is required
  either way, and an idle resumed session needs none.

### Plugin and linked hook ownership

- **Native plugin.** Keep `.github/plugin/plugin.json`'s explicit
  `"hooks": "./hooks/copilot.json"` declaration so Copilot never falls back to
  Antigravity's root `hooks.json` or `.claude-plugin/plugin.json`. Replace the
  empty `hooks/copilot.json` with Peer's three-event Copilot successor hook
  definition (`sessionStart`, `userPromptSubmitted` and `agentStop`, or the
  verified equivalent under [Compaction and reminders](#compaction-and-reminders)),
  running the installed `tools/successor.mjs hook --engine copilot` through
  the plugin-root variable Copilot supplies (`COPILOT_PLUGIN_ROOT`, confirmed
  live). Update [payload generation](../../../tools/lib/plugin-payload.mjs)
  and [package validation](../../../tools/lib/plugin-package.mjs) to require
  that exact active Copilot hook contract while keeping Claude Code, Codex and
  Antigravity manifests, hooks, catalogs and release checks unchanged.
  [Binding identity](../../../tools/lib/bind.mjs) already covers
  `hooks/copilot.json`.
- **Linked installation.** Enable `hasSupportHooks: true` and `hookScope` on
  the `copilot` descriptor in
  [installer descriptors](../../../tools/lib/install-engines.mjs) and remove
  its unsupported-hook note. Because Copilot reads one JSON file per owner
  from `$COPILOT_HOME/hooks/` (`~/.copilot/hooks/` when `COPILOT_HOME` is
  unset), manage one dedicated installer-owned file there (for example
  `peer-successor.json`) through
  [installer support](../../../tools/lib/install-support.mjs). Keep its
  ownership receipt, `.peer-skills-and-workflows-successor-hooks.json`, in
  `$COPILOT_HOME/` outside `hooks/`, because Copilot loads hook definitions
  from the JSON files in that directory. Add `copilot`
  to `hook-config` in [tools/successor.mjs](../../../tools/successor.mjs) for
  manual setup when neither installation mode supplies hooks.

### Install and removal safety

- Own only the dedicated Peer hook file in `$COPILOT_HOME/hooks/`. Never edit
  or remove unrelated user hook files or Orca's hook file. Use atomic writes
  with before-state checks and locking. Reuse a pre-existing exact match
  without adopting ownership, even when this checkout's receipt or a missing
  former checkout's records an older definition; that receipt is replaced and
  claims nothing. Refuse and preserve a foreign, modified,
  duplicate or malformed Peer hook file or receipt for operator review: Copilot
  reads require valid UTF-8, no repeated JSON members, canonical numeric
  spelling (while accepting whitespace and key reordering), strictly the five
  version-1 receipt members (`version`, `engine`, `sourceRoot`, `executable`,
  `ownedHooks`), and raw-byte comparison on before-state rechecks and rollback.
- Remove a newly created hook file whose receipt was not published, only while
  its device, inode and bytes still match, and never change a conflicting
  receipt. When only temporary-file cleanup fails, keep the hook file and its
  receipt and report the failure. Report every failure in the operation,
  the receipt's first, and a failure to publish a file before a failure to
  remove its temporary file. A lock that cannot be removed is reported last.
- Recovery advice from `check` and `link` starts with ownership. When another
  checkout owns the hooks and exists, or its absence is uncertain, direct the
  user to unlink there. Otherwise direct an unedited out-of-date or missing file
  to `link`, and a foreign, edited or malformed file to restoring the installed
  definition or removing the file first. When Copilot's receipt is damaged or
  edited, `check`, `link` and `unlink` preserve the receipt (and
  `peer-successor.json` when present) and direct the user to restore a valid
  receipt if available; otherwise, when `peer-successor.json` is absent, remove
  the damaged receipt and run `link` or rerun the same `unlink` command, and
  when it is present (or its presence is uncertain), check checkout ownership in
  `peer-successor.json`, remove the damaged receipt, remove
  `peer-successor.json` only if it is Peer's unedited file and not user-placed,
  and run `link` or rerun the same `unlink` command.
- When Copilot `unlink` finds no ownership receipt, report the hook file absent
  only when `lstat` confirms absence (`ENOENT` or `ENOTDIR`); keep the
  `hooks kept` message when the file is present or its absence is uncertain, and
  leave other engines' wording unchanged.
- When opening the installer lock fails with `EEXIST` for any of the four
  engines, report the lock path and `EEXIST` (preserving the original error as
  `cause` and exit status `1`), explain that another installer may be running,
  and advise removing the lock only after confirming none is running and
  rerunning the same command. Leave all settings, hook, receipt and lock files
  untouched, preserve non-`EEXIST` errors unchanged, and never wait on or remove
  another installer's lock.
- `link workflow` installs or repairs the owned hook file and receipt only
  when this checkout's `successor` link is in place; `writing`-only operations
  touch no hooks or receipts. `unlink workflow` removes only the
  installer-owned Copilot hook file and receipt while leaving writing links
  and unrelated hook files intact.
- Preserve Increment 2's home resolution and guards: refuse an empty,
  space-padded, relative or unqualified Windows `COPILOT_HOME` before
  mutation; keep the shared-directory unlink refusal across detected engines
  sharing `~/.agents/skills`; keep the absolute-`COPILOT_HOME` provider
  warning rules (no shared-link warning for a separate absolute home, with
  explicit `~/.copilot` still noted as untested natively); and add an existing
  Copilot hook ownership receipt as an auto-detection signal matching the
  other hook-bearing engines.
- Document plugin-plus-linked hook overlap in
  [docs/installation.md](../../installation.md) and how to verify which source
  delivered a reminder without modifying either installation automatically.

### Orca handoff

- Reuse the existing [transfer protocol](../../../skills/successor/SKILL.md#transfer-ownership)
  and [coordinator transfer rules](../../../skills/successor/references/coordinator.md)
  without adding new transfer phases.
- Launch one fresh Copilot successor through Orca (`--agent copilot`) with a
  Copilot catalog model ID and catalog-valid `(model, effort)` under
  [launch settings](../../../workflow/ORCA.md#launch-settings), omitting
  `--effort` when `effort` is `null`.
- Verify fresh session identity, fresh counts, the frozen instruction-source
  digest in `confirmation.md`, yield before acceptance, committed retirement
  before task work, and visible `STARTING`, `RETIRED` and `CURRENT` titles on
  the actual Orca surface. For an owned coordinator Run, keep the same Run,
  bind with `run-use` after yield and recover pending deliveries under the
  consuming-check contract.

### Failure and recovery

- Preserve post-freeze transfer amendments (`amend-transfer` and `reconfirm`)
  and stalled-handoff recovery (`cancel-transfer`, `resume-cancelled` and
  `finish-transfer`) under [recovery](../../../skills/successor/references/recovery.md),
  including exact nonce, participant and operator-decision gates.
- Fail closed on corrupt state or counts, missing or contradictory session
  identity, unreadable or malformed logs, and abandoned `.lock` files without
  resetting counts or recreating state. A failed observation, hook call or
  installer step leaves the last committed state, capture and unrelated
  settings untouched.

### Retention and disclosure

- Keep chain state, counts, handoffs and immutable instruction captures at the
  existing chain root (owned Run `control/successor/`, ignored
  `.peer-skills-and-workflows/successions/<chain-id>/`, or
  `<machine base>/successions/<chain-id>/`), never in disposable scratch.
  Session pointers under `<machine base>/successions/sessions/` carry no
  continuation or instruction text.
- Retain only captured root `user.message` `data.content` and provenance;
  never copy whole `events.jsonl` files, `transformedContent`, system prompts,
  reasoning, tool output, credentials or unrelated transcripts into handoffs
  or records.
- Disclose in [successor mechanics](../../../skills/successor/references/mechanics.md)
  and [docs/installation.md](../../installation.md) that observation reads
  Copilot-owned logs read-only, that `transformedContent` additions are
  excluded, and the exact verified CLI version, routes and unverified
  surfaces.

## Acceptance and verification intent

Run the [repository verification suite](../../development.md#verify)
(`node tools/verify.mjs`) on the staged candidate. Representative acceptance
scenarios span deterministic offline tests and disposable macOS native
Copilot sessions; exact test names and proof receipts are finalized during
implementation.

| Boundary | Deterministic offline intent | Disposable macOS native intent |
| --- | --- | --- |
| Root identity and counting | Locate `$COPILOT_HOME/session-state/<id>/events.jsonl` via env, `--session` and marker; refuse invalid `COPILOT_HOME`, missing/contradictory identity, unknown schema version and non-root logs; count one turn per root `user.message` across multi-step `assistant.turn_start` loops and replay; count completed compactions once; degrade turns to unverified on unrecognized `delivery` while preserving established counts and compactions. | Multi-prompt root session with a tool loop, mid-turn steering (if supported), a subagent/custom agent, compaction and resume; confirm root-only counts, deduplication on replay and fresh counts for a successor. |
| Original instructions and changing logs | Capture `user.message` `data.content` in order excluding `transformedContent`, system, instruction, skill, tool and hook records; refuse partial final fragments, malformed JSON and changed/truncated prefixes without losing the last committed capture; surface non-text, truncated (once a marker is established) or root rewind (`session.info` `infoType: "rewind"`) records at or after `fromLine` as indexed limitations requiring reconciliation while leaving intact `fork` markers unflagged. | Capture a prompt, a later correction and a compaction boundary in a real session; verify exact original text, excluded `transformedContent` additions and frozen digest continuity across transfer. |
| Hook decoding and reminders | Decode Copilot hook inputs (`sessionStart`, `userPromptSubmitted`, `agentStop`); stay quiet for unregistered, disabled, completed and subagent sessions; emit observe-recheck guidance when not due; request at most one due stop continuation guarded by `stop_hook_active`; verify `hook-config --engine copilot`. | Separate plugin (`hooks/copilot.json`) and linked (`$COPILOT_HOME/hooks/`) setups with auto-update disabled: quiet unregistered session, attributed model-visible reminder on registered prompt/resume, one due stop continuation and overlap check when both sources are active. |
| Plugin, installer and other engines | Validate active `hooks/copilot.json` in `plugin-payload.mjs` and `plugin-package.mjs` with drift mutations; verify linked installer ownership, receipt creation, pre-existing reuse, foreign/modified refusal, unrelated and Orca hook-file preservation, `unlink workflow` cleanup, `COPILOT_HOME` refusals and shared `~/.agents/skills` unlink guard; confirm Claude, Codex and Antigravity manifests, hooks and release checks stay unchanged. | Verify loaded Copilot hooks in native plugin and linked modes alongside an unrelated user/Orca hook file; verify `bind.mjs inspect` identity reflects the updated payload. |
| Orca handoff and recovery | Exercise yield, fresh identity, frozen digest confirmation, `amend-transfer`/`reconfirm`, unaccepted-transfer hold and stalled-transfer recovery controls for `copilot`. | Disposable ordinary Orca handoff launched with `--agent copilot` and catalog-valid `(model, effort)` (including `effort: null` when required): verify fresh session, original-text continuity, committed owner and visible `STARTING`, `RETIRED` and `CURRENT` titles. If coordinator transfer paths change, also verify same-Run continuity. |

**Proof boundaries and [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4).**
The [Increment 1 behavioral harness](../../../tests/skills/README.md) isolates
personal installs and disables hooks (`disableAllHooks: true`), so it cannot
establish native hook loading, reminder delivery or Orca handoff. Those
claims require disposable native Copilot sessions with auto-update disabled,
disposable `COPILOT_HOME` (and disposable `HOME` whenever marketplace clones
are touched), synthetic instructions and recorded CLI, Orca and Node versions
plus candidate tree identity. The controlled
[successor scenarios](../../../tests/skills/scenarios/successor.md) exercise
Claude and Codex; keep shared edits to `skills/successor/` behavior-preserving
for Claude, Codex and Antigravity, or collect `AW-SK-EV4` proof on every
engine whose effective skill behavior changes.

### Acceptance criteria

Each criterion names the deterministic tests in `tools/test/` that establish it
and any remaining native proof obligation. Every named deterministic test must
pass in `node tools/verify.mjs`.

| Criterion | Deterministic tests | Open native obligation |
| --- | --- | --- |
| The observer locates the root log through `COPILOT_AGENT_SESSION_ID`, `--session` or a marker by inspecting immediate `session-state/<id>/events.jsonl` children only, refuses an invalid `COPILOT_HOME`, and enforces canonical effective-home `session-state/<id>/events.jsonl` containment (resolving symlinks) in discovery (`locate`, by identity or marker), at `currentSession` (supplied or discovered) and in direct CLI `observe` without changing counts; discovery admits only regular files that resolve inside that home, once per resolved log, before it stats or reads a link's target, and reports the refused entries; the resolved path is used for reading, identity and provenance, the session keeps the spelling its log records whatever case the caller gave, and containment refusals advise `COPILOT_HOME` for another genuine home rather than a copied log, while preserving linked homes and recorded-log rereads; locating or observing a log in another home requires setting `COPILOT_HOME` for that command. | `copilot-succession`: locateLog, immediate-child lookup beside nested/unreadable directories, copied-log refusal, canonical effective-home containment and recovery guidance (copies, escaping links with and without `--log`, missing root, invalid `COPILOT_HOME`, linked home), direct `observe` canonical path across file/directory aliases, recorded-log reread from another home, admission before target stat or read, single resolution, alias deduplication, absent logs, reported linked session directories and nonregular logs, recorded session spelling through hooks and `observe`; `successor`: recorded session spelling and missing-identity order for other engines, commands given the session ID in another case (with ambiguous, opaque, other-engine and malformed-pointer controls), and exact and opaque IDs found without listing other sessions | None |
| A log without `session.start`, with non-lossless UTF-8 across any Copilot read, with an unknown schema version or producer, with contradictory identities, or with malformed records (non-object JSON lines, repeated JSON members at any depth, missing/non-object `user.message.data`, or a counted `idle` prompt without a usable `messageId` or `id`) is refused with counts unchanged (unrelated corrupt logs are skipped in marker scans, while an unreadable record or invalid UTF-8 in a log that contains the marker stops discovery and advises locating again or printing a new marker); usable IDs are trimmed (`messageId` falling back to `id`) and the producer version is reported. | `copilot-succession`: refusal, lossless UTF-8 across all four reads, malformed-record boundaries, repeated members, marker hits in malformed and invalid UTF-8 logs, equal and rounded spellings of schema version 1, producer-version tests, unfamiliar values shown on one line, with short scalars quoted and longer or structured values only described; repeated-member paths, escaped separators and many unfamiliar starts kept to one bounded line in prompt and stop output; `copilot-filtering`: repeated members in capture; `copilot-instructions`: schema version spellings in capture | None |
| One turn per root `idle` prompt, deduplicated across model steps and replay; queued messages naming an earlier root prompt and the exact empty root `data.source` `memory` record add no turn and leave turn verification unchanged; any deviation from that memory record follows the ordinary rules for its delivery and identity, and an unrecognized `delivery` value leaves new turns unverified (and non-due start/prompt reminders state that new turns are not being counted, so the turn limit will not trigger for the rest of the session, and that the user can request a handoff); inline subagent messages add no turn; losing any previously counted Copilot turn or compaction identity, or losing a previously stored `turnsUnverified` or `compactionsUnobservable` reason, keeps all known identities and marks counts as a lasting lower bound (`(known lower bound)` in reminders) while keeping warning clearing, recovery and due rules intact and leaving complete logs and other engines unchanged. | `copilot-succession`: turn counting, exact memory record, near-miss boundaries, recognized `idle`/`queued` memory deliveries, lasting lower bound on lost turn, compaction, or unfamiliar delivery/compaction reason; `copilot-filtering`: root-only counting; `copilot-reminder`: unverified start/prompt wording, lower-bound reminders through turn limit | Mid-turn input (item 2), rewind capture on installed bytes and unobserved rewind/fork shapes (item 3), inline subagent and custom-agent activity (item 4), active memories (item 11) |
| Each completed applied root `manual` or `threshold` compaction counts once, by `compactionAttemptId` (falling back to the record `id`), and can make succession due; starts, explicitly failed attempts (`data.success` `false`), subagent records and replays add none and neither raise nor clear a warning; a root completion with any other result or trigger keeps the established count and is reported as not established in counts and reminders, and non-due start/prompt reminders state that some compactions are not being counted, so the compaction limit may not trigger, and that the user can request a handoff (offered once when turns are also unverified); a completion without a `data` object or a countable completion without a usable identity is refused with counts unchanged. | `copilot-succession`: completed manual and threshold compactions, mixed triggers, replay, fallback, exclusions and unobserved outcomes/triggers; `copilot-reminder`: single and combined warnings, mixed manual and threshold completions reaching the limit, due reminders without warnings | Post-compaction counting and reminders after automatic compaction (item 1), inline subagent and custom-agent activity (item 4) |
| Capture shares the Copilot `user.message` classifier and null-safe `isCopilotSubagent` predicate in `tools/lib/succession.mjs`, retains root `data.content` with record, parent, message and interaction identities, excludes `transformedContent`, system, instruction, skill and hook records, the exact empty root memory record and all subagent messages (subagent messages are never captured), excludes a queued continuation only when its bytes exactly match `output.reason` of an unconflicted, identifiable, successful root blocking `agentStop` hook invocation after the first occurrence of the originating root prompt (one distinct message identity bound to its originating prompt per blocking hook invocation; conflicting or unidentified root stop records excuse nothing, and retaining verbatim capture, `originatingMessageId` and an indexed reconciliation limitation for all unmatched, altered, out-of-window, attachment-bearing (any `attachments` value except an absent field or an empty array), missing-ID, changed-origin and unresolved-origin root queued messages, for any root queued message that reuses an excused identity without naming a prompt, and for any root queued message matched only by a subagent blocking `agentStop` `hook.end` record), reports each root `session.info` with `data.infoType` `"rewind"` at or after `fromLine` (excluding subagent records and tolerating absent or non-object `data`) as an indexed reconciliation limitation with ordered `line`, `reason` and original non-blank `id` or `null` (omitting `infoType`, preserving surviving text verbatim, keeping strict changed-prefix refusal, and leaving intact `fork`, other `session.info`, before-boundary rewind and subagent rewind unflagged), and records non-string content and attachments as limitations (no marker for shortened or replaced text is established or reported yet). | `copilot-instructions`: capture, schema version spellings, malformed blank/whitespace lines, root rewind markers (exact ordered limitation fields, ID variants, multiple markers, boundary and widening) and negative controls (intact fork, before-boundary rewind, other `session.info`, malformed/absent `data`, subagent rewind); `copilot-filtering`: capture, exact memory-record exclusion, blocking hook invocation exclusion, replay, conflict, origin-binding, unresolved origins, reused reminder identities, queued messages without an origin, negative cases, attachment values with stop allowance preserved, shared null-safe `isCopilotSubagent` and absent/null `hook.end` `data`; `copilot-transfer`: due-stop capture and prepare without reconciliation, first-capture and intact-prefix refresh rewind refusal until `reconcile-source`, changed-prefix refusal preserving state and evidence, post-freeze rewind refusal on `yield`/`retire` until `amend-transfer` and `reconfirm`, and intact-fork first capture, refresh and `yield` controls | Mid-turn input (item 2), rewind capture on installed bytes and unobserved rewind/fork shapes (item 3), inline subagent and custom-agent activity (item 4), long prompt compared with its captured text (item 9), active memories (item 11) |
| Hooks decode the declared `--event`, refuse mismatched input, ignore subagent events, stay quiet for unregistered sessions, wait on transient `.lock` `EEXIST` through parent-directory watch events with immediate setup recheck, a 10-second reserve inside the 30-second whole-command limit and one final exclusive attempt on watch failure or wait exhaustion (Copilot hooks only, closing watchers on every exit, preserving stale-lock refusal and `EEXIST` cause, and keeping unrelated errors, explicit commands and other engines fail-fast), answer after a wait from the chain state read under the lock, with one further unlocked read when the lock cannot be created or that state cannot be read (reporting the first error unless the chain was disabled, completed, transferred or retired meanwhile), report any chain-lock creation error other than `EEXIST` on all four engines with the lock path, actual error, retry advice and original `cause`, and continue at most once while `stop_hook_active` is false, only when due from established counts or after a failed observation. | `copilot-hooks`: decoding, delivery, due/unverified/failed-observation stops, due stop after empty memory record, event-driven lock wait, real-process contention, 24 post-wait lifecycle transitions, first-error survival and unlocked-reread recovery, Copilot and Claude command and hook processes reporting `EACCES` and `ENOENT`, ambiguous input refused by the command (repeated members at any depth, invalid UTF-8), exact session ID matching (another case of a registered ID gets no reminder); `successor-lock`: setup race, directory events, competing waiters, missed/repeated notifications, late resume, unavailable watches, wait recalculated after watch setup, cleanup, held-lock preservation, an error other than `EEXIST` ending an active wait, and the five forms of non-`EEXIST` detail with preserved `cause`; `copilot-filtering`: subagent hooks | Inline subagent and custom-agent activity (item 4), trust boundaries (item 5), marketplace hooks and due stop (item 6), unregistered marketplace session (item 7), active memories (item 11) |
| `hook-config --engine copilot` prints the flat version 1 file with `--event` commands using the shared `COPILOT_HOOK_TIMEOUT_SEC` constant and refuses Windows. | `copilot-hooks`: hookConfig; `copilot-plugin-hooks`: shared timeout | None |
| `hooks/copilot.json` registers the three events through `COPILOT_PLUGIN_ROOT` with the shared `COPILOT_HOOK_TIMEOUT_SEC` constant, package validation refuses drift against that exact contract, including any noncanonical number spelling in the package JSON files it reads, and `node tools/generate-plugin.mjs --check` enforces payload parity. Claude Code, Codex and Antigravity manifests and hooks are unchanged. | `copilot-plugin-hooks`; `plugin-package`; `node tools/generate-plugin.mjs --check` | Marketplace active hooks (item 6), `bind.mjs inspect` on updated payload (item 8) |
| The linked installer owns only `peer-successor.json` with its receipt outside `hooks/`, tracks file presence separately from `{}` content (refusing foreign/empty files on link or repair, deleting only an exact owned file on unlink), reuses an exact pre-existing file without adopting ownership (including replacing an outdated receipt for this checkout or a missing former checkout without claiming the file), enforces strict UTF-8, a closed five-member version-1 receipt, canonical numeric spelling (while allowing whitespace and key reordering), and raw-byte before-state and rollback comparisons for Copilot's two files, rolls back a newly created unchanged hook file when its receipt is not published, keeps the owned pair when only temporary-file cleanup fails and reports every failure in order (publication before temporary-file cleanup with leftover `.tmp` paths, receipt before hook cleanup, rollback, then lock removal), names another owning checkout before any advice about the file, gives safe command-specific recovery for the command that was run (reporting differing owned files and malformed unowned files accurately on unlink, and guiding damaged-receipt recovery while protecting edited, reused, and other-checkout files), reports distinct link/unlink outcomes (including reporting Copilot hooks absent without a receipt only on confirmed `ENOENT`/`ENOTDIR` absence) and refusal recovery with receipt state, advises safe lock recovery on held-lock `EEXIST` across all four engines without removing or waiting on another installer's lock, preserves unrelated and Orca hook files, emits Copilot-specific diagnostics without internal keys, detects the receipt, and prints an unsupported hook note on Windows `link` and `check` (reminders unavailable). | `copilot-install-hooks`: lifecycle, distinct outcome messages (including `hooks absent` on `ENOENT`/`ENOTDIR` vs `hooks kept` when present or uncertain), held-lock `link`/`unlink` recovery advice, refusal recovery/receipt state, stale-receipt reuse and accurate unlink diagnostics, receipt-failure rollback, publication-and-cleanup and lock failures, ownership-first and out-of-date advice, repeated members, extra receipt members, invalid UTF-8, noncanonical numbers with whitespace/key-order controls, concurrent edits (hidden-byte, ownership, number and whitespace) that preserve both files, damaged-receipt recovery with the hook file present, absent or uncertain and with a shared skill directory, and follow-through `link`/`unlink` recovery; `install-engines`; `install-support`: shared-engine held-lock `link`/`unlink` recovery advice, `cause` and non-`EEXIST` pass-through | None |
| Transfer and recovery run for `copilot` owners and successors with fresh counts: prepare (including after a due stop without manual reconciliation), yield, a held unaccepted transfer, accept, `amend-transfer`, `reconfirm`, retire, `cancel-transfer` and `resume-cancelled`. `finish-transfer` is covered by the shared recovery tests on other engines. | `copilot-transfer`; `successor-recovery` | Installed-skill execution (item 9), disposable Orca handoff (item 10) |

Remaining proof before landing, on the final candidate code and installed
skills:

1. **Compaction:** verify applied `threshold` compaction counting, reminders
   and due stop. Only observed applied `manual` and `threshold` completions
   count toward the compaction threshold; other automatic triggers remain
   unobservable until observed.
2. **Operator input during a running turn:** verify its `delivery` value or
   record. The observed `queued` originating-message shape is captured with a
   reconciliation limitation and adds no turn; any other shape is reported as
   unverified turns.
3. **Rewind, fork or branch records:** confirm rewind capture and the
   rewind/fork shapes (file-restoring rewind, rewind to the first prompt,
   rewind across a manual compaction, and earlier-point fork); rewind across an
   automatic compaction remains unobserved.
4. **Subagent and custom-agent activity:** Verify that inline subagent and
   custom-agent activity is correctly distinguished from root-session activity.
5. **Hook trust or approval:** establish interactive, linked and marketplace
   trust requirements beyond headless `--trust-folder`.
6. **Marketplace-installed active hooks:** verify active Git marketplace hook
   delivery and due `agentStop` continuation.
7. **Unregistered marketplace session:** confirm quiet live hooks
   (`sessionStart`, `userPromptSubmitted`, `agentStop`) in an unregistered
   marketplace session.
8. **`bind.mjs inspect` identity:** confirm the installed payload identity
   reflects the updated package.
9. **Installed-skill execution:** exercise the installed `successor` skill
   through enable, capture and transfer, including a boundary case and a long
   multi-line prompt pasted into an interactive session. Compare its captured
   text with the text submitted (recording the tested prompt's length in the
   local receipt, with no fixed size threshold). If they differ, identify what
   the log records about the change; an unmarked difference blocks landing and
   returns to the operator before landing.
10. **Disposable Orca handoff:** complete an Orca handoff with `--agent copilot`,
    catalog-valid launch settings, fresh identity and counts, original-text
    continuity and visible `STARTING`, `RETIRED` and `CURRENT` titles.
11. **Interactive turn counting and active memories:** verify interactive
    prompts, counting, due stop and capture in a session where memories apply.

## Compatibility

- **Target:** GitHub Copilot CLI on macOS in both native Git-backed plugin and
  linked `$COPILOT_HOME/hooks/` modes. Support depends on the record and hook
  shapes described above and safe handling of unknown inputs, never on CLI
  version gates or allowlists; if compatibility degrades on a new release,
  support is revised rather than gated by version. The established routes, the
  earlier-build behaviors and the unverified routes are listed under
  [Copilot runtime behavior](#copilot-runtime-behavior). The eleven items above
  are required before landing.
- **Intel Mac limitation:** On Intel macOS (`x86_64`), native Copilot CLI
  builds `1.0.128` and `1.0.129` abort in `dyld` thread-local setup before
  Copilot runs, whereas `1.0.117` starts. Users are not required to
  downgrade and no minimum CLI version is imposed.
- **Preserved baselines:** Claude Code, Codex and Antigravity succession,
  manifests, catalogs, hooks and archive release checks remain unchanged,
  except for three changes shared by all four engines: the chain-lock error
  report for errors other than `EEXIST`, the recorded session spelling
  (including for a session UUID given to a command in another case) and the
  linked installer's recovery advice for a held installer lock;
  `standingEngines` in `tests/skills/defaults.json` remains
  `["claude", "codex"]`. Updating `plugins/peer` alters the bytes of the next
  release archive: leave published pins and the versioned release process
  untouched, and expect Codex users to review hook trust again after the
  payload changes.
- **Unverified and excluded:** Native Linux and Windows Copilot succession
  (Copilot reminders are unavailable on Windows), Copilot in VS Code and other
  IDEs, the Copilot coding agent on GitHub.com, the Copilot App and unobserved
  CLI schema versions.

## Uncertainties

### Start-blocking

None. Existing [operator decisions](00-copilot-support.md#operator-decisions)
settle the macOS-only opt-in baseline, Git-backed plugin layout and
`COPILOT_HOME` rules. The linked hook ownership model follows from Copilot's
one-file-per-owner `hooks/` directory and the existing installer contract.
Executing live native Copilot sessions requires a separate operator execution,
session-budget and authentication release.

### Live proof needed before landing

The eleven items under [acceptance criteria](#acceptance-criteria) settle these
open runtime questions before landing (session resume and
`COPILOT_AGENT_SESSION_ID` are established under
[Copilot runtime behavior](#copilot-runtime-behavior)):

1. **Compaction events:** applied `manual` and `threshold` completions are the
   observed shapes. Any other automatic trigger, and how Copilot records a
   failed or cancelled compaction, remain open.
2. **Mid-turn steering and queued input:** input sent during a running turn was
   observed as `queued` with a top-level `__copilotOriginatingMessageId`. Other
   `delivery` values or record types for steering remain open.
3. **Inline subagent and custom-agent activity:** both were observed as inline
   log records with a top-level `agentId`. The identifiers their raw hook inputs
   carry on CLI `1.0.117`, and any other way Copilot writes their activity,
   remain open.
4. **Hook trust and marketplace delivery:** interactive and saved hook trust
   requirements, linked-hook trust boundaries, and active and unregistered
   Git-marketplace plugin hooks.
5. **Rewind, fork or branch markers:** conversation-only and file-restoring
   `/rewind` (including to the first prompt and across a manual compaction),
   end-of-session `/fork` and earlier-point forks were observed on CLI
   `1.0.117`; rewind across an automatic compaction remains unobserved.
6. **Active memories:** observed active repository memory uses the same
   empty-`content` root `memory` record (placing cited facts only in
   `transformedContent`); other memory routes remain unobserved.
7. **Shortened or replaced prompts:** whether Copilot records a long prompt in
   full and, if not, what marks the change.

## Exit criteria

1. The `copilot` observer, instruction capture, hook handler, plugin
   `hooks/copilot.json`, linked installer support and regenerated
   `plugins/peer` payload work as one increment and pass
   `node tools/generate-plugin.mjs --check` and `node tools/verify.mjs`.
2. [Successor mechanics](../../../skills/successor/references/mechanics.md),
   [skills/successor/SKILL.md](../../../skills/successor/SKILL.md) and
   [docs/installation.md](../../installation.md) document the delivered
   Copilot setup, hook overlap checks, failure behavior, read-only log
   disclosure and verified limits.
3. Finalize **Acceptance and verification intent** into criteria mapped to
   named deterministic tests and retained macOS native proof receipts,
   completing every required proof before landing.
4. Assess the accumulated
   [whole-plan acceptance outcomes](00-copilot-support.md#whole-plan-acceptance)
   and cross-increment interactions, and update
   [00-copilot-support.md](00-copilot-support.md) and this document together
   in the landing commit before marking Plan 007 complete. No version bump or
   release publication belongs to this increment.

Proposed landing subject — `feat(copilot): support context succession`
