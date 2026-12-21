# Google Antigravity ACP

Pages runs the official ACP entry point of the Antigravity CLI, `agy acp`. It
replaces the earlier separate `agy_acp_server.par` adapter. Pages accepts a
stable CLI release from **1.5.9** on whose `initialize` answer names
`Antigravity ACP Server` with protocol version 1. The managed Linux x64/arm64
installation comes from the official GitHub release of
`google-antigravity/antigravity-cli`; Pages checks the SHA-256 digest of the
release asset before it extracts the `antigravity` program as `agy` into one
immutable tool generation. Installation, updates and rollback use Settings →
Agents → Tools; a running session keeps its pinned generation. Pages sets
`AGY_CLI_DISABLE_AUTO_UPDATE=1`, so a managed generation never replaces itself.

Every start names the connection's own context:
`agy acp --gemini-dir=<connection>/config --app-data-dir=antigravity-acp
--disable-telemetry`. The client identity stays `pages`; Pages does not pose as
another application. The CLI keeps its sign-in in
`<connection>/config/antigravity-acp/antigravity-oauth-token`. A sign-in of the
earlier adapter (`acp_token.json`) is not read by `agy acp`: such a connection
shows that a new sign-in is required, and the old file is kept.

Sources: [Antigravity CLI releases](https://github.com/google-antigravity/antigravity-cli/releases),
[changelog](https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md).
The CLI's protocol implementation defines the selectors and OAuth callback
contract described below.

## Connections and authentication

Add Google Antigravity under the existing local/CLI connections. Each connection
has its own Gemini and application folder, separate from the service user's
personal CLI state. The `oauth-personal` ACP method opens Google's
authorization page and owns an HTTP callback on `127.0.0.1` with a random port.
The earlier adapter used exactly this flow: an RFC 8252 loopback redirect with
PKCE (S256) and `state`, one request, 300 seconds, without a device code, a
hosted HTTPS callback or a pasted Google password. `agy acp` offers the same
`oauth-personal` method; Pages keeps the flow below and refuses a sign-in that
does not present such an authorization URL.

Pages presents the protected URL through the existing login polling resource,
only to the administrator who started that login. The user signs in and gives
consent in Google's own page on any device. A browser on the execution host
reaches the loopback callback directly. A browser on another device, such as
a phone using Pages over HTTPS, lands on `http://127.0.0.1:<port>/?state=…`,
which does not load there; the user pastes that address into Settings. Pages
accepts it once, only from the login's owner and only with exactly the port
and `state` of that login's authorization URL, and only for a PKCE URL. It then
sends the unchanged query to `127.0.0.1:<port>` on the server, which is the
redirect URI Google already validated, like a one-request tunnel. Pages does
not rewrite the redirect URI, choose another target, follow redirects or
redeem the code: the adapter checks `state` and exchanges the code with its
own verifier. Neither the address nor the code is logged or returned.

Each login writes into a fresh staging context (`<connection>/login`). Only
after the CLI succeeded and a model-free status check confirmed the staged
account does Pages move `settings.json` and `antigravity-oauth-token` into the
connection context, by rename, and check that context again. A failed,
cancelled or expired attempt removes the staging context; the connection's
previous account stays valid and keeps its signed-in state. Pages ends the
session after 300 seconds, before the adapter closes its listener.
Antigravity's metadata and login probes require Linux bubblewrap with an owned
PID namespace. Once the namespace supervisor exits, its descendants are gone;
Pages does not inspect other processes' environments for those probes. Plan
sessions already require that same namespace boundary.

A confirmed
Antigravity plan closeout stores the namespace evidence with its session so a
later plan check can rely on the destroyed namespace. Older and unconfirmed
sessions do not acquire that evidence retroactively.

An operator can bind one existing dedicated context in place by setting both
`PAGES_ANTIGRAVITY_CONNECTION_ID` to that persisted connection's UUID and
`PAGES_ANTIGRAVITY_CONTEXT_ROOT` to its absolute context directory. The latter
must contain private `home`, `gemini`, `config` and `work` directories. Pages
checks directory ownership, permissions and every ancestor without following
symlinks; a group- or world-writable ancestor is refused. It never copies the
token store. Login, logout and removal of the bound context are not performed
by Pages, and the path is an operator setting rather than client input. Remove
the binding settings to return the connection to its normal managed context.

A terminal `agy` login is not proof of an ACP login: the official adapter owns a
separate auth context. An auth check opens a model-free ACP session in the actual
connection context; a missing token never starts an interactive login. Re-login,
cancellation, expiry and logout apply to that connection alone. Logout requires
the adapter's advertised ACP capability. Pages stores account metadata rather
than provider tokens in DuckDB.

## Models, permissions and lifecycle

The catalog reads ACP model **selectors** and each model's `thought_level`
choices; `agy acp` offers that select after a model is chosen and refuses the
name `thinking_level` as an unknown option. A model without that select has no
effort levels. Model family IDs may differ from both CLI names and concrete
variant IDs. Every model the connection's ACP picker offers is listed, whatever its
family (Gemini, Claude, GPT-OSS or an orchestrator); Pages keeps no list of
model names or IDs. A model whose selector Pages cannot accept or whose
selection the adapter refuses is left out with its selector and reason in the
server log (`antigravity.catalog.model_skipped`); the other models are stored.
A listing may take up to 90 seconds, because it selects every offered model
once. The models a terminal `agy models` lists belong to the terminal's own
sign-in and CLI version and prove nothing about a connection: its catalog is
what `agy acp` offers in the connection's context with the managed CLI
generation. Pages requires membership and exact confirmation of `model`, the requested
`thought_level`, and `mode` before sending a prompt. It does not guess a Flash
alias, choose another model or accept a silently remapped effort.

Read-only plans use the adapter's `default` mode and name an allowlist of
file-reading and web tools, under the names of the earlier and the current
releases (`view_file`, `read_file`), and the dispatcher `call_mcp_tool`
through which the model calls a Pages tool it receives on demand. `agy acp`
1.5.9 still offers the model its `run_command` tool, so shell, writes, browser
and delegation are excluded by the permission decision, not by the allowlist.
Every unexpected permission request is denied. After a refusal `agy acp` ends
the turn with `end_turn` and no answer; the Pages host and the runner then fail
the node with `plan_runner_permission_denied`, which stops the plan for a
person instead of retrying it as an infrastructure failure. In `default` mode
`agy acp` asks before every call of an MCP tool, so a read-only node approves
the calls of its own Pages tools, recognized by the title
`Run mcp_pages_<tool>`, and the reads of their schemas: a read whose every
path lies directly in `<connection>/config/antigravity-acp/mcp/pages/`. The CLI
turns a call through `call_mcp_tool` into the same MCP step as a direct call
(`CallMcpToolConverter` in the binary of 1.5.30); a live check that its
permission request carries the same title is still open. Any other read
outside the workspace is refused and stops the node, also the read of an image
elsewhere on the host. Reads inside the workspace ask for no approval, so a
file a read-only node is to look at belongs in its workspace; a live check
with an image there is still open. YOLO requires the explicit Pages YOLO
choice. `agy acp` offers the modes `default`, `accept-edits` and `plan` and
refuses `yolo` as an unknown mode, so a YOLO session also runs in `default`
and Pages answers every permission request of that session itself. Local plans
require the existing namespace isolation in both modes. Global MCP, hooks and unreviewed settings are
refused; project hook files are also refused because they can execute outside
the tool permission path.

Pages offers the tools of a plan
step as an HTTP MCP server (`/api/v1/plan-bridge`) with a step-bound token, so no
separate process is started. Shared ACP launch contracts accept HTTP/SSE entries only when the actual
handshake advertises their transport. `agy acp` advertises no `mcpCapabilities`
at all, yet it connects to an HTTP server named in `session/new` and calls its
tools, so the Antigravity driver declares HTTP itself; stdio and SSE stay
unclaimed. Tokens travel through protocol input or
a process environment, never the process argument list.

`agy acp` offers no task list tool and sends no ACP `plan` update. A plan node
with Pages tools keeps its own work list in the `plan` field of
`update_step_progress`, which the read-only profile approves like every Pages
tool; a session without Pages tools gets no work list rules. A closing
`pages-report` text does not replace that list: with Pages tools bound, the
assessment after the turn keeps the missing list open and sends the turn back
to the same session, as `report_step_result` refuses `done` without it.

`agy acp` 1.5.26 and later load the tools of a client MCP server on demand.
The system prompt names every tool of the server, under `Eager:` the tools
declared to the model and under `Lazy:` the others. The CLI writes the schema
of each tool to `<app data>/mcp/<server>/<tool>.json`; the model reads it and
calls the tool through the native tool `call_mcp_tool` (arguments
`ServerName`, `ToolName` and `Arguments`), whose description tells it to read
the schema file first. The CLI's changelog names three ways to declare tools
up front: `_meta.antigravity.eagerMcpServers` and
`_meta.antigravity.forceAllToolsEager` in `session/new`, and
`_meta: {"antigravity/alwaysLoad": true}` on a tool of a `tools/list` answer
(since 1.3.3). Declared tools share a customization budget of the CLI with its
rules, skills and subagents; a tool beyond that budget is dropped for the
whole session. A model that never looks at the tools on demand never calls
`update_step_progress` and runs its whole turn without a work list.

Pages used to send `eagerMcpServers: ["pages"]`, which the binary of 1.5.30
reads, so `agy acp` declared every Pages tool and dropped what exceeded the
budget. A plan run with full access and agy 1.5.30 on 18.12.2026 declared 85
of the 158 tools of its plan bridge. Each of the 155 tools of the full
catalog lay in `antigravity-acp/mcp/pages/` with exactly the content Pages
lists, so Pages filtered nothing; twelve files are larger only because the CLI
writes `<`, `>` and `&` as `\u00xx` escapes. The declared tools were exactly
the smallest ones: every schema file up to 1,141 bytes, about 61 KB together.
Every tool from 1,146 bytes on was missing, among them `update_step_progress`,
`report_step_result`, `save_ticket_work`, `set_ticket_status`,
`search_tickets` and `read_plan`, so the agent reported both reporting tools
as missing although they carried `antigravity/alwaysLoad`. A read-only run of
the same plan kept them: its `read` catalog holds 72 tools with about 71 KB,
and only the four largest (`plan_structured_import`, `read_plan`,
`search_tickets`, `plan_wiki_import`) were dropped. A chat session of an agent
employee at 03:03 that day declared 96 Pica tools. It lacked the conversation
tools (`chat_lesen`, `nachricht_senden`, `rueckfrage`, `verlauf_*`,
`lagebuch_*`, `rezept`, the task tools), the attachment and media tools
(`anhang_lesen`, `anhaenge_suchen`, `bilder_erzeugen`, `audio_erzeugen`,
`video_erzeugen`) and the large plan, automation and administrator tools. Size
alone does not explain that list, because `chat_lesen` (665 bytes) was missing
while larger tools were declared; whether the catalog that session listed
lacked some of those tools is not recorded.

Pages therefore never sends `eagerMcpServers`, neither from the Pages host nor
from the remote runner, and marks only the tools an agent needs before it
looks anything up:

- The plan bridge marks the tools the run contract and the swarm rules name
  (`planStepTools` in `AgentPlanSessionAccess.ts`): the ticket, work and
  checklist tools, `set_ticket_status`, `update_step_progress`,
  `report_step_result` and the swarm tools; 5 tools with 6 KB in a `read`
  step, 9 tools with 13 KB in a `full` step. The HTTP bridge, the managed
  runner and the remote runner list their tools through that one function, so
  the key reaches `agy acp` through the stdio relay of the runner as well.
- Pica's bridge marks the conversation tools of the chat group and the two
  attachment tools (`mcpTool` in `PicaBridge.ts`): `chat_lesen`,
  `nachricht_senden`, `rueckfrage`, `verlauf_durchsuchen`, `verlauf_lesen`,
  `lagebuch_merken`, `lagebuch_suchen`, `lagebuch_lesen`, `memory_search`,
  `read_conversation_context`, `chats_list`, `chat_read`, `chat_send`,
  `chat_file_create`, `rezept`, `anhaenge_suchen` and `anhang_lesen`; 17 tools
  with 14 KB when every group of the agent is on.

A plan step runs through the runner of its execution host, on "Dieser Server"
through the local runner, and a runner keeps the worker script of its
installed release. The worker without `eagerMcpServers` first shipped without
a new runner release, so an installed runner 1.25.4 kept its earlier script
and still asked for every Pages tool up front. A plan run with full access on
20.12.2026 therefore declared 85 Pages tools under `Eager:` and none under
`Lazy:`, beside 17 native tools without `call_mcp_tool`, and lacked
`update_step_progress` and `report_step_result` again. Chat sessions of the
same connection and CLI on that day, which the Pages host starts itself,
declared 6 or 17 tools and kept 133 or 140 on demand. Both routes name the
server in `session/new`; the request of the old worker differed only in
`eagerMcpServers`. Runner **1.25.5** carries the worker without it, and Pages
refuses an Antigravity step on an earlier runner with
`antigravity_runner_update_required` instead of running it without its
reporting tools. The system prompt of a session, with its `Eager:` and `Lazy:`
lists, lies in the CLI's conversation store
(`antigravity-acp/conversations/<session id>.db`, table `gen_metadata`), so a
later reading can prove what a session declared. A plan run on a runner 1.25.5
that calls both reporting tools is still to be shown.

Every other tool stays on demand: the prompt names it, its schema lies in the
folder of the server and `call_mcp_tool` calls it. A catalog of several
hundred kilobytes (155 plan tools with 355 KB, 215 Pica tools of an
administrator with 407 KB) therefore loses no tool, and the marked tools stay
far below the 61 KB the plan run above declared up front. Other MCP clients
ignore the key. A model that calls a tool on demand with arguments Pages
refuses gets, over the MCP route of Pica's bridge, the refusal
`INVALID_ARGUMENTS` together with the tool's input schema
(`details.inputSchema`), so a session that cannot open the schema file can
call again; the journal keeps the plain refusal. A tool on demand returns up
to 10 KB of result directly (changelog of 1.4.7); a larger result is
shortened, and the CLI keeps the full output in a file of the conversation
(`full output saved to` in the binary; the conversations on the host hold such
files as `<app data>/brain/<session>/.system_generated/steps/<n>/output.txt`).
A read-only node that tries to read the rest there is refused like any read
outside its workspace; that case has not been observed yet.

`agy acp` keeps one schema folder per connection and server name, and every
session start rewrites it with the catalog of that session. After a chat
session started at 10:16 on 20.12.2026, `antigravity-acp/mcp/pages/` held
exactly the 139 tools of that session (6 declared, 133 on demand), all written
in the same second. Seven tools on demand of a chat with a larger catalog that
had started two minutes earlier (`bilder_erzeugen`, `audio_erzeugen`,
`video_erzeugen` and the task tools) had no file any more, and of the 85
tools the plan session of 10:13 declared only the eight names both catalogs
share were left. Sessions of one connection therefore replace each other's
schema files, chat and plan alike, because both name their server `pages`. The
tools marked with `antigravity/alwaysLoad` are declared and need no file, so
the tools of the run contract are not affected. A tool on demand whose file is missing can still be
called through `call_mcp_tool`; only Pica's bridge answers invalid arguments
with the input schema. Separate folders need a server name of their own per
session, which changes the tool names the model sees (`mcp_<server>_<tool>`)
and the titles of its permission requests; that has not been tried with a real
session and is not implemented.

The key alone did not make every marked tool callable. In a ticket node with
Gemini 4 Neon on 24.11.2026 the agent called `read_ticket` and
`read_ticket_checklist` (and `read_ticket_work`, whose call failed), but
reported that it had no declaration of `update_step_progress` and
`report_step_result`; the step failed after three returns of the missing work
list. The three tools it called take string arguments without an `enum`, while
`update_step_progress`, `report_step_result` and `save_ticket_work` each held
an `enum` without a `type`. Whether the other marked tools without an `enum`
(`set_ticket_status` and the checklist writes) were callable is not recorded.
A Gemini function declaration accepts `enum` only on a property of type
`string`, so a tool with an untyped `enum` cannot be declared to a Gemini
model. The tools the run contract and the
swarm rules name therefore state `type: "string"` on every choice
(`stringChoice` in `definition/AgentTools/ToolDefinition.ts`); the values Pages
accepts are unchanged. Other tools of the on-demand catalog still hold untyped
choices. The comparison is a reading of the `tools/list` answer against the
calls of that run; a call of both tools by a real `agy acp` session after the
change is still to be shown.

The version of a managed generation names the release it was installed from;
the binary decides what runs. A generation folder named 1.5.9 was found to
hold a binary that reports 1.5.11 (`agy --version`, and `agentInfo.version` in
`initialize`), written in place on 18.11.2026, although every start of Pages
sets `AGY_CLI_DISABLE_AUTO_UPDATE=1`. Evidence of an Antigravity run names the
version that `initialize` reports, not the folder. The embedded changelog of
1.5.10 changes nothing in plan reporting, tool naming or permission titles;
1.5.11 adds no entry to it.

Plan turns, streaming, continuation, targeted session resume, deadlines,
instance-wide leases and confirmed process cleanup use the shared ACP engine.
Unconfirmed cleanup retains the connection lock.

`run_command` takes the model's own `WaitMsBeforeAsync` and
`NotificationTimeoutSeconds`. A command that outlasts that wait runs on in the
background: its tool call stays `in_progress`, and the model may end the prompt
with `end_turn` and a message that it waits. `agy acp` reports the end later,
outside any prompt, as a `completed` or `failed` update of the same tool call
with the exit code in `rawOutput.exit_code`, and then wakes the model on its
own. At the notification timeout it also wakes the model while the command
still runs, without an update of the tool call. `session/cancel` and
`session/close` end a background command, which is then reported as `failed`
without an exit code; a refused command is reported as `failed` at once.

Pages used to end the turn at that `end_turn`. The plan then judged a step
whose command still ran, found no closing report and failed it, and the
closeout ended the command together with the session. A plan turn now waits
after `end_turn` until no command of the terminal tool runs on. It then
continues the same native session with a note that names each command and its
exit code, and the turn ends only with the answer to that note; the closing
report is checked after it, so success is never judged before the observed
end. A command that ended just before the prompt's answer, with no activity of
the agent after its end, counts as well. The session events record
`turn waits for … background command(s)`, `tool <command> completed exit <code>`
and `turn continues after … background command(s) ended`; the server log
records `acp.background_command.waiting` and `acp.background_command.ended`
with status, exit code and the number still running. Stop and the node's
deadline end the wait at once; the turn ends as cancelled or timed out, and the
PID namespace ends the command. A turn with a refused request does not wait.
During the wait no prompt runs, so a person's input is refused as inactive.
Pica chats keep ending their turn at `end_turn`. The remote runner's own
Antigravity worker is not changed by this. ACP usage is kept as reported;
unreported prices remain unknown. Delegated work of a YOLO session in another
native conversation has not been measured.

The model selectors carry no context window, so the catalog states none.
`agy acp` names the window itself in every `usage_update` (`size`, 1,048,576
for Gemini 4 Hydrogen) together with the current occupancy (`used`). Its only
report before the prompt (`used` 0) arrives before the model is confirmed and
is not attributed to the attempt, so the console reads "unknown" until the
first report of the prompt. The token counts of the prompt response are the
sum of the model calls of that prompt, not of the native session, and stay
separate from the occupancy. Their input leaves out the cache reads, and
`totalTokens` is input + cache reads + output; `usage_update` names no `cost`.
While a prompt runs, Pages reads the finished model calls from the CLI's own
conversation store of that session
(`antigravity-acp/conversations/<session id>.db`, table `gen_metadata`) every
second and shows their sum as the turn's live count; the prompt response
replaces it. A local plan session reads the store in the Pages host, a runner
job in the process that started `agy acp`. The CLI writes a call's row just
after the call's `usage_update`, so a reading at that update alone would
always miss the latest call.
The measurement is described under "Session usage of an Antigravity attempt"
in [the session notes](../../service/agents/sessions/PageAgentCliSessions.md).

A separate mathematical OpenRouter comparison covers captured ACP usage, with
explicit gaps and subscription charges kept separate. The plan terminal shows
the attempt's counts in the block "Verbrauch" and an estimate in the row
"Kosten", in the account's display currency with two decimals; without an
estimate the row reads "–" and its hint names the reason. While a prompt runs
the estimate covers the counts reported so far and its hint names it a partial
estimate. The reduced implementation, targeted tests and deferred
live/historical-price evidence are documented in
[the accounting handoff](../../../docs/PAGE-368.md).

The earlier adapter 1.4.4 reported its own failures (exhausted quota, failed MCP load,
execution error, lost connection) as ordinary agent text and still ends the
turn with `end_turn`. Pages recognizes those fixed wordings, which belong to the
pinned adapter version, and fails the node instead of storing the text as a
model answer. A quota report also carries the reset instant when the adapter
names it, so the plan retry policy can wait. A clean Google API message without
fixed wording cannot be told from model text; it is covered by the model-free
auth check and by the model, effort and mode that are selected and confirmed
before every first and every later prompt.

## Quota query

The Agents page shows one quota card per Antigravity connection a person may
use. Pages reads it with the sign-in of the connection, never with the
sign-in of a terminal. The ACP sessions of the managed CLI announce no `usage`
command, and an unannounced command would reach the model as a prompt, so
Pages does not ask through ACP. It runs the CLI's read-only print-mode command
`agy --print /usage --output-format json`, which answers from the account's
quota without an agent turn. Print mode has no `--gemini-dir` or
`--app-data-dir`; it reads `$HOME/.gemini/antigravity-cli`. The command
therefore runs in the namespace isolation with a private, empty file system
over the connection's `HOME`, in which the connection's `antigravity-acp`
folder is mounted as `.gemini/antigravity-cli`. It uses and refreshes exactly
the sign-in of the ACP sessions; the global `config` folder stays in the
private file system, so the managed ACP configuration is never written.

Pages accepts only an envelope with `status` `SUCCESS`, `command.name`
`usage` and `num_turns` `0`, and reads the groups from `command.data`;
`response` holds only the tab-separated text version. A sign-in prompt of the
CLI ends the command at once and the card reads "Not signed in", as it does
for a connection without a sign-in. Any other failure reads "Query failed"
and is logged as `antigravity.usage.failed` with its step (`configuration`,
`command` or `answer`) and code, an unexpected envelope also as
`antigravity.usage.unexpected_answer` with exit code, status, command name and
turn count; the reported text is never logged, because it can name the
account. A connection with a running session is not queried, so a running
answer finishes undisturbed.

The answer lists groups of models in the order of the source, each with
windows that carry `window`, `remaining_fraction` and `reset_time`. Pages
shows the five-hour and the seven-day window of each group, the reported rest
unchanged and the reset in the viewer's local time. A group with a single
window, such as one model with a quota of its own, shows only that window. An
answer without groups is a successful empty answer and reads "No windows
reported". The answer names no plan, so the card shows none. The last
successful answer is stored per connection and stays visible, greyed, with
its time after a failed query.

## Pica

Pica may use this provider (product release of 08.11.2026). A Pica session
runs in the shared ACP engine with the same model, `thought_level` and `mode`
confirmation as a plan, inside the namespace isolation, and only in "Nur
Lesen"; an agent stored with YOLO is refused, never narrowed. Its only native
tool is the dispatcher `call_mcp_tool` (`enabledTools: ["call_mcp_tool"]`),
through which the model calls the tools it receives on demand; without it,
`agy acp` 1.5.26 and later would reach none of them. The session's one MCP
server is Pica's bridge (`/api/v1/pica-bridge`), which answers MCP with a
credential of the job. That credential lists the Pica catalog and calls a tool
only through the binding of the running turn, so between turns every call is
refused, and each call is authorized again by Pages for the person, the
conversation and the turn, like the calls of the other Pica runners. The
credential travels in the `session/new` input, is masked in recorded output
and ends with the job. An agent employee with full access runs its
conversation in the YOLO profile of a plan node instead, with every native
tool inside the bubblewrap isolation, and Pica's bridge carries the Pages
tools of the agent's account.

Pica's bridge offers every runner the same catalog: `createPicaTools` builds
it without regard to the provider, with administrator tools only for an
administrator, and the MCP listing names every tool of that catalog in its
order. With every tool group of an agent employee on, the catalog holds 161
tools for a member and 215 for an administrator. Antigravity declares the 17
conversation and attachment tools up front and reaches the others on demand,
as described above.

`anhang_lesen` writes the images, pictures of documents and stills of videos
of an attachment into the job's working folder when the model of the round
sees images, and names the files in `bilder`. Over the MCP route the result
also carries up to four of them in PNG, JPEG or WebP, each up to 8,000,000
base64 characters, as MCP image content after its text, because a session in
"Nur Lesen" has no tool that opens a file. The image data never reaches the
text of the result or the job journal, and the native route of the other
runners keeps the files only. With full access the model may open the file
with `read_file` as well.

A deviation from a Claude agent with the same rights has one of these reasons:

- Administrator tools are listed only to an administrator, for every
  provider; an agent employee without that right rightly lacks them.
- A plan step reaches the plan bridge with its own catalog (`read_ticket`), a
  chat reaches Pica's bridge (`tickets_read`), for every provider.
- Antigravity declares only the marked tools to the model; it names the others
  in its prompt and calls them through `call_mcp_tool`. In "Nur Lesen" the
  model cannot open their schema files, so a call with arguments Pages refuses
  returns the tool's input schema.
- The CLI's own monitor `agy_tool_safety` refused calls of Pages tools with
  `unsupported_tool` in the CLI logs from 18.11. to 02.12.2026 and in none
  since 03.12.2026; Pages has no influence on it, and it was not reproduced.

In adapter 1.4.4 the lazy MCP dispatcher's server and tool metadata come from
the tool-call argument envelope, so neither that metadata nor the display
title proves that a permission request belongs to Pages; the same holds for
`call_mcp_tool` of 1.5.26 and later. Pica's profile therefore approves a
request only because nothing but the bridge is reachable, and still refuses
every request whose kind belongs to a native tool (`edit`, `delete`, `move`,
`execute`, `fetch`, `switch_mode`). Read-only plans keep denying such
requests. A live check with a real model and an existing sign-in is part of
the acceptance and is not claimed by this description: an agent employee in a
group chat that opens an image attachment with `anhang_lesen` and calls
`tickets_read`, `chat_lesen` and `nachricht_senden`, and a plan step with full
access that calls `update_step_progress` and `report_step_result`.

## Remote execution

Runner **1.14.0** adds Antigravity inventory and the native ACP worker. The
runner starts the same official entry point as Pages, `agy acp` from a stable
Antigravity CLI **1.5.9** or later, with the connection's Gemini folder,
`--app-data-dir=antigravity-acp`, `--disable-telemetry` and
`AGY_CLI_DISABLE_AUTO_UPDATE=1`. It checks the same sign-in file and the same
configuration rules as Pages; the earlier `agy_acp_server.par` adapter is no
longer started. A local runner finds the managed `agy` generation first on its
search path, also for a native YOLO job. Its worker
(`scripts/runner/antigravity.mjs`) starts a session like Pages: without
`eagerMcpServers`, with the same reading allowlist in a read-only job, and
with the same approvals of Pages tool calls and of reads directly in
`<context>/antigravity-acp/mcp/pages/`. That worker ships with runner
**1.25.5**; the script of an earlier release still asks for every Pages tool
up front, so Pages refuses an Antigravity job on such a runner with
`antigravity_runner_update_required` until it is updated. Its dedicated
context defaults to `$PAGES_RUNNER_CLI_HOME/.pages-antigravity` (the runner user's
home when that setting is absent); an explicit absolute
`PAGES_RUNNER_ANTIGRAVITY_HOME` may select another dedicated context. No local
Pages credentials are transferred or private CLI token files copied.

For an operator-managed existing context on the runner host,
`PAGES_RUNNER_ANTIGRAVITY_CONTEXT_ROOT` binds the private `home`, `gemini`,
`config` and `work` directories in place. The runner checks their ownership and
permissions and refuses symlinks or writable ancestors. This setting is local
to the runner process and is never supplied by a plan or a Pages client.
Before entering a user namespace, the runner records the device, inode and mode
of each trusted host ancestor. It compares these identities again inside the
worker, where a root-owned host ancestor may appear with the overflow UID.

New local CLI and script runs and new remote runner jobs use owned PID
namespaces. Their supervisor identities are recorded before a job is released;
the runner keeps its host-side identity outside the job's mount view. Cleanup
records a protected pre-spawn intent before creating the worker; an interrupted
intent or a result without protected ownership evidence retains the reservation.
Only a protected record that the worker was never started can confirm a queued
cancellation without a supervisor.
Cleanup
of an older record without a verifiable boundary remains unconfirmed and keeps
its reservation. A PID, environment tag or process ancestry alone does not prove
that detached children ended. Operators must resolve those legacy records rather
than treating them as clean.

A host must be able to create a bubblewrap PID namespace. The runner proves
this before it admits a job and refuses the job with `cli_isolation_unavailable`
otherwise, without creating a worker; the setup script installs `bubblewrap`,
`curl` and `unzip` and reports whether the namespace works.

The runner rechecks authentication, adapter compatibility, inventory revision,
model and effort at execution time. Pages refuses an older runner, including a
downgrade with retained inventory, without local fallback. Existing job-bound
Pages bridges, result receipts, history, cancellation and process supervision
remain in use. Remote Pica is not introduced.

## Implementation and evidence handoff (15.11.2026)

This handoff follows Igor's reduced completion scope of 15.11.2026. The existing
production implementation is reused unchanged. The source review and targeted
tests below did not establish a production defect requiring a speculative
provider-specific control path. This is not a live-provider acceptance or a
claim that the original universal reliability requirements have been met.

### Implementation reused

| Behavior                   | Existing implementation and meaning                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start and model selection  | `AntigravityAcpDriver.ts` supplies the official adapter profile, exact model and `thought_level` selectors, native-tool policy and step-bound Pages bridge. `AcpSession.ts` verifies the handshake and confirms configuration before prompting. No model is hardcoded in the runtime.                                                                                                                                 |
| Assigned TODOs             | `backend/service/agents/AgentPlanStepProgressService.ts` initializes ticket criteria and instruction checkboxes before dispatch, stores `update_step_progress` immediately, and retains completed work only within the matching iteration and ticket scope. Ticket completion uses the revision-protected checklist service.                                                                                          |
| Structured agent TODOs     | `AcpSession.ts` forwards ACP updates to `backend/service/agents/sessions/AgentSessionRecorder.ts`. The recorder journals structured `plan` entries; `backend/database/repositories/agent/AgentSessionRepository.ts` projects them into `agent_plan_agent_todos`. `backend/service/agents/AgentPlanAgentTodoService.ts` looks up each node/loop iteration by its attempt ID. Free text is never inferred to be a TODO. |
| Run panel                  | `backend/service/agents/AgentPlanRunReader.ts` combines authorized checklist observations, explicit progress and agent TODOs. `app/components/agents/plans/plan-agent-todo-model.ts` combines those lists for the counter and visible TODOs. `use-plan-poll.ts` polls active runs at a nominal two-second interval while the tab is visible; that interval does not establish a two-second end-to-end guarantee.      |
| Pause and continue         | `backend/service/agents/AgentPlanRunCommands.ts` journals `pausing`, gates waiting steps and aborts starts that have not dispatched. Already dispatched work is allowed to settle before `paused`. Resume requires a persisted pause boundary and no active controllers, adopts the continuation and schedules pending work. It does not immediately freeze a running provider prompt.                                |
| Stop                       | The same command service journals the stop before aborting owned executions. `AcpSession.ts` and `backend/agents/cli/CliSessionCloseout.ts` finish the session and check cleanup. Unconfirmed cleanup retains reservations; the mocked tests below cannot establish that real descendants were removed.                                                                                                               |
| Authorization and controls | `backend/service/agents/AgentPlanService.ts`, `AgentPlanControlService.ts` and `AgentPlanControl.ts` enforce current plan rights, run ownership/administrator access and durable action availability for every provider. The frontend consumes these server-derived controls.                                                                                                                                         |

### Targeted evidence in this change

The following evidence describes an earlier revision. The named test files and
frontend configuration were removed; the commands are historical, not current
instructions or evidence for this checkout.

The ACP test adapter now identifies its Antigravity flavor as
`antigravity-acp 1.4.4` by default instead of incorrectly presenting the Codex
identity (`tests/backend/backend/agents/acp/fake-acp-adapter.ts`). The existing
`acp-lifecycle.unit.test.ts` matrix now includes Antigravity: 13 additional
synthetic cases cover protocol closeout, uncertain cleanup, cancellation,
deadlines, crash classification, missing login/MCP, stop reasons and progress.
Crash expectations preserve the intentional Antigravity rule that raw stderr
does not enter the session history; the Codex/Claude expectations remain.

`acp-harness.ts` exposes the activity observer. One additional case in
`group-continuation.unit.test.ts` proves that Antigravity's structured plan
reports its active TODO before the prompt ends, excluding completed/pending
entries from the active titles. Existing cases also confirm model/low effort
selection again on the next turn and detect adapter-reported MCP failure.
These are scripted ACP sessions with an in-memory adapter, not Gemini calls.

Executed locally on 15.11.2026, with coverage explicitly disabled:

```sh
NODE_ENV=test pnpm exec vitest run --config vitest.backend.config.ts --coverage.enabled=false \
  tests/backend/backend/agents/acp/antigravity-contract.unit.test.ts \
  tests/backend/backend/agents/acp/acp-lifecycle.unit.test.ts \
  tests/backend/backend/agents/acp/group-continuation.unit.test.ts \
  tests/backend/backend/service/agents/page358-todos.unit.test.ts \
  tests/backend/backend/service/agents/agent-plan-service-control.unit.test.ts \
  tests/backend/backend/service/agents/page174-branching-pause.unit.test.ts

pnpm exec vitest run --config vitest.backend.config.ts --coverage.enabled=false \
  tests/backend/backend/service/agents/page84-run-checkpoints.unit.test.ts \
  -t 'preserves live pause/resume semantics|an explicit stop'

NODE_ENV=test pnpm exec vitest run --config vitest.frontend.config.ts --coverage.enabled=false \
  tests/frontend/app/components/agents/plans/page358-todo-count.unit.test.tsx \
  tests/frontend/app/components/agents/plans/use-plan-control.unit.test.ts
```

| Selection                     | Result and scope of proof                                                                                                                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Six Backend files             | **88 passed**. Antigravity registration/lifecycle/continuation plus shared TODO initialization, ticket writes, iteration separation, completion retention, authorization and branching pause behavior. Shared tests do not represent an Antigravity provider run. |
| Two selected checkpoint cases | **2 passed, 6 intentionally unselected**. Pause waits for dispatched work, resume preserves its result without replay and rejects a competing resume; Stop cancels successors and prevents in-place resume. Execution and persistence boundaries are stubbed.     |
| Two Frontend files            | **7 passed**. Combined TODO counts/marks update on rerender; the control hook uses polled server state and requests refresh. No real browser, API or database was exercised.                                                                                      |

The first six-file Backend run was 87/88 because its shared crash assertion
expected raw stderr for Antigravity. That assertion was corrected to verify
the existing privacy behavior; the final six-file run passed 88/88. The first
Frontend invocation inherited production mode and failed all seven cases at
`React.act is not a function`; the explicit `NODE_ENV=test` rerun passed 7/7
without changing application code or test infrastructure.

### Known limits and explicitly deferred evidence

- Pause is a scheduling boundary, so a slow or hung dispatched prompt can keep
  the run in `pausing`. Immediate provider suspension and a fixed pause deadline
  are not implemented or claimed by this handoff.
- Continuing an open native session is distinct from resuming after adapter or
  server exit. Native recovery depends on advertised capabilities and retained
  evidence. The documented remote Antigravity path offers no native resume
  (`backend/service/agents/PlanRetries.md`); after observed tool activity a new
  session is not silently substituted. Universal restart/session preservation
  is not established.
- Native TODO projection is bounded to 40 entries and 200 characters per entry.
  A failed TODO projection is logged after the journal commits and does not fail
  that append (`AgentSessionRepository.keepAgentTodos`); the run panel can then
  retain an older list. No recovery or latency guarantee for that case is added.
- Explicitly **deferred, not passed**: live `gemini-4-hydrogen` with reasoning
  `low`, a two-second live-panel guarantee, fixed Pause/Stop time guarantees,
  complete real-process and state acceptance, repeated pause/continue cycles,
  restarts, and UI/MCP/database agreement for every state. No new provider run,
  disposable instance or live credential/data access was used for that handoff.
- Token and cost accounting is described in the accounting handoff. No additional production defect
  was reproduced within this source review and mocked-test scope; that is not
  evidence that none exists in a live provider environment.
- Lint, Check, typecheck, formatting checks, build, full suites and coverage:
  **an die Abschluss-QA übergeben**; none was executed for this handoff.

Implementation and targeted ACP checks are evidenced by the implementation map,
the four changed ACP test files and the actual targeted results above. Explicit
limits and deferred cases are documented in this section. Reproducible commands
and workspace artifacts remain subject to business acceptance by the reviewer.
