# Recoverable plan runs

## Continue a failed run after fixing its cause

The newest failed run (including a server interruption or a legacy failure)
can continue as a linked run. Stop is final: `stopRequested` or `cancelled`
always disables Resume; only Start begins again. Current access and the saved
plan revision are checked on the server.

The persisted run is the source of completed work. Successful and skipped
nodes, their outputs, completed loop iterations and stack deliveries are
retained even without an additional checkpoint. An unfinished loop resumes
its open iteration and keeps the successful members of that iteration. Event
queues, consumed events, activation history and the event prompt continue too.
There is no `branching_unsupported` restriction. The executing composition uses
the Pages engine directly; it requires no external workflow restore service.

Pending work uses the currently saved revision, including instructions,
scripts, model choices and bindings inside a started loop. Completed contracts
and results remain unchanged even if their definition was edited. The resume
dialog lists inherited steps and explains this when the revision changed.
Workspace files are never reset. History identifies the predecessor and marks
inherited results.

Each compatible native session is resumed when its adapter supports that.
Other nodes start new sessions with saved output, TODOs, contract and last
report. If the adapter no longer has a native session, explicit plan recovery
opens a replacement with that same complete prompt. A changed provider or
connection uses a new session. Resume attempts process cleanup, but uncertain
closeout no longer blocks this explicit decision: it releases the predecessor's
workspace and ACP reservations, including stale reservations held in the runner.
Separate Release and automatic retry keep their stricter closeout policy.

The former targeted resume unit tests were removed with the previous test suite;
behavior is verified against the source contracts in this document.

The rules above supersede historical restrictions below.

## Bounded cleanup and verified restart release

A restart now ends its predecessor's units and processes before preparing the
new run. Every cleanup phase permits three attempts; an unconfirmed end prevents
dispatch and returns its step and bounded code. Recorded worker units are stopped
and checked by name. Legacy leases without a unit/namespace are quarantined for
more than fifteen minutes. Reservations, local bindings, locks and the predecessor's
terminal state commit atomically after process checks; a failed transaction retains
the durable evidence. Historical session results are preserved. Exact-view cleanup
proof permits retry after preparation failed without erasing uncertainty from a
later changed run.

Registration cleanup uses due retries, not unconditional two-second checks of
every obligation. Eight failures or 24 hours move it to `needs_decision`; the plan
panel offers explicit retry and attested manual release. Run changes, runner
reconnection and pending work at server startup wake the appropriate retries.
See [Cleanup implementation and measurement](../../../../docs/PAGE-395.md).

## Release after an interrupted runner job

Release never stops or signals anything. Before it checks the writers of an
ended run, it replays the closeout facts the runner journal holds for each
claim of the run, read by the claim's exact job and attempt identity, and
stores them in the run. A runner reports the terminal result of a job once; when
its cleanup was still pending or failed at that moment, the stop that follows
confirms the end of the same job in the journal's cancellation record. A
confirmed stop therefore completes the first report, and a journal entry of
another job or attempt proves nothing. A job that is still active, or whose
journal never confirmed its end, keeps the working copy reserved.

A runner reports a terminal job only once and does not observe it again after
its history is complete, so a cleanup that was still failed at that report is
never confirmed afterwards by the job itself. Stop is the path that asks the
original runner for it: it requests the stop for the exact job and attempt, the
runner repeats its cleanup check and answers with `stop-result`, and Pages
stores a confirmed answer in the run through the same reconciliation. Stop
therefore also reaches an ended run (failed, work done with an open closeout or
cancelled) while a runner claim or remote attempt of it has no confirmed end,
and its control state offers it. The stop of a failed run ends it as
cancelled, so the automatic release of the reservation follows as soon as the
confirmation arrives. An attempt whose runner answers `failed` or does not
answer stays reserved.

A loop whose newest turn was recorded but never started owns no process: the
record of that turn closes as not needed and settles the loop's session and
cleanup instead of keeping them open. If the journal cannot be read, the stored
run decides and release stays refused.

A refused release names the first attempt whose end is not proven (its node,
its kind and the reason `closeout_unconfirmed`, `processes_remaining` or
`worker_unit_active`). The plan panel shows that node beside the generic
refusal, and the native agent tools return it as `cleanupFailure`.

## One confirmation and continuation at the failed loop member

The resume dialog asks one question. Its command carries `confirmContinue: true`
instead of a mode and single reviews; it stands for every started node the
resume runs again, and each of them still gets the recovery notice to inspect
its earlier effects. Without `mode` the server chooses: `native_resume` only
when any retried agent has a compatible session its adapter announced it can
resume (other nodes use new sessions), `new_session` otherwise (`resumeSessionMode`). An explicit mode and
`reviewedStepIds` keep working for the agent tools and the automatic
continuation. Every other check of a resume stays.

A continuation run now takes over the stack deliveries of the earlier run.
Before, it started without them: a loop member bound to a stack's content
failed again at once with `plan_stack_content_missing`, and the next iteration
would have handed over the first entry again. Now the resumed member reads the
entry its iteration was handed, and the next iteration takes the following one.

## Work done, closeout open

A plan can mark an agent or script node of its flow with `role: "closeout"`. When
only such a step fails, and every other step completed or never started because
it follows that step, the run ends as `work_done_closeout_open` instead of
`failed`. The state holds no plan, so a new start is possible. A resume takes
over the verified work results as usual and repeats only the closeout step;
steps behind it start for the first time. Without the field nothing changes.
Runs stored earlier keep their status. A server stop during the closeout stays
an interrupted failure, which can continue after a restart. Pica Mobile knows a
closed set of states, so it receives `failed` with the error code
`work_done_closeout_open`.

When a detached remote closeout fails after a restart, its frozen plan identifies
waiting successors before the run is settled. If the graph is unavailable or invalid,
the run keeps the conservative failure status; unrelated waiting work is not treated
as completed.

## Continuing after a restart

A run a server restart interrupted now continues on its own where that is safe,
as described in [PlanRetries.md](../PlanRetries.md). Where this document says an
interrupted run never replays automatically, that rule applies. Failures that
stay with a person keep the explicit recovery below.

## Stopped runs and provider waits

Earlier versions allowed a reviewed continuation of stopped runs. The current
behavior is: an explicit Stop is terminal and cannot be resumed.
Known provider failures have the bounded, in-process waiting policy described
in [PlanRetries.md](../PlanRetries.md). The historical limitations below
do not override these executing paths.

## Restart, resume and release

The recovery contract below connects to the existing engine instead
of a workflow framework; no second engine or scheduler was introduced. Where
this document says that execution "requires the missing workflow
integration", the rules in this section apply:

- `AgentPlanRecoveryActions` executes `restart`, `resume` and `release`.
  Each command is checked against the run's recovery revision and the
  executor's current rights, is idempotent by its key and is journaled in
  `agent_plan_recovery_executions` (migration 065) inside the transaction that
  creates the new run. The earlier run is never reopened or rewritten.
- A restart starts the saved revision from the start through
  `AgentPlanRunEngine.startRecovered` with `origin.kind = "restart"`.
- A resume builds a new run from the earlier run's frozen snapshot and the
  saved revision (`prepareRecoveredPlan`): completed nodes keep their frozen
  contracts, their results are taken over only when the checkpoint's output
  digest matches, and their checkpoints are copied into the new run, so a later
  resume can verify them again. A skipped script that the saved revision enables
  again refuses the resume (`plan_skipped_step_enabled`). Loops keep completed iterations and members.
  Started work (sessions, scripts, started loop iterations) needs a reviewed
  decision and gets a recovery notice in its prompt; the snapshot's
  `recovery` directive names the native sessions to continue.
- `native_resume` requires the adapter's announced `session/resume`, a known
  session ID and a profile that keeps sessions (`keepsSession`); Claude Code
  plan profiles do not, so they record no resume capability. `live` is never
  available for an ended run.
- Before a start, unconfirmed sessions and scripts of the earlier run are
  ended by their tags and worker units; only proven absence releases the
  working copies and ACP leases (`cleanup_unconfirmed` otherwise).
- A graceful server shutdown records running work as `interrupted`
  (`AgentPlanRunCommands.interrupt`), no longer as an explicit stop. An
  explicit stop can continue only through the reviewed continuation action.
- Without its execution boundary (`execution` dependency) the service keeps the
  earlier behaviour: preparations only, `workflow_unavailable` for a resume.

## Verified integration boundary

The starting commit is `d1af4a7` on `task/PAGE-84`, based on `task/PAGE-87`.
The existing `AgentPlanRunEngine` owns the Pages DAG. `AgentPlanStepRunner`
owns execution and assessment, `AgentPlanGroupSessions` retains native group
sessions, and `AcpResourceScheduler` owns global admission and durable leases.
`AgentPlanRunRepository` previously stored the latest public view and one private
snapshot, without a versioned checkpoint or recovery command journal.

Pages has no separate workflow adapter or workflow storage. The existing
ACP scheduler provides native session admission; it does not establish a
workflow checkpoint restoration contract.

The session service already provides per-session attempts, redacted events, usage, separate
repair messages, continuation capability detection, and bounded reconstruction
text. Its plan recovery paths are deliberately disabled. Pica's ACP resume path
is specific to chat and does not establish a plan recovery contract. Existing
snapshot validation checks workspace identity and live authorization but does
not prove unchanged worktree contents or external ticket/tool effects.

Checklist **2 remains open**: the workflow ticket cannot be identified or its
directed `blocks` link verified from this repository. Ticket access and changes
are prohibited for this task. No ticket ID or integration contract is guessed.
Executing repair/resume of an ended plan is therefore unavailable until that
dependency supplies the workflow mapping, durable storage, fencing, and restore
operation. This change introduces no other scheduler or automatic retry.

## State and failure contract

Existing public statuses stay compatible. An additive `recovery` reason
distinguishes recoverable/interrupted failures from terminal failures; an old
`failed` record without this metadata stays terminal. Recovery eligibility is
not permission to execute or a claim that a native session survived.

| Logical state | Public status / reason | Allowed next states and decisions |
| --- | --- | --- |
| running | running | pause, explicit cancel, succeeded, recoverable failure, terminal failure |
| pausing | pausing | drain all dispatched work; no new starts; then paused or actual completion/failure |
| paused | paused | adopt a revalidated saved plan revision at the persisted frontier of the same run, or stop |
| stopping | stopping + stopRequested | confirm owned execution/session closeout; never resume |
| waiting for input | session state only | the existing session inbox; no new plan scheduler |
| waiting for resources | running plus scheduler wait reason | existing global ACP admission, pause, cancel; waiting is not failure |
| recoverable | failed + recoverable | inspect, record a separate repair instruction, reconcile unknown effects, cancel; execution requires the missing workflow integration |
| interrupted | failed + interrupted | inspect, reconcile, record repair instruction, cancel; never automatically replay |
| failed terminal | failed without recovery, or terminal classification | inspect only; no repair escape hatch |
| cancelled | cancelled or stopRequested | inspect only; never reopen |
| succeeded | succeeded | inspect immutable completions only |

| Failure class | Decision and retry conditions | Terminal condition |
| --- | --- | --- |
| provider/network | inspect effects and select a supported recovery mode explicitly | unknown/unclassified failures default to terminal |
| approval | explicit authorized decision; never grant permissions on behalf of a user | denied current rights prevent control |
| business/build/test assessment | repair instructions and fresh technical/business assessment | build failure does not imply native session loss |
| context/configuration | resolve workspace, input, model and provider mismatch explicitly | no silent snapshot replacement or provider switch |
| timeout | reconcile possible effects, then explicit recovery selection | never automatically retry writes |
| process interruption | tagged-process cleanup, checkpoint inspection and reconciliation | failed cleanup retains capacity/reservations |
| explicit stop/cancel | no recovery | always terminal |

Pages owns business definitions, current authorization, immutable results and
audit history. Workflow restoration and dependency release need their own
explicit integration contract.
ACP owns native session identity, capabilities, isolation, process cleanup and
global capacity. A Pages checkpoint proves none of the native session lifetime.

The existing success policy is preserved: standalone Codex/Claude business
progress stays diagnostic; OpenCode and group members additionally need accepted
business progress. Recovery does not infer a build/test failure from arbitrary
provider text or reinterpret previously confirmed successes.

The three distinct native modes are `live`, `native_resume` and `new_session`.
A live mode needs the exact owned retained process and compatible configuration.
Native resume/load needs an announced adapter capability and a Pages plan path.
A new session needs explicit selection and bounded context, with a new attempt
and session ID. None of these paths is advertised as executable for ended plan
runs until the workflow and context/effect validation boundary is available.

## Durability and privacy

Checkpoints and the successful step view commit in the same DuckDB transaction.
Completion keys are unique per run/node, checkpoint versions increase, and run
revisions fence recovery commands. A duplicate key must match its original
request; reusing it for a different action or payload is a conflict. Successful
outputs and business assessments cannot be replaced by later view updates.
Session closeout metadata may still settle after a retained group turn.

Checkpoints reference the original private snapshot by a SHA-256 digest instead
of copying prompts, credentials or binary assets. Bindings are represented by
their kinds, stable references and digests. Result text is redacted and bounded;
business and technical assessments stay separate. The original snapshot remains
server-only and is never replaced with the currently edited plan. Existing
private snapshots are not retroactively rewritten or certified credential-free.

The existing snapshot pipeline still persists templates and prepared resource
content for new runs. This patch does not introduce a prompt-minimizing snapshot
serializer or an immutable resource-version store. The new checkpoint and
preparation records have the stated redaction and size bounds; that is not a
certification of the existing private snapshot pipeline.

Inline base64 assets are omitted from a checkpoint's display copy of the result.
`isOutputReduced` states whether the copy differs; `outputDigest` identifies the
full original result, which remains unchanged in the run and its existing
archive. The display copy is not silently substituted as a recovery prompt.

Retention follows the owning run/project; there is no automatic expiration of
successful checkpoints or audit history. Per-record bounds and the plan's
100-node limit bound new checkpoint data. Repair instructions are separate,
redacted, bounded records and are never spliced into the original assignment.
No command claims exactly-once behavior for arbitrary external effects. A crash
between a write and durable completion requires reconciliation and an authorized
decision even when a previous checkpoint exists.

Startup reuses instance-tag cleanup and existing ACP lease recovery. It records
interruption without inventing a user stop, preserves successful predecessors,
and starts nothing. An explicit stop persisted before a crash stays terminal.
Unknown PIDs are never used as proof of process ownership. Cleanup uncertainty
stays visible and does not release ACP capacity prematurely.

The existing graceful engine shutdown still requests cancellation. Those
persisted stops remain terminal; recovery does not reinterpret them as an
unexpected crash. Distinguishing a graceful server restart from user cancellation
in the old shutdown contract remains open.

## Server contract

`GET /agent-api/plan-runs/:runId/recovery` reads the current recovery revision,
latest checkpoint, failed nodes, error classes, mode diagnostics, allowed
preparation actions and the latest 100 audit entries. Add `?checkpoint=2` to read
one immutable checkpoint version. Reads require the original executor and the
current plan, workspace, agent, ticket, wiki and asset rights through
`AgentPlanService.run`. They start no process or resource lease.

`POST` to the same endpoint accepts JSON. Every command requires an `idempotencyKey` of 8–128 ASCII letters, digits,
underscores or hyphens. Keys and the original validated payload are hashed before
persistence; redaction cannot turn two different original instructions into one
idempotent request. Every replay still requires current authorization. A legacy `expectedRevision`
is accepted and ignored. Audit counters remain server-owned and never gate
Start, Restart, Resume, Pause, Stop or cleanup. Plan edits retain their
saved-version checks. Legacy recovery `revision` fields are also ignored;
restarts and continuations prepare the current saved plan and atomically pin
that version at admission. A save during preparation invalidates the prepared
basis instead of dispatching unvalidated edits. Confirmed closeout evidence never regresses when an old
runner report is replayed. Unchanged progress does not advance audit counters.

```json
{
  "action": "record_repair",
  "stepId": "failed-node-id",
  "instruction": "Repair the failing test and report fresh evidence.",
  "idempotencyKey": "repair-request-001"
}
```

`record_repair` appends an inert preparation with its own attempt ID and status
`recorded`. It does not deliver an instruction. `reconcile` requires a failed
`stepId`, `decision: "effects_reviewed"` and a separate `note`; this records the
user's review, not runtime proof that effects can safely repeat. `cancel` is
terminal and cancels unstarted successors without discarding successful results
or releasing uncertain cleanup reservations. Existing live pause/resume routes
retain their previous contract; they are not replaced by this recovery endpoint.
Only actual agent steps of the frozen snapshot accept repair/reconciliation;
group summaries and control nodes do not. Node diagnostics expose this as
`canRecordRepair`.

`resume` requires an explicit mode (`live`, `native_resume` or `new_session`) and
returns `workflow_unavailable` for an eligible ended run. Terminal or stopped
runs return `action_unavailable`. Revision and payload/key mismatches return
distinct conflict codes. Invalid input, access denial and corrupt/oversized
checkpoints also have fixed codes. Responses are uncacheable and do not echo
provider errors. No executing repair, context override or resource override is
accepted through this preparation API.

New checkpoint JSON is bounded to **2 MiB UTF-8**, result text to **200,000
characters**, and repair/reconciliation text to **20,000 characters**. Completed
nodes have one checkpoint each, under the existing 100-node bound. Audit reads
are capped at 100 entries; durable history is retained with its run and removed
by project deletion. There is no checkpoint backfill for old successes.

Migration `057_agent_plan_recovery.sql` adds the revision with default zero and
then sets `NOT NULL`, following migration 004 and the documented
[DuckDB ALTER TABLE contract](https://duckdb.org/docs/current/sql/statements/alter_table).
Prior migrations and public status strings remain unchanged. Unit tests use a
fake transactional store; actual DuckDB DDL execution is not certified by them.

## Checklist accounting

Numbers refer to the ticket's implementation checklist (`I`) and acceptance
checklist (`A`), in their original order. A partial item is not a completed item.

| Item | State | Evidence and remaining work |
| --- | --- | --- |
| I1 | done | Branch/base, all named modules, persistence, tests, runtime and installed SDK inspected. |
| I2 | open | No identified workflow ticket or verified blocks link; ticket access prohibited. Actual core boundaries documented. |
| I3 | done | Compatible state/reason and failure matrix, decisions, ownership and truthful mode diagnostics documented. |
| I4 | partial | Additive migration, immutable versioned checkpoints, revisions, idempotency and separate preparation attempts implemented. Executing attempt lifecycle depends on workflow integration. |
| I5 | partial | Atomic completion/checkpoint and immutable success reports/configuration; technical and business results separate. Resolved group input content is not fully replayable from the new digests alone. |
| I6 | open | Executing repair, reassessment and restored dependency release require the missing workflow adapter. No alternative scheduler implemented. |
| I7 | partial | Verified adapter capabilities and prompt digests persist across restart and group reuse. Failed-node live/native/new-session execution is unavailable. |
| I8 | partial | Current resource authorization, original snapshot references, explicit review and audit enforced for preparations. Worktree-content comparison, model-grant revalidation and executing context decisions remain blocked. |
| I9 | partial | Atomic revision/idempotency/cancel coordination for preparations; existing leases and cleanup retained. No executing recovery admission or waiting queue exists. |
| I10 | partial | Startup preserves successes and checkpoints, records unexpected interruption and uncertainty without retry. Workflow restoration and graceful-restart distinction remain open. |
| I11 | partial | Typed authorized read/preparation/cancel HTTP contract and safe error codes; execution resume/context/resource errors await integration. No UI. |
| I12 | partial | Focused deterministic unit tests with fake SQL/process/provider boundaries. No simulated workflow, real DDL migration, live provider or Linux process tests. |

| Item | State | Evidence and remaining work |
| --- | --- | --- |
| A1 | done | Real Pages engine with fake execution and transactional persistence: A kept, B failed, C blocked. |
| A2 | partial | Separate repair preparation recorded; executing repair and C's later release remain unavailable. |
| A3 | partial | Parallel/repeated preparations deduplicate or conflict; no executing resume is offered. |
| A4 | done | Existing live pause/resume completes each original node once. |
| A5 | partial | Original completions/results/assessments/configuration immutable; preparations append only. Executing repair history remains open. |
| A6 | partial | Terminal/explicit-stop protection and cancellation tested; no queued executing resume exists to race. |
| A7 | partial | Restart keeps checkpoints and recorded capabilities without claiming a live native session; no restored workflow execution. |
| A8 | done | Unsupported plan resume returns a fixed reason; no implicit reconstruction or invented session identity. |
| A9 | partial | Fake verified Codex/Claude handshakes and persisted metadata tested; no three-mode provider execution. |
| A10 | partial | Current access rechecked; changed/unknown execution context always blocked. Full live context/model/worktree checks remain open. |
| A11 | open | Recovery queue and retained-session recovery under ACP limit 1 need the workflow integration. Existing resource scheduler is not replaced. |
| A12 | partial | Transaction faults, uncertain completion quarantine, restart and cleanup uncertainty tested. Full parallel restored workflow/timeout matrix remains open. |
| A13 | partial | No automatic write replay; unknown effects and explicit human review recorded. No complete external-effect journal or executing reconciliation. |
| A14 | partial | Legacy public views remain readable; additive migration supplied. No actual DuckDB migration test under the unit-only constraint. |
| A15 | partial | New records use bounded redacted results, omitted inline assets, hashed inputs/keys and references. The existing private snapshot pipeline still needs prompt minimization and a privacy audit. |
| A16 | partial | Current authorization, expected revision, idempotency and action checks tested. Executing context/resource contracts remain unavailable. |

## Focused validation

The following validation is historical. The named files were removed with the
former test infrastructure; its commands cannot validate the current checkout.

Exactly the following new unit files were executed, each with
`pnpm exec vitest run --config vitest.backend.config.ts --maxWorkers=1 <file>`.
All final invocations exited **0**: **63 cases**, seven files. The full Backend
suite and the Frontend suite were not run, as required by this task. Every model,
database, process scan and native process boundary was fake or mocked; the ACP
tests use in-memory protocol streams, without a provider login or model call.

| Report | File below `tests/backend/` | Cases |
| --- | --- | --- |
| checkpoints | `backend/service/agents/page84-checkpoints.unit.test.ts` | 12 |
| controls | `backend/service/agents/page84-recovery-controls.unit.test.ts` | 22 |
| runs | `backend/service/agents/page84-run-checkpoints.unit.test.ts` | 8 |
| capabilities | `backend/agents/acp/page84-recovery-capabilities.unit.test.ts` | 5 |
| session | `backend/service/agents/page84-session-metadata.unit.test.ts` | 4 |
| http | `app/routes/page84-plan-recovery.unit.test.ts` | 8 |
| step | `backend/service/agents/page84-step-metadata.unit.test.ts` | 4 |

Each invocation generated the configured diagnostic Backend reports. The local
`coverage/page84-<report>-coverage.json` files retain their per-module summaries;
`coverage/page84-<report>-test.log` files retain terminal output. These generated
files are not committed. The table below reports each named invocation's own
percentages (statements, branches, functions, lines), without aggregating reports.
The normal report also includes every other configured source file, including
zeros. No coverage threshold, ignore comment or exclusion was added.

| Report | Source module | S | B | F | L |
| --- | --- | ---: | ---: | ---: | ---: |
| checkpoints | `recovery/AgentPlanCheckpoint.ts` | 82.35 | 73.17 | 89.47 | 85.71 |
| checkpoints | `agent/AgentPlanCheckpointRepository.ts` | 95 | 85.71 | 100 | 95 |
| checkpoints | `agent/AgentPlanProgressRepository.ts` | 83.63 | 78.33 | 89.47 | 84 |
| checkpoints | `agent/AgentPlanRunRepository.ts` | 10.71 | 6.45 | 15.78 | 11.76 |
| checkpoints | `agents/AgentPlanContentDigest.ts` | 100 | 50 | 100 | 100 |
| controls | `recovery/AgentPlanRecoveryService.ts` | 83.33 | 64.1 | 100 | 84.84 |
| controls | `agent/AgentPlanRecoveryRepository.ts` | 93.75 | 89.58 | 100 | 96.55 |
| controls | `recovery/AgentPlanFailure.ts` | 92.3 | 85.71 | 100 | 100 |
| controls | `agents/AgentPlanRecoveryInput.ts` | 100 | 80 | 100 | 100 |
| controls | `agents/AgentPlanRunInput.ts` | 70.58 | 78.94 | 100 | 75 |
| controls | `definition/AgentPlanRecovery.ts` | 100 | 100 | 100 | 100 |
| runs | `recovery/AgentPlanStartupRecovery.ts` | 94.73 | 86.36 | 100 | 94.73 |
| runs | `agents/AgentPlanRunEngine.ts` | 68.18 | 74.33 | 70.49 | 70 |
| capabilities | `agents/acp/AcpSession.ts` | 55.24 | 35.21 | 70.27 | 56.95 |
| session | `sessions/AgentSessionService.ts` | 18.89 | 16.52 | 19.35 | 20.75 |
| session | `agents/AgentPlanSessionInput.ts` | 46.83 | 43.87 | 63.63 | 46.03 |
| http | `app/routes/agent-plan-recovery.ts` | 100 | 100 | 100 | 100 |
| http | `app/lib/agent-plan-recovery-response.server.ts` | 100 | 83.33 | 100 | 100 |
| step | `agents/AgentPlanStepRunner.ts` | 76.56 | 60.47 | 75 | 79.65 |
| step | `agents/AgentPlanGroupSessions.ts` | 68.18 | 59.7 | 76.92 | 73.46 |
| step | `agents/AgentPlanSessionRecords.ts` | 77.41 | 72.91 | 92.3 | 95.83 |
| runs | `app/lib/agent-plan-services.server.ts` | 0 | 0 | 0 | 0 |
| runs | `app/lib/services.server.ts` | 0 | 0 | 0 | 0 |
| runs | `app/routes.ts` | 0 | 0 | 0 | 0 |
| runs | `agents/AgentPlanService.ts` | 0 | 0 | 0 | 0 |
| runs | `agents/AgentPlanExecution.ts` | 0 | 0 | 0 | 0 |
| runs | `project/ProjectAgentDeletion.ts` | 0 | 0 | 0 | 0 |

Short source paths are relative to `backend/service/`, `backend/database/repositories/`
or `backend/` as their directory indicates. Complete source paths and counters
are in each JSON report. The application composition, original authorization
facade, execution wrapper and project-deletion cleanup are not executed by these
focused units. They are checked statically, not certified functionally by a
zero-coverage module. Native timeouts/cleanup, actual filesystem changes,
model/role withdrawal, corrupt database branches, all recovery modes and actual
DuckDB migration execution remain gaps. Coverage of legacy methods in the run
repository is not a target of the new tests.

The parallel-branch fault regression also verifies that an independent successful
completion can still persist while the uncertain node stays quarantined. An
automatic storage fault does not set the user's `stopRequested` flag. No
dependent work or retry starts.

Non-test gates are the repository's `pnpm run check` (React Router typegen,
TypeScript and Prettier) and `pnpm run lint` (`node scripts/run-lint.mjs`).
These gates do not establish functional or coverage validation.

## Remaining integration work

The historical recovery design depends on the missing workflow restoration
integration: executing a repair, re-assessment before dependency release,
continuing open DAG branches, and all three provider-specific native modes.
Unchanged worktree contents, original resolved group inputs, and arbitrary
external tool effects also need durable evidence before execution can be enabled.
There is no UI, console, provider call, new ACP capacity manager, or background
recovery worker in this change.
