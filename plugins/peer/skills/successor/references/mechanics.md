# Succession mechanics

From this skill's real directory, the package helper is
`../../tools/successor.mjs`. Run it with Node.js 22 or later. Read its
`--help` before commands. Commands print JSON except `read-sources`, which
renders the retained message bodies as text. Except for hook delivery,
exit 0 means success/not due, 3 means an active chain is due, 1 means failure
and 2 means invalid CLI syntax. Any other result is a blocker to report.

The examples use `<helper>` for that absolute path. Substitute observed values;
do not treat angle-bracket fields as literal arguments. `--session` may be
omitted when the engine exposes its current identity in the environment.

## Discovery and storage

```text
node <helper> find --engine <claude|codex|antigravity|copilot> [--session <observed id>]
node <helper> init --engine <engine> --workspace <canonical checkout or folder> --task <short task title>
node <helper> status --root <chain root>
```

`find` returns the existing chain or `null`. Initialization locates the current
root session log through the shared `tools/succession.mjs` observer. If the
engine supplies no identity, use that tool's `marker`, then in a later call
`locate --engine <engine> --marker <printed marker>`. Supply the resulting
`--session` and `--log` to initialization. Never choose a log by recency alone.

For Antigravity CLI, use engine `antigravity` and supply the established
conversation ID on subsequent commands. The observer reads the primary
`transcript.jsonl` below the conversation's `brain` directory and corroborates
the ID, parent and nesting depth with the CLI's `conversation_summaries.db`.
Use the root conversation ID. The same CLI directory can hold separate native
subagent transcripts. An unreadable registry or ambiguous path needs
reconciliation before starting a chain.

Antigravity registration and observation require working `node:sqlite`,
readable corroborating root registry data in `conversation_summaries.db`, and a
valid root JSONL transcript; if any of those checks fail, the helper refuses to
register or observe. After root identity and source checks succeed,
steering-metadata, step-match, or producer-version problems degrade turn
classification only, leaving registration, reminder delivery, compaction
counting, and JSONL capture active. Turn classification is verified for macOS
`agy 1.5.25` and `1.5.26`. The observer matches the JSONL input's conversation,
step index and timestamp to the read-only `conversations/<conversation-id>.db`
step. A unique sending record in `log/cli-*.log` establishes the producing
version for that same conversation and input second. Those producer-log
timestamps carry no timezone offset and are read in the observer's current local
zone, so a zone mismatch with the producer or a DST fall-back ambiguity can
prevent an exact match and leave new turn counts unverified while established
counts are retained. Chain observations maintain
`<chain root>/antigravity-producer-logs.json` under the chain lock as a v1 JSON
cache of eligible `log/cli-*.log` scans (storing producer versions per file and
raw wall-time send tuples only for conversations the chain has observed,
rescanning once when a new conversation is observed), never evidence of its own: unchanged files are
reused without opening them, appended files scan incrementally after verifying
head and tail boundary digests, replaced or removed files are rescanned or
pruned before matching, a corrupt, unknown-version or mismatched-directory cache
is discarded and rebuilt by a full scan, and a symlinked or non-regular index
path or uncertain live-log coverage reports turns unverified without overwriting
the index. Deleting the cache is safe; the direct `tools/succession.mjs observe`
command stays stateless without an index. SQLite metadata field 33
equal to `1` marks mid-turn steering. That input contributes its original text
from JSONL without adding a turn. Because the cache stores raw log scans rather
than per-input proof, each observation checks all non-compact explicit inputs in
the observed root history together: a single unmatched earlier input leaves new
turn observations unverified until that history can be corroborated. When the producing version, matching step, or
SQLite steering metadata cannot be verified, the chain still registers and
observes. The counts report then carries `turns.verified: false` and the reason
in `turns.unverified`; an observation outage adds no turns, keeping the turn
count at the last established verified value (or zero when none is established).
Compactions and JSONL text are still recorded. Report the unverified turn
count: an established verified turn count can still meet the turn threshold and
make succession due, while an unverified `Stop` continuation supplies no new
due evidence or transfer authority, and the compaction threshold and a
requested handoff still apply. Any other producer version, including a later
CLI update, remains unverified until its histories are checked against this
contract. Use Node.js 22.13 or later with the built-in `node:sqlite` module
available. Older Node 22 builds may require `--experimental-sqlite` or lack the
module.

For GitHub Copilot CLI, use engine `copilot`. The observer reads
`session-state/<session id>/events.jsonl` under `COPILOT_HOME` when it is an
absolute path, otherwise under `~/.copilot`; an empty, padded or relative
`COPILOT_HOME` is refused rather than redirected. Discovery (`locate`), session
selection (`init` and `accept`, supplied or discovered) and direct CLI `observe`
resolve both the effective `session-state` directory and the log path and
require the resolved file to be `<session id>/events.jsonl` directly under that
resolved `session-state` directory; copies, escaping links, missing
`session-state` directories and invalid `COPILOT_HOME` values are refused
without changing counts, while linked homes and recorded-log rereads stay
supported. `locate` applies this before it stats or reads a link's target, lists
each resolved log once and reports refused entries as exclusions. Locating or
observing a log in another home requires setting `COPILOT_HOME` for that
command. Shell commands in the session
receive `COPILOT_AGENT_SESSION_ID`, so `--session` may be omitted there. A log
is the root's own only when its directory name and every `session.start`
`sessionId` agree, and that record declares schema `version` 1 from
`copilot-agent`; any other version or producer is unrecognized and refused.
Malformed records (non-object JSON lines, repeated JSON members, a
`user.message` without a `data` object, or a counted root `idle` prompt with
neither a usable `messageId` nor a usable record `id`) refuse the
observation and leave counts unchanged.
Observation reports the log's `copilotVersion` as `producerVersion`. One turn
is a root `user.message` with `delivery` `idle`, keyed by its trimmed
`messageId` (falling back to the trimmed record `id`).
Subagent records, written inline with a top-level `agentId` or a `data.source`
starting with `agent-`, never count. A `queued` `user.message` whose top-level
`__copilotOriginatingMessageId` names an earlier root prompt (such as a stop-hook
continuation; operator input may use the same shape) adds no turn and leaves
turn verification unchanged.
The exact empty root `user.message` with `data.source` `memory`, empty
`data.content`, absent `delivery`, `messageId` and
`__copilotOriginatingMessageId`, and absent or empty-array `attachments` also
adds no turn and leaves turn verification unchanged (observed active repository
memory uses this same empty-content shape, placing cited facts only in
`transformedContent`). Any other memory record follows
the ordinary rules for its delivery and identity. An unrecognized `delivery`
value leaves new turns unverified, keeping the established count; while
unverified and not due, start and prompt reminders state that new turns are not
being counted, so the turn limit will not trigger for the rest of the session,
and that the user can request a handoff.

One completed Copilot compaction is a root `session.compaction_complete` record
with `data.success` `true`, `data.outcome` `applied` and `data.trigger`
`manual` (`/compact`) or `threshold` (the observed automatic compaction
trigger), keyed by its trimmed `compactionAttemptId` (falling back to the
trimmed record `id`). Start records, explicitly failed attempts
(`data.success` `false`), subagent records and replays add none and leave
`compactions.observable` unchanged (neither raising nor clearing a warning).
Any other root completion result or trigger does not count: the observation
keeps the established count and reports `compactions.observable: false` with
the reason in `compactions.unobservable`.
While that holds and succession is not due, start and prompt reminders state that
some compactions are not being counted, so the compaction limit may not trigger,
and that the user can request a handoff; later `manual` and `threshold`
completions still count.
When turns are also unverified, one reminder gives both warnings and offers the
handoff once. A completion without a `data` object, or a countable one without a
usable identity, refuses the observation and leaves counts unchanged. Other
automatic compaction triggers may exist, so `compactions.observable: true` does
not prove that no compaction of an unobserved kind occurred. Observation reads
Copilot's log read-only.

Storage selection is deterministic:

- An owned Run: pass `--run-root <absolute existing run records>`. State lives
  under `control/successor/`; counts reuse `control/coordinator-counts.json`.
  Preserve the Run's existing policy by supplying its resolved thresholds.
- An ordinary task: default `--storage auto` uses
  `.peer-skills-and-workflows/successions/<chain-id>/` when `.peer-skills-and-workflows/` already
  exists, is a plain directory and is wholly untracked and ignored. A conflict
  is reported; nothing is untracked or silently redirected.
- When local storage is absent, or with `--storage external`, records live at
  `<machine base>/successions/<chain-id>/`. `machineBase` in
  `tools/lib/paths.mjs` owns the platform mapping. On macOS this is under
  `~/Library/Application Support/PeerSkillsAndWorkflows`. It is retained state beside
  `scratch/`, never inside scratch.

The helper also writes a small session-to-root pointer under
`<machine base>/successions/sessions/`. Hooks use it to find the one chain for
their exact engine/session, without reading unrelated workspaces. This index
contains no continuation content. An inaccessible application-storage location
is a setup failure to report, not a reason to put durable state in a temp dir.
`register` repairs a missing pointer for the recorded owner or confirmed
successor. It does not reset counts or claim another owner's chain.

`state.json` and the session pointers are version 1 formats owned and validated
by `tools/lib/successor.mjs`; counts keep the existing observer's v1 format.
Do not edit these JSON records by hand. Unknown versions and corrupt state
require restoration/reconciliation; the helper refuses to replace them with
empty state. A `.lock` means another mutation may be running. It records only
a PID; establish the creating host and process separately before recovering
an abandoned lock. If those facts are unknown, report the blocker; never delete
the lock just because a command timed out. These locks serialize file updates; they
do not fence an agent from editing task files.

## Check, change and finish

```text
node <helper> observe --root <root> --engine <engine>
node <helper> policy --root <root> --engine <engine> --turns 25
node <helper> disable --root <root> --engine <engine>
node <helper> complete --root <root> --engine <engine>
```

Both thresholds accept positive safe integers; use `--compactions` for the
other limit. Repeated initialization preserves policy. Counts come from root
session logs, deduplicate events and retain historical sessions. A truncated
already-established log remains a lower bound, and an unrecognizable log is an
error. A partial concurrent log write is refused: re-observe after it settles,
and report persistent failure. Disabled/completed chains keep their records.

For Copilot, counts stay marked as a lower bound for the rest of the session once
a later observation no longer shows a turn or compaction already counted, or no
longer reports a stored `turnsUnverified` or `compactionsUnobservable` reason.
Counts keep every known identity. When a reason clears, its warning clears too,
readable prompts and observed `manual` or `threshold` compactions count again,
and the limits apply as usual. A Peer update that recognizes a formerly
unfamiliar record clears its reason as well, so an intact log can also be
marked as a lower bound.

## Original instruction evidence

After initialization, inspect the recorded owner's root log to establish where
this task begins. Use line 1 only when the entire session belongs to this task.
The scope rationale records that judgment; the helper does not infer task scope.

```text
node <helper> capture --root <root> --engine <engine> --from-line <first task line> --scope <why this range belongs to the task>
node <helper> capture --root <root> --engine <engine>
node <helper> source-index --root <root>
node <helper> read-sources --root <root>
node <helper> read-sources --root <root> --generation <n> --entry-id <indexed id>
node <helper> read-sources --root <root> --generation <n> --limitation-id <indexed id>
node <helper> reconcile-source --root <root> --engine <engine> --generation <n> --limitation-id <indexed id> --resolution-file <record>
```

The first capture in each generation requires its boundary and rationale.
Later captures extend that range without replacing earlier messages. A boundary
set too late can be moved earlier with `--from-line` and a new `--scope` rationale;
it cannot move later and discard evidence. Each widening retains the former
boundary, rationale and source digest. Inspect the excluded-entry count before
accepting the boundary; it is a cue to check scope, not proof of an omission.
Original text is retained separately from interpretation in
immutable `instructions/<sha256>.json` records. `state.json` names the current
record; a failed publication cannot replace that pointer with partial evidence.
Source records are v1, owned by `tools/lib/successor-instructions.mjs`.

The adapters retain Codex user `response_item` text, Claude user messages and
queued-command steering, Antigravity's explicit user request body and Copilot
root `user.message` `data.content` with its record, parent, message and
interaction identities. Copilot logs must decode as lossless UTF-8 across every
read (corrupt logs are refused without changing counts; marker scans skip
unrelated corrupt logs). Copilot's `transformedContent` adds text such as the
date and hook reminders, so it is never a source; non-string content becomes a
limitation. No marker for shortened or replaced Copilot text is established, so
capture cannot report one. A Copilot `queued` `user.message` naming an earlier
root prompt adds no turn and is excluded from capture and limitations only when
its `data.content` is byte-identical to `output.reason` of an unconflicted,
identifiable, successful root-level (non-subagent) blocking `agentStop` hook
invocation recorded between the first occurrence of the originating root prompt
(tracked across the whole log, including lines before `fromLine`) and the
queued message. Each blocking hook invocation excuses one distinct message
identity bound to its originating prompt; conflicting or unidentified root stop
records excuse nothing. Hook records are never captured. A root queued message
naming an earlier prompt is captured verbatim with its originating message
identity, and indexed as a limitation needing reconciliation, when it:

- has attachments, meaning any `attachments` value except an absent field or an
  empty array
- has no usable identity, or reuses one that names a different prompt
- matches no qualifying stop reason, for example because its text is altered, the
  stop is outside that window or the stop already excused another message
- matches only a subagent's blocking `agentStop` `hook.end` record

A root queued message is also captured and indexed when it names a prompt the
log does not record earlier, or reuses an excused identity without naming a
prompt. Any other queued message that names no prompt is captured without that
limitation.

The exact empty root `data.source` `memory` record is excluded from capture with
no entry and no limitation (any deviation follows the ordinary capture rules).
Subagent messages are not retained. The adapters exclude structurally identified
tool results, meta messages and compaction summaries. Determine authority and
addressees from the original task context. Channel labels identify where a
message appeared, and hashes verify byte identity.

Antigravity retains original requests and steering in their observed order. When
the primary record marks its content truncated, the helper joins the record to
`transcript_full.jsonl` by native step identity and checks its matching fields.
The capture retains both contributing file prefixes. A changed prefix or an
inconsistent snapshot leaves the last committed capture intact. The helper
retries a partial final record against fresh bytes and reports unresolved text
through source limitations. Reconcile those limitations before
preparing a transfer.

Claude entries retain their parent and captured instruction ancestry. Branches
or unresolved ancestry are limitations, not a reconstructed active conversation.
At a Claude compaction boundary, the adapter follows its recorded logical
parent. For manual compaction it also preserves the original `/compact` prompt
when the summary's prompt identity and the sole user child of that logical
parent agree. Summary prose supplies no instructions. Missing or conflicting
links remain limitations. Refreshing a capture retains earlier limitations and
their reconciliations even when this adapter can now trace the edge.
Codex `thread_rolled_back` markers likewise require reconciliation; their dropped
turns cannot be interpreted as ordinary later amendments. The adapter preserves
ambiguous text as evidence instead of guessing which permission remains active.
In Copilot logs, each root `session.info` with `data.infoType` `"rewind"` at or
after `--from-line` (excluding subagent records) is reported as a reconciliation
limitation with its line, reason and original non-blank record ID (or `null`).
Surviving root prompts stay verbatim, removed prompts are never reconstructed,
and strict changed-prefix refusal still protects already-captured bytes. An
intact separate-session `/fork` (`data.infoType` `"fork"`) copies complete
history and leaves the original intact, so it adds no limitation. Setting
`--from-line` after a rewind marker produces no rewind limitation, and
`excludedTextEntries` counts only surviving prompts before the boundary rather
than deleted ones; when removed prompts may belong to the task, set
`--from-line` at or before the rewind marker. Turn and compaction counting stay
unchanged: a rewind that drops already-counted history still marks counts as a
lower bound, while a rewind before the first observation leaves no lost-history
marker in counts.
An active development capture made before the Claude ancestry fields were added
can be refreshed from its unchanged root log. The new record names the earlier
source digest in `lineageEnrichedFrom`; original text and old blobs are preserved.
Retired generations stay as originally recorded and are not retroactively
certified by this enrichment.

The index names each generation, scope, source line, event identity, byte size
and limitations; it omits message text. `read-sources` returns message bodies
literally alongside their provenance and limitations. Read that output before
summarizing instructions; if a tool truncates it, retrieve the missing entries
through indexed selections. `sources` retains the JSON interface for structured
processing; its message bodies are arrays named `texts`. Reading IDs, sizes or
hashes alone does not inspect retained instructions. Read large records in indexed selections without silently
discarding text; all captured text remains available. Retired generations are
carried unchanged and need no further access to retired logs. Current log
prefix changes, missing root identity, truncation, malformed records and
unsupported input remain explicit errors or limitations. Non-text input is not
archived by this text adapter; a capture containing it cannot establish complete
instruction evidence. Each indexed limitation needs a separate reconciliation
before preparation. This version does not repair
missing earlier-generation sources automatically.

While the chain is active, write a resolution record for `reconcile-source`.
Name the indexed limitation, accessible supporting evidence, what remains
unknown, and the next permitted action. Record recovered instruction content
with its original source, or explain with evidence why the input supplies no
task instruction. Retain supporting artifacts at the chain root when their
original location is disposable. If a critical gap remains unresolved, say so
and restrict the successor to obtaining clarification; recording a reconciliation
does not lift that restriction. Do not mark a limitation resolved merely to
make the command succeed.

The helper appends the resolution text, its digest, recording owner and time as
an `agent-assessment`. It preserves the raw limitation and all prior assessments;
the successor reads both and reconciles later assessments in order. The helper
checks references and byte identity, not whether the explanation is correct or
an operator actually authorized its proposed action. This command neither
changes ownership nor recovers an already frozen transfer.

`prepare` refreshes the current capture and freezes its bytes beside the handoff
as `instructions.json`, and records the handoff text's digest too. Both are
checked at yield, accept and retire. The launch brief passes the source path and digest. The
successor reads it first and records the digest and the source entries governing
its next action in `confirmation.md`; `accept` verifies byte identity and the
digest acknowledgment, not the truth of the agent's interpretation. `yield` and
`retire` also check for new predecessor input after the freeze. Such input
requires reconciliation of the existing transfer, not a new nonce or silent
reuse of a stale confirmation.
Use [amend a frozen transfer](#amend-a-frozen-transfer) for post-freeze input;
`capture` and `reconcile-source` remain active-only operations.

## Hook reminders

The three hooks reach an engine from one installation source. Before checking
or adding hooks, establish the source for the engine running this session from
the path it loaded this skill from and that engine's installation records.
The [installation guide](../../../docs/installation.md) owns both modes,
their settings locations and repair. Plugin manifest files do not establish
that the plugin is installed or enabled: a development checkout contains them
too.

- **Plugin:** the engine loaded this skill as `peer:successor` from its `peer`
  plugin installation and reports `peer@peer` installed and enabled: in Claude
  Code, through `claude plugin list --json`; in Codex, through
  `[plugins."peer@peer"]` in its `config.toml`; in Antigravity, through
  `agy plugin list --json`. Antigravity reads the installed plugin's root
  `hooks.json` and runs its relative helper command from that plugin's directory.
  In Copilot, `copilot plugin list --json` reports the plugin, which registers
  its hooks through `hooks/copilot.json` and `COPILOT_PLUGIN_ROOT`.
  Skip the linked installation checks. Do not run
  `tools/install.mjs link` or merge a `hook-config` fragment: either adds a
  second copy of each hook. Where the engine exposes the hooks it discovered,
  confirm that the engine's lifecycle commands come from that plugin installation.
- **Linked:** the engine loaded this skill through a link in its personal skill
  directory that resolves to a checkout. That checkout's
  `node tools/install.mjs link workflow` installs the hooks in each engine's
  user settings, `check workflow` checks their definitions and
  `unlink workflow` removes only installer-owned entries. For Antigravity the
  named group is `peer-successor` in `~/.gemini/config/hooks.json`. Use
  `--engine antigravity` to check that route separately when the other engines
  use different installs. For Copilot the installer owns the whole file
  `$COPILOT_HOME/hooks/peer-successor.json` (`~/.copilot/hooks/` when
  `COPILOT_HOME` is unset) and keeps its receipt in that home, outside `hooks/`. Resolve package reference and current-engine checks
  before testing delivery.
- **Neither:** use the manual fragment below.

If both the plugin and a linked `workflow` set supply hooks to the same engine,
report the [overlap](../../../docs/installation.md#overlap) and change neither
installation. If the source cannot be established, report what is missing and
continue explicit checks. Installation does not establish human trust or live
delivery.

```text
node <helper> hook-config --engine <engine>
```

This prints a configuration fragment, changing no settings. Claude and Codex
use `SessionStart`, `UserPromptSubmit` and `Stop`. Antigravity uses
`SessionStart`, `PreInvocation` and `Stop`. Copilot uses `sessionStart`,
`userPromptSubmitted` and `agentStop` in its own hook-file format; because its
hook input names no event, each command passes `--event`. Each handler reads a
JSON event from stdin. Copilot loads every JSON file in `$COPILOT_HOME/hooks/`,
so save the Copilot fragment as one file of its own there rather than merging
it into another owner's file. Use the fragment only when neither installation supplies the hooks. Inspect
the host's discovered hooks first, since multiple configuration layers can run
the same command. Merge the entries into the host's supported hook
configuration, preserving every unrelated hook and avoiding duplicate commands.
Use the current engine documentation and effective settings to locate that file:
[Codex hooks](https://learn.chatgpt.com/docs/hooks),
[Claude Code hooks](https://code.claude.com/docs/en/hooks), and
[Antigravity hooks](https://antigravity.google/docs/hooks/).
Every source's hooks are session-scoped by the pointer lookup: unregistered,
disabled and completed sessions return no instructions.

For a linked Git worktree, verify the discovered hook's source path as well as
the active config layer. Codex can read ordinary settings from the worktree
while resolving project hooks from the main checkout; a loaded worktree config
does not prove its adjacent hooks were discovered. Check the installed runtime
before choosing a destination. A main-checkout hook can affect other worktrees,
so do not redirect installation there without authority covering that scope.

Only configure hooks within the operator's setup authority. Codex requires
the human to trust each new or changed non-managed hook definition, including
the plugin's, through `/hooks`; never bypass that trust. Claude may require
reloading the session's settings or starting a new session after installing
the plugin. Prepare the exact fragment before requesting a manual setup action.
Verify a real event reaches the helper and returns the chain reminder before
claiming delivery works. An isolated synthetic hook test establishes protocol
behavior, not that the live host loaded the configuration.

Claude and Codex use `SessionStart` and `UserPromptSubmit` to restore context.
Their `Stop` uses `stop_hook_active` to prevent repeated continuation.
Copilot `sessionStart` (source `new` or `resume`) and `userPromptSubmitted`
return the reminder as top-level `additionalContext`. Copilot hook commands
refuse stdin with invalid UTF-8 or repeated JSON members at any depth before
decoding, lookup or counting (exiting nonzero with empty stdout and unchanged
counts). Copilot `agentStop`
returns `decision: "block"` at most once while `stop_hook_active` is false, and
only when established counts make succession due or the observation fails.
Unverified turns alone do not continue a stop; the `sessionStart` and
`userPromptSubmitted` reminders report them.
Subagent hook events carry `agentId` and `parentAgentId` and receive no
reminder. Copilot runs every loaded source's hooks without deduplicating them,
so with both the plugin and the linked file active, `userPromptSubmitted`
reminders arrive twice. `sessionStart` reminders did so on an earlier CLI build
and may still. The `SKILL.md` path in each notice names the source that delivered
it.
Antigravity `SessionStart` fires when a conversation starts. Do not rely on
it after a resume, where tested CLI versions did not fire it: a registered
root's reminder after resume arrives from the first `PreInvocation` of the
next prompt, before the model proceeds. A resumed conversation left idle
receives no reminder.
Antigravity `PreInvocation` suppresses repeated model steps and overlapping
deliveries for the same first-invocation boundary, while delivering the explicit
observation reminder on a corroborated fresh first invocation before its prompt
flushes, while turn observation is unverified, or after a newly observed due
checkpoint without a covered reminder.
Antigravity `Stop` checks `continuationActive`, `executionNum` and `fullyIdle`.
It requests at most one continuation per corroborated boundary at a due or
unverified stop, falling back conservatively to the last continued turn when
no later boundary is corroborated. A continuation for an unverified observation
supplies no new due evidence or transfer authority.
In Antigravity CLI, inspect `/hooks` and check the command path against the
loaded installation. For a delivery check, leave one source enabled in a
disposable profile, resume the registered root conversation with a prompt,
and verify the actual reminder and its chain ID in that prompt's first
`PreInvocation` response. A matching group name alone can
still load two handlers. Verify delivery again after changing sources.
No hooks launch agents or mutate the task. Persisted counts remain sourced
from the session log, so a hook replay never increments them. The host may fire
a prompt or compaction hook before recording that event. A not-due reminder
therefore requests an explicit `observe` check before task work; it is not
permission to continue based on the earlier count. No elapsed-time wait or
hook event alone proves that the log has caught up. If a required observation
remains unavailable, report it under the explicit-check rules above. Hooks and explicit checks share the lock; a concurrent-write error is reported,
not zeroed. Only Copilot hooks wait on `.lock` `EEXIST`: they watch the lock's
parent directory, recheck exclusive creation right away and on each directory
change, close the watcher on every exit, and reserve 10 seconds inside the
30-second whole-command limit (counted from process start) so watch failure, a
missed notification or wait exhaustion ends with one final exclusive attempt.
The hook then answers from the chain state read under the lock. If it cannot
create the lock or read that state, it reads the state once more without the
lock and reports the first error, unless the chain was disabled, completed,
transferred or retired meanwhile. Only exclusive creation grants ownership; `.lock` is
never deleted on contention, elapsed time never proves abandonment, and
explicit commands and unrelated errors fail immediately. Other session hooks
allow up to 300 ms for a concurrent update to release the lock.

On Windows, the installer generates PowerShell commands for Codex and Copilot.
The Copilot plugin provides both PowerShell and Bash commands. Verify live
reminders in a fresh client session. Running a command in the expected shell
alone does not confirm client delivery.

Copilot support depends on the record and hook shapes described here, not on the
CLI version. They are established for CLI `1.0.117` on macOS with linked hooks,
a local `--plugin-dir`, or local Git marketplace hooks; inline `explore`
subagent and custom-agent log records and their exclusion from root counts are
established there with linked hooks. Three behaviors are established only on an
earlier CLI build: raw subagent hook input fields (`sessionId`, `agentType`,
`parentAgentId`), delivery of `sessionStart` context to the model, and
duplicate `sessionStart` reminders. In headless prompt mode with a local
`--plugin-dir`, pass `--trust-folder`; hooks may not run in an untrusted
directory without it.

Established support covers guided use of the installed skill and an externally
driven Orca handoff on macOS with CLI `1.0.117`. Each of these behaviors is
established on at least one of those routes, not on every route: applied
`threshold` compaction counting, reminders and due stop, queued mid-turn input,
conversation and file-restoring rewinds (including to the first prompt and
across a manual compaction), forks, folder trust, unregistered local Git
marketplace sessions, and active repository memory. Other CLI versions and
routes, other automatic compaction triggers beyond `threshold`, rewind across
an automatic compaction, transfer amendment and recovery, other memory sources,
plugin installation from GitHub itself, and a handoff Copilot completes without
an outside driver remain unverified.

### Recover a missing or failed Codex reminder

Keep the existing chain and counts. Check the recorded owner and run
`observe` from that session as described in [Check, change and finish](#check-change-and-finish).
If you cannot establish the owner or the counts, report the blocker before
starting another batch. Do not reinitialize the task.

| Symptom | What to check |
| --- | --- |
| No reminder | Check the session pointer with `find` and confirm one source for each event in `/hooks`. Ask the operator to review pending trust. An unregistered, disabled or completed session returns `{}`. |
| PowerShell parse error or missing command | Compare the discovered command with the installed source. A linked command invokes the quoted executable with `&`. Repair it through the installer. Codex expands the plugin root before launching a packaged command. |
| `EISDIR` at a drive letter | Check the helper revision and whether the transcript has a Windows `\\?\` prefix. Update the source that supplied the hook. For an explicit log, verify the ordinary path identifies the same root session before using it. |
| `.lock` and `EEXIST` | The hook retries acquisition for up to 300 ms of waiting. Let the other writer finish and repeat `observe`. Follow the lock ownership checks above if the file persists. |
| Transcript differs | Compare the session ID and recorded log with the event's file. A copy with matching contents cannot stand in for the owner's transcript. Preserve both and report an unresolved mismatch. |
| Counts lag or the last record is incomplete | Repeat `observe` after the host writes the event. Keep the previous count until the log establishes the new one. |

After recovery, compare a real reminder with the direct observation. Keep
explicit checks in place while live delivery remains unverified.

## Transfer commands

Capture the task's source instructions and write `continuation.md` first, then:

```text
node <helper> prepare --root <root> --engine <predecessor engine>
node <helper> yield --root <root> --engine <predecessor engine> --nonce <nonce>
node <helper> accept --root <root> --engine <successor engine> --nonce <nonce>
node <helper> retire --root <root> --engine <predecessor engine> --nonce <nonce> --retired-title <verified RETIRED title>
```

`prepare` freezes the continuation record under `handoffs/<nonce>/handoff.md`
inside the chain root and returns exact UI titles. It does not launch anything.
Between `yield` and `accept`, the successor verifies continuity and writes
`confirmation.md` beside that handoff. Confirmation includes actual Orca
handles, settings and visible titles, plus Run ownership checks for a coordinator.
The helper checks phase, nonce, distinct fresh session identity and presence of
confirmation; the agents must verify the facts in that confirmation.

The predecessor verifies its exact `RETIRED` title before `retire`; the helper
requires that title as an explicit attestation. Retirement observes the new
session before atomically committing its owner/generation and `lastRetirement`
metadata in `state.json`. That committed metadata contains the nonce, generation,
both identities, title and timestamp. `retirement.json` is a derived receipt,
written afterward; its existence alone never proves transfer.

After an error, inspect `status`. If the matching retirement is committed, the
same predecessor may repeat `retire` with that nonce and exact title to recreate
the receipt; this does not change ownership or restore task authority. If state
still shows the confirmed transfer, resolve the reported failure and retry the
same transfer. Counts reporting follows the committed owner even if a new-session
observation persisted before a failed state commit. Never manually fabricate a
commit from an older receipt. A disappeared predecessor still requires ownership
reconciliation; this receipt retry does not authorize a successor to retire it.

The successor checks the committed owner, generation and nonce through `status`
before applying and verifying its `CURRENT` title. Older records without
`lastRetirement` cannot establish this new completion check; report the gap for
reconciliation. Neither a recorded title nor a confirmation file independently
proves actual UI or runtime state. Preserve those observations with the handoff.

## Amend a frozen transfer

The live recorded predecessor may amend `prepared`, `yielded` or `confirmed`
transfers. Read `status` and retain the same nonce and participants. Revision 0
is the original freeze; absent revision fields in older records mean 0.
`transfer.revision` identifies current evidence, and `acknowledgedRevision`
identifies the successor's latest acknowledgment. A confirmed amendment stays
confirmed and cannot reopen cancellation or successor selection.

Write a new amendment JSON file outside the frozen artifacts:

```json
{
  "version": 1,
  "action": "amend-transfer",
  "chain": "existing-chain-id",
  "nonce": "existing-transfer-nonce",
  "generation": 1,
  "expectedRevision": 0,
  "assessment": "Attributed assessment of the new input and its effect on continuity.",
  "nextAction": "The next action permitted by the retained instructions.",
  "limitationAssessments": []
}
```

Use the predecessor's current generation and the revision from state. For each
new source limitation, add `{limitationId, text}` to `limitationAssessments`.
A new limitation is not in any committed index yet. Submit the amendment first;
its rejection names each unassessed limitation's generation, source line, ID and
reason. Inspect that original input before writing its assessment.
The text names supporting evidence, remaining uncertainty and the permitted
action; a critical unresolved input keeps the task waiting. The helper retains
these as predecessor assessments bound to the nonce and new revision, without
removing the raw limitations. Input with only a limitation, such as an image
without text, still requires assessment. It is not discarded as an empty message.

```text
node <helper> amend-transfer --root <root> --engine <predecessor engine> --nonce <nonce> --expected-revision <current revision> --record-file <absolute amendment JSON>
node <helper> reconfirm --root <root> --engine <designated successor engine> --nonce <nonce> --revision <current revision> --expected-acknowledged-revision <previous acknowledgment>
```

The amendment captures the complete append-only source extension. Read the
returned source and its new entry and limitation IDs; if capture rejects a
prefix change or malformed log, preserve the evidence and report that blocker.
Never repair it by deleting captured instructions. New revision files are
`handoffs/<nonce>/revisions/<n>/instructions.json` and `record.json`, backed by
immutable source blobs. The original handoff, instruction freeze and earlier
revision files remain unchanged.

In `prepared`, proceed to yield after the amendment. In `yielded`, the successor
reads the revised evidence and writes the initial `confirmation.md` beside the
handoff before `accept`. In `confirmed`, the pinned successor writes
`revisions/<n>/confirmation.md` and runs `reconfirm`. Name the current source
digest and every new entry and limitation ID since the previous acknowledgment.
For each, record an attributed disposition—routine delivery, instruction or
unresolved-waiting—and the next permitted action. Inspect the underlying evidence;
the helper checks digest/ID presence and retained byte identity, not the truth
of the disposition or the authority of a user-channel message.

An exact committed amendment retry uses the same record bytes and expected
revision; an exact reconfirm retry uses the same revision and expected prior
acknowledgment. These return committed state without another transition, even
if later log input exists. Later input still requires a new amendment before
retirement. Keep confirmation bytes unchanged after acknowledgment.

Publication stages artifacts before atomically publishing state. If interrupted,
inspect `status`, then retry the same operation. Uncommitted staging artifacts
and an unreferenced published revision are retained; a retry moves the latter
aside before publishing a new capture. Such artifacts grant no authority.
Do not delete them or edit state to manufacture a commit. Changed records cannot
reuse a committed operation. `retire` and `finish-transfer` require current-source
integrity, current acknowledgment and unchanged retained confirmations.

`status` includes `transfer.next` with the next actor and command by phase:
predecessor/yield, successor/accept, successor/reconfirm for a pending confirmed
revision, or predecessor/retire once acknowledged. Cancelled transfers name
predecessor/resume-cancelled. This is phase guidance, not a source-integrity,
liveness or Run-ownership check; each operation retains its preconditions.

The regression fixtures exercise both source adapters and helper CLI with the
reported counted mailbox wake and installed notice templates. They do not
establish live Orca or Claude delivery behavior. The reported failure used
`20a1ffed`; the decision review found the inspected successor files unchanged at
`47921d6`. That comparison does not identify an introducing commit or prove
all intervening runtime versions affected. For a live verification, use a
separately authorized test Run with pending worker result and question deliveries,
retain runtime versions and message IDs, exercise amendments around each transfer
phase, and verify one successor, the same Run and one ownership commit. Report
that evidence separately from fixture results.
