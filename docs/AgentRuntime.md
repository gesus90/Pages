# Agent tools and runtime

[Documentation index](README.md). Optional CLI installation, scheduling and
troubleshooting. Basic project/wiki development needs neither model credentials
nor a native agent. For current memory limits see [Worker memory](AgentWorkerMemory.md).
Version-specific provider behavior below retains its original verification
boundaries; moving the text does not constitute a new provider test.

- [Agent Tool & Runtime Manager](#agent-tool--runtime-manager)
- [Single updates from the Tools tab](#single-updates-from-the-tools-tab)
- [Automatic daily updates](#automatic-daily-updates)
- [Native ACP resource scheduling](#native-acp-resource-scheduling)
- [Limited worker units](#limited-worker-units)
- [OpenCode plan nodes with a Console / Zen key](#opencode-plan-nodes-with-a-console--zen-key)
- [ACP adapters for the CLI runners](#acp-adapters-for-the-cli-runners)

## Agent Tool & Runtime Manager

**Settings → Agents → Tools** is available only to an active personal system
administrator in admin mode. Every loader and action rechecks persisted rights;
mutations also require the same origin. Status reads poll cached metadata and
never install or execute tools. Opening a page is not a model test.

The fixed registry manages Codex CLI **0.177.3** (the oldest accepted release
stays **0.160.0**), Claude Code **2.1.322**
(rollback also accepts **2.1.293**; Fable 5.2 needs 2.1.321 or later),
OpenCode **1.18.34**, Codex ACP **2.14.0** (adoption also accepts **2.1.1**), and
Playwright MCP **0.0.83**. Playwright MCP itself pins
`playwright@1.64.0-alpha-1790635538000`; its browser revision is used for Chromium
and optional Firefox. The selected versions were checked against the actual
npm registry. The existing protocol-driver ranges remain available to standalone
consumers. There are no new Pages library dependencies.

Codex CLI updates are searched and published together with codex-acp.
The registry may offer the reviewed pair when the adapter's dependency
range would hold the CLI below the reviewed version. Activation checks both
candidates before publishing them. [Pica](Pica.md#pica-over-codex-acp)
requires Codex 0.177.0 and codex-acp 2.14.0 or later. The previous
[native build](../scripts/pica-native-build/README.md) remains available
for explicit rollback and read-only Codex employees.

Tools, npm cache, probe home, enablement and release pointers live in
`<directory containing config.toml>/tools/`. Saved connection credentials remain
in the existing data directory. The service account needs write access to this
instance-owned tools directory, a supported Node/npm installation and outbound
access to the official npm registry and Playwright browser CDN. It receives no
additional host privileges. npm dependency scripts are disabled; the fixed
Claude/OpenCode package setup scripts run separately in the private home.
Installations sharing this instance's npm cache run sequentially; the cache is
deleted after each attempt, including failure or cancellation. Every installation
and health check uses its own `tools/probe/tmp/<uuid>` as `TMPDIR` and removes it
afterward. At startup, Pages removes loose files and symbolic links directly in
`tools/probe`, stale contents of `probe/tmp`, and the npm cache when no installation
is running. The persistent `probe/home`, `probe/config`, `probe/work` and other
probe subdirectories remain intact.

Each install, repair and update creates a separate generation and verifies it
before an atomic activation. Failed candidates are discarded; the previous
working release and login files stay intact. Explicit rollback health-checks the
previous generation before publishing it. An update already at its approved
target is a no-op. Active sessions keep their original paths; removal is blocked
while a session, login, text request, probe or uncertain cleanup uses the tool.
Periodic maintenance retains only the current release and a previous release of
a different version, waiting while the tool is in use or being installed or
checked. Repairing the same version keeps the genuine previous version; legacy
duplicate previous pointers are cleared during maintenance. Removal affects only
the selected tool's managed directory,
never system packages or logins. A required removed tool is installed again on
its next use. At startup, managed tools can automatically move to a newly
reviewed registry target after a successful probe. An explicit rollback records
that target and remains in place across restarts until a different target is
reviewed. Compatible adopted system tools remain untouched by automatic updates.
Admins can also trigger an update or release search explicitly. Compatible
release metadata is searched server-wide once per day in the background and
persisted in `tools/update-search.json` under `tools/locks/update_search.lock`;
the daily search never installs or activates anything. Only the separate
[automatic daily updates](#automatic-daily-updates), which are off by default,
install what a search found.

New calls resolve a CLI in one order: the activated managed generation
(`tools/<tool>/active.json`, or `tools/pairs/<cli>.json` for a CLI and its
adapter, see [Single updates from the Tools tab](#single-updates-from-the-tools-tab)),
otherwise a system installation from the service
PATH whose real path passes the trust check and whose version is on the
allowlist. Login, status check, model catalog, CLI test and new plan or ACP
sessions all start the generation this check returned; ACP receives it as
`CLAUDE_CODE_EXECUTABLE` or `CODEX_PATH`, and a running session keeps the file
it pinned. Each activation and rollback of Claude Code also points the stable
link `tools/claude/bin/claude` at the active generation, so an operator's
terminal that starts this path runs the same installation as Pages. The Tools
card names the executable of new calls, the rollback generation and whether
the terminal entry is current; versions there and in connection checks are the
results of the check shown with its time, not a new call; see the [Claude tool
generation notes](ManagedClaudeCli.md).

After listening, Pages reconstructs required dependencies from active CLI
connections and saved optional integrations in the background, in the process
that owns the runs. The process that shows the Tools tab also inspects the
installed version of every other registered tool and installs none of them.
With a separate runs process, the API process takes this inventory alone: it
makes only the runtime, the sandbox and the saved optional integrations ready
and leaves the sign-in checks to the runs process, which alone knows the
sessions that use a CLI's credential home. A session owner makes only the
tools of its own session ready, as before.
The probes run one after the other in registry order, so the Node.js runtime
is bound first and the few check places of the process runner stay free for
sign-in checks, installations and session starts. A tool that another Pages
process repairs at the same start is probed once more when that change ended.
Service readiness, a session start and opening the Tools tab do not wait for
these probes; the tab displays the latest known state, distinguishes
unchecked, missing and checked tools, and refreshes automatically as probes
finish. After the inventory, Pages checks local
sign-ins without a model request. Other Pages features remain available while
optional checks fail. Native runs wait for readiness, including an executable
CLI, approved adapter, workspace, functional bubblewrap and required browser
components. The existing ACP handshake still confirms the exact model, effort
and permission mode before the prompt. No provider, model or runner fallback is
introduced. Readiness failures appear in run events and the Tools inventory.
A local sign-in check cannot establish remote subscription entitlement or token
validity; the existing model test remains an explicit operation.

Playwright requires both **Enable integration** on its Tools card and **Allow
Playwright browser tools** in the agent's YOLO configuration. Read-only agents
and Pica receive no browser grant. Group members must agree on this permission.
Chromium is provided proactively; MCP runs headless with an isolated profile,
keeps its sandbox enabled, saves sessions and screenshots under the workspace's
`.pages-artifacts/<session>/`, and inherits the existing process ownership tag.
Use a separate authorized test instance and test data. Playwright's URL filtering
is not treated as a security boundary. Firefox can be provisioned and tested,
but plan sessions currently select Chromium.

A model-free health check initializes ACP without creating a session; Playwright
MCP initialization also confirms a nonempty tool catalog. Authorized session
startup and the existing MCP readiness machinery perform the later
credential-scoped checks of the plan bridge. Browser checks actually launch/close a headless browser;
bubblewrap checks actually create a namespace. Installed, ready and running are
separate inventory facts. Checks have bounded deadlines; they expose safe
structured diagnoses, never raw npm output, prompts or secrets.

Starts that need the same tool generation at the same time share one running
check, and a successful check answers every further start for 60 seconds; a
failure is never kept. At most four checks run at once and further checks
wait, because the process runner refuses a fifth child instead of queueing it.
A failure that may pass, such as a probe that could not start or did not
answer, is checked once more after 500 ms; a missing tool, a needed sign-in or
an unsupported version is not repeated. An explicit check, test or change in
the Tools inventory always runs a new probe. Every failed check is logged as
`agent.tool.check_failed`, and a refused start as `agent.tool.readiness_failed`
with tool, status, diagnostic and duration. `pica.job.completed` names the
stage of a failed chat job and, for `agent_tool_not_ready` or
`plan_step_failed`, the tool or step with its safe code.

A chat answer that fails with such a passing start failure starts once more on
its own after a second, unseen by the members. Only when that fails too does
the chat show the hint, with the tool and diagnostic or the failed step under
**Warum?** and an **Erneut versuchen** button that removes the hint and starts
the answer for the same message again.

### Linux provisioning and container deployment

Node **>=22.22.0** is a prerequisite for Pages itself. Node must be supplied by the
operator from a trusted distribution. Pages cannot replace the runtime of
its own running process. npm must be available on the service PATH. Bubblewrap
and browser system libraries require a separate authorized host setup; the web
process never runs a host package manager or changes kernel/security policy.

`scripts/provision-agent-tools.sh` prints a fixed reviewed package plan by
default for Debian 12 and Ubuntu 24.04. Only an operator's explicit `--apply`
invocation in a privileged setup context installs these OS packages. Review it
before use. Unsupported distributions stop with a diagnosis and require their
own authorized OS provisioning. The script is never called from the UI. After
provisioning, run **Test functionality** as the ordinary Pages service account.
A binary alone does not establish working namespaces or browser libraries.

No Docker deployment was previously supplied by this repository. For a custom
container image, install these OS libraries at image build time (for example in
a supported Debian-based official Node image), then switch to a non-root runtime
user. Pin and verify the chosen base image digest in the deployment. Persist the
instance directory, including `tools/`, the main configuration, data, instance
secret and saved logins; preserve ownership and never copy credential directories
into the image. Mount workspaces separately from instance data. The runtime
container must support the existing unprivileged bubblewrap and browser
sandboxes; restricted environments produce a readiness refusal. No privileged
container, disabled seccomp profile or sandbox bypass is a supported repair.

On new installation, configure the instance and its CLI connections normally;
startup/preflight supplies approved managed packages. After restart, persisted
release pointers are checked and reused rather than installed globally. After a
Pages update, startup can apply newly reviewed registry targets; review these
changes before deployment and use controlled Update/Rollback when needed.
For read-only/offline hosts, provision compatible trusted system tools or populate
the instance's managed tools in an authorized connected staging environment and
verify health on the target. Missing npm, network access, write permissions,
external Claude ACP, system libraries or namespaces remain concrete operator
diagnoses. Cleanup uncertainty stays pinned by the existing ACP recovery journal
and blocks destructive maintenance until a later startup confirms cleanup.

## Single updates from the Tools tab

"Aktualisieren" in a tool's row starts exactly the update that row shows. It
covers Node.js, Python, OpenCode, Codex with Codex ACP, Claude Code with Claude
ACP and the Antigravity CLI. Bubblewrap, Playwright MCP and the browsers stay
on the version Pages or the host provides; their menu entry "Aktualisieren"
stays dimmed. When at least two rows offer an update, "Alle aktualisieren (n)"
starts each of them at once, one update per CLI/adapter pair, with the same
checked targets the rows show. Changes of operating system packages are not
part of this function.

**Sources.** Both the daily server-wide update search and the manual
"Updates suchen" action read only fixed official sources and install or
activate nothing. The last search timestamp and per-tool results survive
restarts in `tools/update-search.json`, and `tools/locks/update_search.lock`
prevents duplicate searches across restarts or concurrent manual searches. A
manual search counts as the search of the day. A kept result is read again
only when it names stable versions and an archive of the tool's own official
source; any other entry is left out until the next search reads it anew. A
failure of one source does not obscure results for other tools. While a tool's
installed version is unknown or confirmed missing, it is never reported as an
available update; external system installations stay labeled as external. A
missing tool offers "Installieren" instead, a missing runtime once a search
found its release:

| Tool                                                | Source                                                 | Target                                                                                       | Integrity proof                                              |
| --------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Codex, Codex ACP, Claude Code, Claude ACP, OpenCode | `registry.npmjs.org`                                   | newest stable release; a CLI stays in the range its adapter declares or at the reviewed pair | npm `dist.integrity`, compared with the installed lock entry |
| Antigravity CLI                                     | GitHub releases of the official project                | newest stable release                                                                        | SHA-256 `digest` of the release asset                        |
| Node.js                                             | `nodejs.org/dist` (`index.json`, `SHASUMS256.txt`)     | newest release of the reviewed major line 24 for `linux-x64` or `linux-arm64`                | SHA-256 from `SHASUMS256.txt` of the release                 |
| Python                                              | GitHub releases of `astral-sh/python-build-standalone` | newest `install_only` build of the reviewed line 3.14                                        | SHA-256 `digest` of the release asset                        |

Without a compatible, verifiable release the row shows why and the update
stays blocked; the active version remains in use.

**The row.** The Tools tab lists every tool in one card with the groups
coding agents, ACP adapters, runtime and sandbox, and browser and MCP. A row
shows the tool with its source (system installation or Pages-managed), the
version new sessions use, its status and, when an update is available, the
target version below the version with the button "Aktualisieren". Opening the
row shows the executable, the last check, the terminal entry, the active
processes, the fallback version and the connections; the menu "…" holds every
other action, and an action that does not fit the tool stays dimmed. An
external installation, such as the Node.js that runs Pages or
`/usr/bin/python3`, is never changed: an update installs a Pages generation
next to it, which only Pages-managed starts use. An update starts without a
confirmation; removing a managed installation and rolling back ask first.
Progress with the running step, the failed phase and "Erneut versuchen"
appear in the same row. The state is kept in `tools/operations/<tool>.json`,
so it survives a page reload and a restart; an update that was still running
when its process ended is shown as interrupted, with the same action as its
repetition.

**Binding the click.** The form sends the checked target it showed. The server
compares it with its current checked target of the combination; a changed
target answers `target_changed`, the row shows the new one and asks for a new
click. Only active system administrators in admin mode start an update or read
its state; a direct request without these rights is refused like the page.

**One update at a time.** A second click or a concurrent direct request for the
same combination is refused with `update_running` while an update runs. Across
Pages processes the lock file `tools/locks/<cli>.lock` decides; it names its
process by ID and start time, so a lock left by a crash no longer counts and
the next update replaces it. What a repeated update still has to do is decided
from the installed generations, for CLI and adapter together: a combination
already at its target is not activated a second time.

**Install, check, activate.** Each changed tool gets a new candidate
generation. An archive is downloaded and checked against the source's digest
before it is unpacked; a different content fails with `integrity_failed` and
nothing is activated. The check starts the concrete candidate: Node.js and
Python report their version and run a representative script (built-in
modules, a file in the check's `TMPDIR`, a digest; for Python in isolated mode
with `sqlite3`, `ssl` and `zlib`), OpenCode reports its version and answers an
ACP `initialize` through `opencode acp`, and an adapter answers ACP
`initialize` with the candidate CLI it will run with. Only after every check
passed is the combination published.

**Pairs switch together.** A CLI and its adapter share the pointer file
`tools/pairs/<cli>.json`, which names both generations and their previous ones.
Publishing replaces it in one rename, so a crash or an error before the rename
keeps the old checked pair and one after it the new one. A session start
resolves CLI and adapter and compares them with this file; when a switch
happened in between, it resolves them again, so it never starts one tool of
each. Rollback restores both previous generations in the same way.

**Runtimes for new starts.** A ready managed Node.js generation is the `node`
that new agent sessions, tool checks, native YOLO sessions (after the host's
own `PATH`) and plan scripts find on `PATH`; without one they keep the Node.js
that runs Pages. Plans and automations also offer the Pages-managed interpreter
profiles `pages-node` and `pages-python`, which start the concrete program of
the active generation. A run prepared before a switch keeps its generation, new
runs use the new one. Configured interpreter profiles with their own paths,
system paths, the Pages service process and separate remote runners are not
switched. A running session or script keeps the program it started; the
previous generation stays for rollback and is removed by maintenance only when
it is neither current nor previous and no session uses the tool.

## Automatic daily updates

The card "Automatische Updates" in **Settings → Tools** holds one switch and
one time for all Pages-managed tools. It is off by default and saves every
change at once. Only active system administrators in admin mode change or read
it. "Updates suchen", "Alle aktualisieren" and every single action work as
before while it is on.

**The daily run.** At the set time, in the server's time zone, the process that
also searches for releases waits for the tool inventory, searches again and
updates every managed tool with a newer checked release, one combination after
the other. External, disabled and missing tools stay as they are. An error in
one combination does not stop the others; its previous generation stays active
and the next attempt follows on the next day. A combination that another update
changes at that moment is skipped. Every update uses the same rights check,
lock, verification and re-binding as a click.

**Whose rights.** The run acts for the account that saved the setting last and
reads its rights again each time. It needs an active administrator account; the
admin mode is only required to change the setting, not for the run. When the
account is no active administrator any more, nothing is updated and the card
asks an administrator to turn the updates on again. Log events of these runs carry
`origin: automatic`.

**Missed times.** After a restart, Pages makes up for the latest missed time
once, however many days were missed. A time before the setting was saved does
not count, so changing the time to an earlier one starts nothing on the same
day; a later one still counts today. The date of a run is saved before it
starts, so neither a crash nor a clock change repeats it. An update whose
process ended in between is reported as interrupted.

**Waiting for agents.** When runs use a CLI or its adapter, only this
combination waits, and only for the runs that were active at that moment.
Agents that start later use the current generation and do not extend the wait.
Once the remembered runs ended, Pages switches the combination; runs in
progress keep the generation they started with. Runs count from every Pages
process: the leases of this process and the durable ACP reservations. A
reservation with an unconfirmed cleanup does not count, because nothing
announces its end. After a restart, Pages pins all tools for leftover
reservations and releases the pin as soon as recovery proved their end. Both
rows of a waiting combination show "Wartet auf Agent"; a click on
"Aktualisieren" or "Alle aktualisieren" starts it at once and ends the wait.
Switching the automatic updates off ends every wait.

**Kept state.** `tools/automatic-updates.json` holds the setting, the account
and time of the last change, the date of the last begun run, the waiting
updates with their remembered runs and the result of the last run. It is
replaced atomically with mode `0600`, and
`tools/locks/automatic_updates.lock` guards each change across processes. An
unreadable or invalid file counts as switched off.

## Native ACP resource scheduling

One instance-wide `AcpResourceScheduler` admits Codex (`codex-acp`),
Claude Code (`claude-agent-acp`) and native OpenCode (`opencode acp`). The existing DAG still determines which
steps are executable. ACP admission has a separate shared FIFO queue; queued
steps have no native ACP process and do not occupy the DAG's two non-ACP
execution slots. API work retains its existing request execution path.

Optional flat keys in the instance's `config.toml` (manual edits apply after restart):

```toml
maxConcurrentAcpSessions = 2  # 0–999; 0 = unlimited up to the absolute ceiling of 999
memoryAwareScheduling = true
minimumAvailableMemory = 2048 # MiB, Linux MemAvailable
queueDiscipline = "fifo"
```

`PAGES_MAX_CONCURRENT_ACP_SESSIONS`, `PAGES_ACP_MEMORY_AWARE` (`true`/`false`
or `1`/`0`) and `PAGES_ACP_MIN_AVAILABLE_MEMORY_MB` override the first three
settings. Invalid settings refuse startup. With memory checks enabled, a
missing measurement or RAM below the reserve blocks new starts. Waiters are
rechecked every second without another user action. The reserve is a start
threshold, not a prediction of a model's future consumption.

Without an explicit concurrency setting the default is **2**; an existing saved
value, including **1**, is preserved. In **Settings → System → ACP resources**,
an active administrator in admin mode can save a whole number from **0 to 999**.
The change is persisted to the instance configuration and applied to the shared
Pica/Agent Plans scheduler immediately. Raising the limit wakes eligible FIFO
waiters without resubmission; lowering it preserves every occupied lease and
waiter. **0** displays as **Unlimited (max. 999)** and keeps RAM, cleanup and
recovery checks active. The ceiling does not imply hardware capacity for 999
processes. When `PAGES_MAX_CONCURRENT_ACP_SESSIONS` controls admission, the card
shows that source and disables edits; direct form submissions are refused too.

Starting, running, paused-but-existing, idle and uncertain native sessions
all occupy capacity. A PostgreSQL lease is committed before the first start
operation and removed only after confirmed process-tree closeout. Group
continuation uses the original lease and native process. Paused waiters keep
their FIFO position among eligible requests; pausing never frees a live lease.
Cancelling a queued node removes it without starting its adapter. Node deadlines
include waiting time.

Pages never closes a native session because it is idle. A session ends with
its plan run or Pica job, on Stop, at shutdown, or when its process exits. Since
an idle session keeps its slot, a run that retains sessions needs a limit above
the sessions it keeps open at once; otherwise its next start waits for capacity
until someone stops a run or raises the limit. A
follow-up started by the adapter through steering is active work, so it remains
under the owning job deadline until Pages closes it or starts the next prompt.
When a process exits on its own, the run record receives the reason and closing
outcome; continuing that session fails with `plan_context_changed`, and Pages
does not silently start a replacement or replay accepted steps. A failed or
unconfirmed cleanup continues to occupy capacity, visibly.

At startup Pages cleans durable leases before admitting work, including a
crash between reservation and recording the process start. Existing run recovery
marks interrupted work failed and never retries it. Interrupted sessions from
before this journal existed are adopted from active runs and retained workspace
reservations, so an upgrade also accounts for their cleanup failures. Shutdown cancels waiters,
drains runs and closes native sessions; a run that the shutdown ends is
recorded as interrupted, not as stopped by its executor, so it can be resumed
after the restart. Cleanup uses the inherited
`PAGES_RUN_INSTANCE` tag, also for helpers outside the adapter's process group;
an unreadable process scan cannot prove absence. Unresponsive process exit
returns an unconfirmed closeout after bounded waits. Cleanup failures and
uncertain journal writes fail closed; retained leases are retried during the
next normal startup. While a request waits only because uncertain leases hold
the capacity, Pages checks them again at most once a minute by their own
instance tag and worker unit and releases each one whose processes are proven
gone; an unconfirmed lease keeps its capacity. There is no
force-release UI.

The shared **ACP resources** card in Settings → System
polls `/agent-api/resources` every five seconds while open and refreshes after
a confirmed limit change. It shows global occupied leases, the effective limit,
its source and the combined Pica/Agent Plans queue.
The endpoint rechecks an active personal administrator in admin mode on every
request and uses `no-store`. It shows occupied sessions, waiting reasons,
current available RAM, paused blockers and failed cleanup, and names each
credential leftover whose cleanup the last start could not confirm, with what
clears it. It exposes no prompts, workspace paths, credentials or native
conversation identifiers.

This scheduler uses the Pages runtime and PostgreSQL. The native resource
scheduler is independent of any future workflow orchestration.

## Limited worker units

Every ACP worker — the adapter, its CLI runner and every
helper they start — runs inside the bubblewrap namespace **and** in a
transient unit of the server account's systemd user manager, named
`pages-acp-<instance>-<random>.service` in `pages-acp.slice`. The unit is a
cgroup of its own with hard limits:

| Limit            | Value                            | Why                                                                 |
| ---------------- | -------------------------------- | ------------------------------------------------------------------- |
| `MemoryMax`      | infinity per worker              | shared slice budget: 10G; see [Worker memory](AgentWorkerMemory.md) |
| `MemorySwapMax`  | infinity per worker              | shared slice budget: 2G                                             |
| `OOMScoreAdjust` | 500                              | prefer workers under host memory pressure                           |
| `TasksMax`       | 512                              | processes and threads of the whole worker tree; measured ≤ 100      |
| `CPUQuota`       | 200 %                            | at most two of four cores                                           |
| `RuntimeMaxSec`  | node deadline + 120 s, else 24 h | a backstop if Pages itself hangs                                    |
| `OOMPolicy=kill` | —                                | an exceeded limit ends the whole worker, inside its cgroup only     |

Codex plan workers use an active-time deadline in their independent native owner
instead of the systemd wall-clock backstop, so a pause cannot expire the session. The configured deadline, or 24 hours by default, retains its remaining
budget. See [worker budgets](AgentWorkerMemory.md#unchanged).

The shared slice budget and OOM behavior are described in
[Worker memory](AgentWorkerMemory.md), the current authority for memory limits.
Worker failures remain visible as `acp_worker_limit`.
A worker whose output holds a line longer than 4 Mi characters, with or
without a line break, is ended the same way: the line and everything after it
are discarded, and the job fails with `acp_output_overflow` instead of
continuing on a truncated or oversized frame.
The other direction has the same 8 MiB limit: every ACP message
Pages sends is measured as the complete serialized JSON-RPC line, including
the instruction, the file labels, escapes and the Base64 of inline images.
The instruction and the complete file inventory come first; a file content is
inlined only while it fits completely, and every other file is marked as not
inline and reached through its verified original copy in the session. A
message whose instruction and inventory alone do not fit is never written and
fails with `acp_input_too_large`, which is not repeated automatically.
Values reach the worker through a 0600 environment file in
`<data>/worker-units/`, removed once the worker started, never through an
argument list. The manager's own variables — session bus, SSH and GPG agents,
runtime directory — are removed, and the namespace hides `/run/user/<uid>`,
so no socket of the account's service manager, desktop bus or SSH agent is
reachable from inside. Stop, timeout and cleanup signal the unit by its name,
which carries the session's random instance tag: ownership is the unit's
cgroup, never a process ID, and helpers that left the process group are
included.

Pica never starts without a unit (`acp_worker_unit_unavailable`, no model is
called). Plan nodes use the unit wherever the service manager provides one and
otherwise start as before, with one warning. The unit works the same whether
Pages runs as a system or as a user service, because the user manager starts
the process itself; the server account needs a running user manager
(`loginctl enable-linger <account>`), reached through `/run/user/<uid>/bus`.
`systemctl --user list-units 'pages-acp-*'` lists the live workers.

**Historical DuckDB diagnosis:** the following describes an older
release, not a repair for the current PostgreSQL server. When DuckDB reported
that a fatal error invalidated the open database, Pages
ends with exit code 1 (`database_invalidated`) instead of answering without a
usable database; the service manager starts it again and the startup recovery
records interrupted runs as resumable. Observed only after hard
kills of a test instance (`Failed to delete all rows from index` on
`chat_sessions`); rebuilding the affected index (`DROP INDEX … ; CREATE INDEX
…; CHECKPOINT;` with the server stopped) repaired the file.

## OpenCode plan nodes with a Console / Zen key

Pages manages the native OpenCode CLI (1.18.34 or a newer stable release that
passed the tool manager's checks) under the instance's `tools/` directory.
Create an active OpenCode connection or use **Settings → Agents → Tools →
Install**. No global npm installation or separate OpenCode ACP adapter is
needed. A compatible trusted system installation can be used; otherwise Pages
installs its reviewed version locally. The service needs Node
and npm from operator provisioning; a login shell's nvm setup alone does not
configure a systemd service.

Both OpenCode plan modes require Linux bubblewrap at `/usr/bin/bwrap` and working
unprivileged user namespaces for the service account. Install it through the
host's package manager (`apt install bubblewrap` on Debian/Ubuntu). A file-only
installation check does not prove that namespaces work: Pages performs its
existing isolated probe on an actual start. `PAGES_CLI_ISOLATION=required` also
makes isolation mandatory for the other CLI paths. Register an authorized
workspace, optionally narrow its roots with `PAGES_WORKSPACE_ROOTS`, and provide
the instance URL as for the other ACP runners.
OpenCode's native internal HTTP listener uses loopback, an ephemeral port and a
fresh process password. No fixed OpenCode server or IDE session is reused.

In **Settings → Agents**, create an **OpenCode** connection, select
**OpenCode Console / Zen (opencode)** in its key form and enter the key obtained
from OpenCode Console / Zen. No Codex or Claude login and no OpenRouter key is
required. For an OpenRouter key, explicitly select **OpenRouter (openrouter)**.
The destination is never guessed from a key's prefix. A provider change requires
explicitly saving that provider with its matching key; old model IDs remain
unchanged and must be reselected explicitly when they no longer match.

The inspected package identifies Zen as provider **`opencode`**, with native
API credentials shaped as `{"opencode":{"type":"api","key":"<redacted>"}}`;
OpenRouter uses the distinct `openrouter` entry. This is confirmed by the
installed binary and the versioned [native auth source](https://github.com/anomalyco/opencode/blob/v1.18.34/packages/opencode/src/auth/index.ts)
and [provider source](https://github.com/anomalyco/opencode/blob/v1.18.34/packages/opencode/src/provider/provider.ts).
New keys are stored in
`<data>/agents/<connection-id>/opencode/opencode/auth.pages.encrypted`, with
owner-only directories and file mode 0600. The existing `InstanceSecretCipher`
uses AES-256-GCM and binds the encrypted native JSON to the connection ID. Back
up the existing instance secret with the data; another instance cannot decrypt
this file. OpenCode receives the JSON only through `OPENCODE_AUTH_CONTENT` in
its isolated child environment, never through arguments or the prompt. Pages
does not require an `OPENCODE_API_KEY` in the service environment. Known runtime
keys, MCP tokens and the process password are redacted before run persistence.

Existing native `auth.json` files remain readable with their original provider;
they are not reinterpreted or automatically migrated. Replacing a key through
the form writes the encrypted file atomically and removes the old plaintext
file. Removing the connection or logging out removes both formats. The local
access check confirms version, decryption and credential structure; it does not
prove remote key validity or available credits. The existing explicit **model
test** makes a provider request and may incur usage. Merely opening Settings
starts neither a CLI nor a model request.

The connection loads `opencode models <configured-provider> --verbose`. Catalog
entries keep the complete provider-prefixed ID: `opencode/<model>` for Zen,
`openrouter/<vendor>/<model>` for OpenRouter. Models and reasoning variants come
from this native catalog; no OpenRouter catalog is used to validate a Zen key.
The catalog lists provider capabilities, not a promise of account entitlement or
balance. The ACP session must offer and confirm the exact saved model, variant
and managed mode before receiving the resolved `AGENT.md`, node instruction,
parameters and Pages contract. Undeclared or remaining parameter placeholders
refuse the node. A leading slash in the agent text is sent as part of a Pages
assignment, so it cannot turn the whole plan prompt into a native slash command.
Internal helper and subagent models are pinned to the same model and variant;
there is no alternate model or `opencode run` fallback for plan steps.

OpenCode offers exactly the saved modes **Read only / Nur Lesen** (`read_only`)
and **YOLO** (`yolo`). Missing run options mean Read only. A saved
`workspace_write` configuration stays unchanged and cannot start until someone
chooses a mode; it is never promoted to YOLO. Read only uses native deny rules
for edits, commands, delegation and other changing tools, plus a read-only
workspace mount. Its Pages credential offers only reading operations and the
server checks every call. YOLO enables all tools available in native ACP and
the complete Pages tool catalog authorized for the executor, without an extra
tool allowlist or user approval loop. Native explicit deny rules still apply;
Pages retains the explicit `*.env` and `*.env.*` read denials. Unexpected ACP
permission requests are refused in Read only and automatically approved in
YOLO only when an allow option exists. User/project OpenCode configuration,
external skills, default plugins, sharing and updates stay disabled or are
refused by the existing configuration guard. Pages installs no foreign plugin
or MCP server. Workspace, connection, project and Pages authorization boundaries
remain in force. Pica keeps its existing, narrower Pages-only profile.

The run records requested and confirmed model/variant, native mode, workspace,
effective permission rules, tool events, final answer, ACP session ID and process
closeout. OpenCode 1.18.34 reports the configured model selector, but no separate
provider-response model identity; `modelVerification` makes that limit explicit.
Its ACP registration path also lacks a verified model-free MCP readiness command;
Pages does not invent a connected status. Tool failures and acceptance remain
observable, and a real authorized Pages tool call is still part of manual
functional acceptance.

Native authentication failures, exhausted balance/quota, rate limits, unavailable
models, permission denial and generic ACP failures have distinct safe error
codes when OpenCode reports recognizable diagnostics. Unknown provider messages
remain a generic ACP failure without raw upstream text. Timeout and user stop
close the ACP channel and end only this task's tagged process group and helpers.
An uncertain cleanup keeps the native lease, connection mutation lock and
workspace reservation; retry occurs during normal startup recovery, with no
force-release UI. Other OpenCode/IDE sessions are never selected by name.
OpenCode nodes require a valid, completed `pages-report` and accepted business
progress as well as regular ACP completion and confirmed cleanup.

The validation inspects local version and release source and runs the static
Pages gates. It deliberately starts no server, model request or agent run and
adds no automated tests. Credentialed end-to-end behavior, account-specific
models, live MCP calls, cancellation and native tool effects remain for manual
functional acceptance.

## ACP adapters for the CLI runners

A Codex or Claude connection uses the instance-local CLI and ACP adapter
managed by **Settings → Agents → Tools**. Startup and native session preflight
install or repair missing dependencies; neither requires a global npm
installation. Compatible system tools under trusted system/Node installation
paths are used as they are and shown as externally managed.

| Runner      | Package                                 | Executable         | Pages accepts          |
| ----------- | --------------------------------------- | ------------------ | ---------------------- |
| Codex CLI   | `@agentclientprotocol/codex-acp`        | `codex-acp`        | stable 2.1.1 or later  |
| Claude Code | `@agentclientprotocol/claude-agent-acp` | `claude-agent-acp` | stable 0.90.0 or later |

Both adapters can be installed as managed tools. An existing external Claude
adapter on the service `PATH` keeps working and is never changed by Pages;
**Install managed** creates Pages' own checked installation, which new
sessions then use.

The adapter packages a Claude CLI binary of its own, which Pages never uses:
it always points the adapter at the managed or host `claude` CLI
(`CLAUDE_CODE_EXECUTABLE`), so the sign-in, the version and the catalog the
other Pages checks use are the ones the node runs with. Previews are refused.
A session pins the exact adapter version of the generation the tool manager
verified.

## Updates, re-binding and rollback of agent tools

**Settings → Tools** runs one administrative flow for Claude Code,
Codex, Antigravity (`agy`) and OpenCode with their adapters. CLI and adapter
have their own rows, versions and generations.

1. **Search for updates** reads only release metadata of the fixed official
   sources: the npm registry (`registry.npmjs.org`) for the npm packages and the
   GitHub releases of `google-antigravity/antigravity-cli` for `agy`. It
   installs and activates nothing. Each row shows the version new sessions
   use and, below it, the target version of an available update or a failed
   search (_check failed_, _source unreachable_, _incompatible_); the bar
   above the card names the time of the last search. A network error never
   reads as current. Pre-releases and releases below the minimum version are
   incompatible.
2. **Update** installs the target as a separate candidate generation and
   checks it without a model call: the started binary's version, the ACP or
   MCP handshake, and for an adapter the handshake with the CLI generation it
   will run with. When an adapter declares a range for its CLI package, as
   codex-acp does for `@openai/codex`, the CLI target is the newest stable
   release inside that range. Only a combination whose every check passed is
   activated, CLI first; otherwise the candidates are discarded and the
   previous generations stay active. npm installations must match the
   registry's `dist.integrity`; the `agy` archive must match the SHA-256 digest
   of its GitHub release asset, and only its one program is extracted.
3. **Re-bind** runs after an install, update or rollback and on request. It
   keeps each connection, its isolated sign-in, its plan assignments and its
   rights, runs the model-free access check with the new generation and then
   refreshes the catalog. A provider that asks for a new sign-in is shown as
   such; no credential is removed. Saved models and reasoning levels are never
   changed: one the new catalog lacks is named as no longer available. A
   failed, empty or incomplete listing keeps the last valid catalog, marked as
   outdated with its reason.
4. **Roll back** restores the retained previous generations of CLI and
   adapter after checking them together, and re-binds the connections.

Each action is checked for an active administrator on the server, takes only
fixed tool IDs and actions, and is serialized per CLI/adapter pair. The page
shows the running phase, the failed phase with its reason and the action that
repeats it; a repeated update reads the actual installation first and never
activates the same generation twice. Running sessions keep the generation
they started with; generations are pruned only while no session uses the
tool. Updates act on this Pages host only.

Newer CLI or adapter releases do not by themselves make new models
available: the catalog depends on the account and the provider. Remote runners
keep their own tool installation and are not changed by this page.

What Pages sets for a session, and nothing else:

- **Codex:** `CODEX_PATH` (the Codex CLI of the connection), `CODEX_CONFIG`
  (sign-in method, provider, shell and web switches of the mode),
  `INITIAL_AGENT_MODE`. The mode (`read-only`, `agent-full-access` or
  `permission-profile:pica` for sandboxed Pica),
  the model and the effort are confirmed before the prompt.
- **Claude Code:** `CLAUDE_CODE_EXECUTABLE`, the automatic model fallback and the
  remap of retired model names switched off, auto memory off; `session/new`
  carries the Claude options (`settingSources: []`, `strictMcpConfig`, the
  tool allowlist of Read only). The mode `default` or `bypassPermissions`, the
  model and the effort are confirmed before the prompt; the model the adapter
  reports with its first usage update must equal the stored one.

The former standalone ACP smoke command has been removed with the previous
test infrastructure. There is currently no replacement provider-validation
command; see the [restart inventory](TestCiRemoval.md). Production agent
execution and the step-bound plan bridge remain available.

The server keeps a bearer only as a SHA-256 hash in `agent_plan_bridge_grants`,
next to the step credential sealed with a key that only the bearer yields.
An agent session runs in its own unit and survives a restart of the API
process, so after a deploy its next bridge call opens the stored grant and
passes the same checks as before: the run runs, a step of the session's
instance is `running`, the grant has not expired and the step credential is
neither revoked nor expired. The row ends with the step and goes with its
credential.

YOLO runs natively on the host and needs no
[bubblewrap](https://github.com/containers/bubblewrap): the readiness check
asks for it only for "Lesend" sessions and for the browser. YOLO needs a
working user service manager instead, because only its transient unit owns
the processes of a native session; without it the start is refused with
`acp_worker_unit_unavailable`. "Lesend" uses the read-only namespace where
bubblewrap works. Managed Pica Codex runs the adapter in a worker unit and
uses Codex to isolate sandboxed commands. Other Pica sessions, OpenCode and
Antigravity refuse
"Lesend" without it (`cli_isolation_unavailable`). Pages probes again a
minute after a failed probe, so installing either needs no restart. See
[Access modes](AgentPlanRunner.md#access-modes-lesend-and-yolo).

Git credential helpers are prepared through the same credential service for
local ACP and managed runner sessions. Before launch their files become
read-only (0400), and their directory becomes read-only and searchable (0500).
The server briefly restores directory write access for its ownership marker
and for cleanup after process closeout. Native YOLO adds no mount wrapper.
These file modes prevent accidental overwrites; a process of the same Linux
account can deliberately change them. Repository and reference grants are
therefore checked by the Git bridge on the server for every transfer.

Shared run notes have been removed. Plan runs do not create notes
directories, step files or pause markers and do not add notes instructions or
filesystem access. Existing `{{@run.notes}}` occurrences in agent templates or
node instructions are reported as unsupported; their text is never replaced
or silently edited. Remove or revise them explicitly before starting a run.

Old directories under `~/.pages/temp/<planId>/<runId>/`, their contents and
sibling `<runId>.paused` markers remain untouched. Pages no longer cleans them
up automatically. Any later deletion requires separate operator approval.
Prompt and final-answer archiving keeps its existing behavior.

| Run record or error                                                   | Cause and remedy                                                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent_tool_not_ready`                                                | The run events name a tool and concrete readiness cause; inspect Settings → Agents → Tools.                                                                  |
| `plan_acp_adapter_missing`, `plan_claude_acp_adapter_missing`         | Check the managed Codex installation, or the externally provisioned Claude ACP adapter.                                                                      |
| `plan_acp_adapter_unsupported`, `plan_claude_acp_adapter_unsupported` | The run record names the installed adapter and the verified range.                                                                                           |
| `acp_worker_unit_unavailable`                                         | The user service manager of the server account starts no transient unit; YOLO cannot own its processes. Enable lingering or the user manager.                |
| `agent_native_host_unavailable`                                       | The login shell of the account did not answer with a PATH, or the account is root. Check the login shell.                                                    |
| `agent_access_mode_required`                                          | An earlier access value (`workspace`, `workspace_write`) is stored. Choose Lesend or YOLO.                                                                   |
| `plan_permission_mode_unenforceable`                                  | The adapter did not offer or confirm the mode, for Claude Code for example a managed setting that disables `bypassPermissions`, or a server running as root. |
| `plan_model_unavailable`, `plan_reasoning_unsupported`                | The runner does not offer the stored model or effort. Choose another in the agent.                                                                           |
| `codex_permission_mode_required`, `claude_permission_mode_required`   | An agent saved with the earlier write mode needs a chosen mode.                                                                                              |
