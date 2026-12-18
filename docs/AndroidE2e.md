# Android end-to-end instance

The Android end-to-end run of Pages and the Pica Mobile app needs a throwaway
Pages instance. It is built from a chosen commit, has its own PostgreSQL
server, its own data directory and fixed test data, answers no request with a
real provider, and is removed completely at the end. The app connects to it
like to any other Pages instance: over the Mobile WebSocket and over the HTTP
file routes behind the local entrance.

There are two ways to start it:

- `pnpm run test:e2e:instance` is the start the Pica Mobile runner calls. It
  follows the runner's contract `e2e-instance.v1`: settings in `PICA_E2E_*`
  variables, a descriptor file when the instance is ready, a control endpoint
  and a stop file. See [Start for the Pica Mobile runner](#start-for-the-pica-mobile-runner).
- `pnpm run android-e2e <command>` starts and inspects an instance by hand.

The native app is maintained in its own project. This tool belongs to Pages
and adds no app code and no app dependency.

## Commands

```text
pnpm run test:e2e:instance        (settings in PICA_E2E_* variables, see below)
pnpm run android-e2e run          [--commit <rev>] [--listen-address <ip>] [--output <dir>]
                                  [--work-directory <dir>] [--log-level <level>] [--suite <name>]
                                  [--rebuild]
pnpm run android-e2e instance     (the same as test:e2e:instance)
pnpm run android-e2e ready        [--run-directory <dir>]
pnpm run android-e2e credentials  [--run-directory <dir>]
pnpm run android-e2e report       [--run-directory <dir>] [--output <dir>]
pnpm run android-e2e stop         [--run-directory <dir>]
pnpm run android-e2e cleanup      [--run-directory <dir>] [--force]
```

| Command       | What it does                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `run`         | Builds the commit, starts the instance, waits until it is ready and keeps it running until `SIGINT`, `SIGTERM` or `stop`.        |
| `instance`    | Runs the instance of the tree it is called in for the Pica Mobile runner: descriptor, control endpoint, stop file.               |
| `ready`       | Checks a running instance from the outside; exit code `0` only when every check of the readiness probe passed.                   |
| `credentials` | Prints the user names and passwords of the test accounts as JSON. Besides the descriptor, it is the only place passwords appear. |
| `report`      | Writes the report of a running instance without stopping it.                                                                     |
| `stop`        | Asks the owner of a run to stop, waits until it has cleaned up and points to the report.                                         |
| `cleanup`     | Ends the processes of a run whose owner was killed and removes its folder. A run with a living owner needs `--force`.            |

`--suite <name>` seeds the instance for one suite of the Pica Mobile runner;
without it the data of every suite is seeded (see [Plans](#test-data)).

Exit codes: `0` success, `1` a check failed, `2` setup or cleanup failed, `3`
interrupted, `64` wrong usage.

`run` prints one line when the instance is ready and a harness can read it:

```text
E2E_READY {"runId":"…","runDirectory":"…","reportDirectory":"…","commit":"<sha>","commitSubject":"…",
           "endpoints":{"api":"…","mobileSocket":"ws://127.0.0.1:<port>/pica-mobile","mobileGateway":"…","ingress":"…"},
           "accounts":["e2e-admin","e2e-anna","e2e-ben","e2e-wechsel"]}
```

The ports are free ports picked per run. With `--listen-address 0.0.0.0` the
instance is reachable from an emulator or a device; the printed addresses then
name the loopback interface, and the app uses the address of the host (the
emulator reaches the host as `10.0.2.2`) with the same ports.

## Start for the Pica Mobile runner

The runner exports the chosen Pages commit with `git archive`, runs
`pnpm install --frozen-lockfile` in the exported tree and then
`pnpm run test:e2e:instance`, once per suite, in a process group of its own.
The command takes its settings from the environment; every path is absolute.

| Variable                | Meaning                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PICA_E2E_DESCRIPTOR`   | Required. The file the descriptor is written to when the instance is ready.                                                                        |
| `PICA_E2E_STOP_FILE`    | When this file appears, the instance stops.                                                                                                        |
| `PICA_E2E_ROOT`         | The private folder for everything the run creates: the run below `runs/`, the report in `report/`. Without it, `~/.pages/tmp/android-e2e` is used. |
| `PICA_E2E_PAGES_COMMIT` | The full commit of the tree. An exported tree has no `.git` and needs it; a checkout must be clean and at this commit. It becomes `pagesCommit`.   |
| `PICA_E2E_PAGES_REPO`   | The checkout the tree was exported from. It names the subject of the commit in the report.                                                         |
| `PICA_E2E_DATASET`      | When given, it must be `pica-e2e`, the only dataset the instance seeds.                                                                            |
| `PICA_E2E_SUITE`        | The suite the instance is started for. It decides which seed runs start.                                                                           |

The tree builds itself on the first start (`scripts/build.mjs`). The marker
`build/android-e2e-build.json`, written last, names the commit, so the next
start of the same tree reuses the build and an interrupted build is never
taken for a finished one. Then the steps of `run` follow: database, test data,
instance and readiness probe. Only when every check of the probe passed, the
control endpoint starts and the descriptor is written: private to the account
(`0600`), first under a temporary name and then renamed, so it never appears
half written. `E2E_READY {"contract":"e2e-instance.v1",…}` on standard output
announces it as well.

The descriptor holds the passwords and the control token. It is removed when
the instance stops.

```json
{
  "schema": 1,
  "contract": "e2e-instance.v1",
  "ready": true,
  "pagesCommit": "<40 hex>",
  "dataset": { "name": "pica-e2e", "version": 1 },
  "suite": "usage",
  "lifecycle": "stop-file",
  "mobile": { "host": "127.0.0.1", "port": 39011 },
  "ingress": { "port": 38961 },
  "accounts": {
    "admin": { "username": "e2e-admin", "password": "…" },
    "userA": { "username": "e2e-anna", "password": "…" },
    "userB": { "username": "e2e-ben", "password": "…" },
    "userChange": { "username": "e2e-wechsel", "password": "…" }
  },
  "control": { "url": "http://127.0.0.1:33905", "token": "…" },
  "report": "<PICA_E2E_ROOT>/report"
}
```

`mobile` is the Mobile WebSocket (`ws://<host>:<port>/pica-mobile`) and
`ingress` the local entrance in front of the HTTP file routes and the static
app. The instance listens on loopback; the runner's proxy forwards the
emulator to it.

**Stop.** `"lifecycle": "stop-file"` tells the runner to create
`PICA_E2E_STOP_FILE` instead of signalling. The instance then closes the
control endpoint, removes the descriptor, stops its processes in reverse
order and PostgreSQL, writes the report and removes the run folder. It ends
with exit code `0` when all of that was clean. `SIGTERM` and `SIGINT` lead to
the same cleanup, and so does the end of a process of the instance. When the
whole process group is signalled at once, PostgreSQL receives the signal
itself and stops before the instance stops it: nothing is left behind, but the
report names the problem and pnpm ends with `143`. The stop file avoids that.

Exit codes of the command: `0` the instance ran and was removed cleanly, `2`
the start, the hand-over or the cleanup failed, `3` a signal ended the start,
`64` the environment does not fulfil the contract.

### Control endpoint

The endpoint listens on loopback and answers only requests that carry
`Authorization: Bearer <token>` of the descriptor; others get `401`.
`GET /control/actions` answers `{ "actions": [ … ] }`. `POST /control` with
`{ "action": "…", "params": { … } }` answers `{ "ok": true, "result": … }` or
`{ "ok": false, "code": "…" }`. Actions run one after another. The log names
each action and its outcome, never its parameters or its result.

| Action                           | Parameters → result                                                                    | Effect                                                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `instance.restart`               | `{}` → `{}`                                                                            | Stops the API and starts it again on the same ports. The Mobile WebSocket goes down with it and answers again when the API is healthy.                     |
| `account.completePasswordChange` | `{ role }` → `{ password }`                                                            | Gives the account a new random password the way a change in the web does, clears "must be changed" and ends its sessions.                                  |
| `plan.setRunStatus`              | `{ plan, status: "failed" \| "cancelled", account }` → `{}`                            | Stops the newest run of the account on the plan (identifier or name) and, for `failed`, stores it as failed.                                               |
| `plan.listRuns`                  | `{ planId, owner? }` → `[{ id, status, owner }]`                                       | The runs of the plan, oldest first, with the status as the app names it and the owner as role.                                                             |
| `usage.setProvider`              | `{ connectionId, mode: "ok" \| "fail" \| "slow", remainingPercent?, delayMs? }` → `{}` | How the quota simulation answers the next queries of the AI account: with figures, with a failure, or late.                                                |
| `usage.revokeAccess`             | `{ connectionId, account }` → `{}`                                                     | Withdraws the share of the AI account from the account. A card shared with everyone becomes one shared with every other account.                           |
| `time.advance`                   | `{ milliseconds }` (at most 60000) → `{ advancedMs }`                                  | Waits in real time. The instance has no simulated clock; the 15 seconds between two quota queries of a card pass for real.                                 |
| `agent.scenario`                 | `{ scenario }` → `{}`                                                                  | The scenario of the agent simulation for the next answers, such as `ok`, `slow` or `failed`.                                                               |
| `chat.webSession`                | `{ account, sessionId? }` → `{ id, messages: [{ role, text }] }` or `null`             | What the web chat of Pages loads for the account: the named session, or the one used last.                                                                 |
| `chat.mentionRecipients`         | `{ conversationId, textContains, inCode }` → `{ recipients: [username] }`              | Whom Pages stored as mentioned in the newest message with the text, inside (`inCode: true`) or outside a code block. `message_not_found` when none has it. |
| `media.expireAttachment`         | `{ attachmentId }` → `{}`                                                              | Lets a conversation attachment expire now and drops its thumbnail.                                                                                         |
| `notification.syntheticEvent`    | `{ account, resource: "plan", permitted }` → `{ eventId, planName }`                   | Stores a notification event the way the outbox does: for the newest own run of the account, or for a run of a plan the account may not see.                |

`dataset.reset` is not offered: the runner starts a fresh instance for every
suite.

## What a run does

1. **Commit.** `run` resolves `--commit` (default `HEAD`) to a full hash and
   exports the source with `git archive`, so exactly the committed files are
   built; uncommitted changes of the checkout never reach the instance, and
   the report says whether the checkout had any. The chosen commit must have
   the same database migrations as the checkout that runs the tool, because
   the test data is written with the code of that checkout. `instance` runs
   the tree it is called in, which is the export of the runner (see above).
2. **Build.** `run` installs the dependencies
   (`corepack pnpm install --frozen-lockfile --prefer-offline`) and runs
   `scripts/build.mjs` in the exported copy. A finished build is cached per
   commit below the work directory and reused by the next run; `--rebuild`
   discards it. A build counts only with its marker, which is written last, so
   an interrupted build is never taken for a finished one.
3. **Database.** A PostgreSQL 18 server is initialized below the run folder
   with the programs of `/usr/lib/postgresql/18/bin`. It listens on a free
   loopback port, needs a password for every login and is removed with the
   run. The database `pages_android_e2e` belongs to a role without superuser
   rights, like `databaseUrl` of a real installation. The migrations of the
   checkout are applied.
4. **Test data.** The fixed data described below is written.
5. **Instance.** The API (`server.mjs`) and the local entrance
   (`pages-ingress.mjs`) start as separate processes with a configuration
   that has the setup finished, so no wizard and no one-time link exist. The
   entrance serves the static app, forwards the API and the Mobile file
   routes (`--mobile-files`).
6. **Readiness.** The seed runs are started and the probe described below
   checks the instance. Only when every check passed, the instance is ready.
7. **End.** The processes stop in reverse order, PostgreSQL stops, the cleaned
   logs and the report are written, and the run folder is removed. This
   happens for a normal end, a failed start and an interrupt alike.

## Isolation

- Every run lives in its own folder `runs/run-<id>` below the work directory:
  `~/.pages/tmp/android-e2e` (`--work-directory` moves it), or
  `PICA_E2E_ROOT` for the Pica Mobile runner. The folder holds `HOME` of the
  instance, its configuration (`home/.pages/config.toml`), its data directory
  (`home/.pages/data`), the PostgreSQL cluster, the logs, the temporary files,
  the steering files of the simulations and the plan workspace. Folders and
  files are private to the account that runs the tool.
- The plan runtime binds unix sockets below the data directory, and such a
  path is limited to about 100 characters. When the run path is longer, the
  configuration names the data directory through a short link
  `pages-e2e-<id>` in the private runtime directory of the account
  (`$XDG_RUNTIME_DIR`, else `/run/user/<uid>`). The link points to
  `home/.pages`, so the data directory itself stays a real directory, and it
  is removed with the run. Without such a runtime directory the tool refuses a
  long path before it starts anything and names `--work-directory` as the
  remedy.
- The processes get a complete environment of their own. Only `PATH` comes
  from the caller; no provider key, token or Pages setting of the caller
  reaches the instance. `HOME`, `TMPDIR` and the data folders lie in the run
  folder, so no file reaches a real account. The server runs in the time zone
  `Europe/Berlin` of the test data.
- Git and the build run with the login environment of the operator without
  any `PAGES_` variable.
- The instance never contacts the live installation, and the tool changes no
  live service, no live data and no credential.

## Accounts and shares

The accounts are those of the dataset `pica-e2e` version 1 of the Pica Mobile
runner (`scripts/e2e/dataset.mjs` there). The passwords are random per run and
exist only in the private `credentials.json` of the run folder, in the
descriptor and in the output of the `credentials` command. They appear in no
report, no cleaned log and no state file.

| Account       | Role in the dataset | Person      | Role and department                                                                         | Sees                                                                                                                                                  |
| ------------- | ------------------- | ----------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e-admin`   | `admin`             | E2E Admin   | Administrator                                                                               | every project (also _E2E Projekt Verborgen_), plan, quota card with the OpenRouter credit, calendar entry and its conversations                       |
| `e2e-anna`    | `userA`             | E2E Anna    | Role _E2E Mitarbeiter_ (may write), department _E2E Entwicklung_, member of _E2E Plan-Team_ | _E2E Projekt Sichtbar_, the six shared plans, the Claude and the OpenRouter card, three calendar entries, the group, the chats with Ben and the agent |
| `e2e-ben`     | `userB`             | E2E Ben     | as E2E Anna                                                                                 | as E2E Anna, but no Claude card and no agent chat; the direct chat is the one with Anna                                                               |
| `e2e-wechsel` | `userChange`        | E2E Wechsel | as E2E Anna, password marked "must be changed"                                              | nothing until the password changed in Pages; the app is refused with `password_change_required`                                                       |

E2E Anna and E2E Ben have profile pictures in two different colours. The agent
employee _E2E Agent_ (`e2e-agent`) runs on the simulated model and cannot sign
in.

## Test data

Every identifier and every text is fixed and every time is an offset from the
moment of seeding, so two runs of the same commit produce the same data and
the runner can name what it expects. Names, ticket keys, plan and connection
identifiers follow the dataset of the runner; a change here needs a new
dataset version there. The data describes no real person, project or
customer.

- **Projects and tickets.** _E2E Projekt Sichtbar_ (key `E2E`, department _E2E
  Entwicklung_; administrator, Anna and Ben are members) and _E2E Projekt
  Verborgen_ (key `EPV`, only the administrator). E2E Anna has the open tickets
  `E2E-101` _Release-Notizen schreiben_ and `E2E-102` _Testlauf auswerten_ in
  this order, `E2E-103` in review and a finished one. `E2E-210` to `E2E-212`
  are the tickets of the stack of _E2E Plan Frisch_; only `E2E-211`
  _Mondphasen prüfen_ is found by "Mond". The project of the plans has a link
  to a repository that does not exist; it holds no token and synchronizes only
  by hand, so Pages never contacts GitHub. Pages offers a workspace, and so
  runs a plan in it, only for a project with such a link.
- **Plans.** Every agent step names the simulated model, which refuses its
  session, so no plan reaches a provider. A writing step needs the write
  reservation of the workspace first. The seed runs, started over the Mobile
  WebSocket before the probe, use that:

  | Plan                                      | Shared with                           | Seed run                                                                                                                                           |
  | ----------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
  | _E2E Plan Arbeitsbereich_                 | nobody (administrator only)           | the administrator's run fails at its writing step and keeps the reservation                                                                        |
  | _E2E Plan Lauf_ (`e2e-plan-running`)      | _E2E Entwicklung_ and _E2E Plan-Team_ | Anna's run waits for the workspace and keeps running                                                                                               |
  | _E2E Plan Blockiert_ (`e2e-plan-blocked`) | the same                              | Anna's reading step is refused at once; the app shows the run as blocked                                                                           |
  | _E2E Plan Fehler_ (`e2e-plan-failed`)     | the same                              | Anna's run is stopped while it waits and stored as failed                                                                                          |
  | _E2E Plan Team_ (`e2e-plan-team`)         | the same                              | Ben's run waits and keeps running; Anna may only look at it                                                                                        |
  | _E2E Plan Frisch_ (`e2e-plan-fresh`)      | the same                              | none: it never ran; its stack holds `E2E-210` and `E2E-212`                                                                                        |
  | _E2E Plan Steuerung_ (`e2e-plan-control`) | the same                              | Anna's run waits and keeps running, only for the suite `plans` or without a suite, so the dashboard of the other suites counts one running own run |

- **Quota.** Two AI accounts: _E2E Claude_ (`e2e-claude`, Claude Code, shared
  with the administrator and E2E Anna) and _E2E OpenRouter_
  (`e2e-openrouter`, shared with everyone; only the administrator sees the
  account credit). The stored Claude reading has 48.5 % of the 5-hour window
  and 21 % of the 7-day window used, and a measured pace that leaves 40.5 %
  at the reset. Pages sends the forecast unrounded and shows it for 30
  minutes after the measurement. OpenRouter keeps its readings in memory, so
  its card has figures after the first query. Every query goes to the quota
  simulation (below).
- **Chat.** Pica is switched on. The administrator has a finished exchange
  with a text file, E2E Anna one about her day. The stored history and the
  file are served; **a new message to Pica is refused** (`server_unavailable`),
  because Pica answers over a provider session that a simulated instance does
  not have.
- **Conversations.** The group _E2E Gruppe_ of the administrator, Anna and
  Ben with a picture, the direct chat of Anna and Ben, and Anna's direct chat
  with _E2E Agent_, whose answers come from the agent simulation. Anna has not
  read the last message of the group and of the chat with Ben: two unread
  chats. A direct chat is named after the other member.
- **Media.** The chat file and the picture of the group, stored the way the
  application stores attachments, below the data directory.
- **Calendar.** _E2E Planungsrunde_ (a project meeting Anna is invited to),
  _E2E Standup_ (a weekly series Monday to Friday for the plan group), _E2E
  Release-Fenster_ (an all-day entry of _E2E Projekt Sichtbar_) and _E2E Nur
  Administrator_ (private). No title equals one the runner creates.
- **Notifications.** See the next section.

## Simulated providers

`NODE_ENV=development` and these switches are set for every process of the
instance. Pages honors each of them only outside production.

| Variable                               | Effect                                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `PAGES_AGENT_SIMULATION=1`             | The simulated agent answers where a model would; every other model request is refused.                                   |
| `PAGES_AGENT_SIMULATION_SCENARIO_FILE` | The file `simulation/agent-scenario` of the run; `agent.scenario` writes it and the simulation reads it on every answer. |
| `PAGES_QUOTA_SIMULATION=1`             | Quota queries of Claude and OpenRouter answer from the quota simulation instead of the provider.                         |
| `PAGES_QUOTA_SIMULATION_FILE`          | The file `simulation/quota.json` of the run; `usage.setProvider` writes a rule per AI account, read on every query.      |
| `PAGES_STT_SIMULATION=1`               | Speech recognition is simulated.                                                                                         |
| `PAGES_TTS_SIMULATION=1`               | Speech synthesis is simulated.                                                                                           |
| `PAGES_PUSH_SIMULATION=1`              | Push notifications are printed as `[pages] Simulated push: {…}` instead of sent to FCM, without token.                   |
| `PAGES_GOOGLE_DRIVE_SIMULATION=1`      | Google Drive is an in-memory drive.                                                                                      |

The quota simulation takes the place of the provider inside the quota probes,
so sharing, the interval between queries, timeouts, storage and the status of
the cards stay those of Pages. Without a rule a query answers with fixed
figures; `fail` answers with a provider failure, and `slow` answers after the
delay unless Pages gives the query up first. An OpenRouter key names its
simulated connection, and any other key is refused.

While the agent simulation is on, plan steps run on the simulated execution,
which refuses everything that is no simulation, instead of on the runner
boundary, which would reach a real provider for a stored connection.

**Notifications.** For each seed run the account first registers a synthetic
device (`notification_register` with a synthetic token, preview `details`).
The runs then produce the events of the plan notifications, and the push
simulation prints what it would hand over to FCM, for example the failed run
of _E2E Plan Arbeitsbereich_. They are in the cleaned `api.log` of the report.
`notification.syntheticEvent` stores further events on request.

Two things still happen in the instance that are no provider call but are not
silent either:

- Like every Pages instance, it checks the CLI tools installed on the machine
  (version and protocol handshake). It has no login, sends no prompt, and
  `HOME` is the run folder.
- It reads the public OpenRouter price list once at start, without a key. When
  the machine is offline, the failure is only logged.

## Readiness probe

`run` and `instance` check the instance before they report ready; `ready`
repeats the checks at any time. The probe uses only the public contract of the
Mobile gateway.

- API health, the entrance forwarding `/health`, the entrance serving the
  static app, and the gateway answering a plain request with `426`.
- Unauthenticated uploads through the entrance and at the gateway answer `401`.
- The administrator's OpenRouter card reports key figures and account credit
  from the quota simulation, and E2E Wechsel is refused until the password is
  changed.
- For the administrator, E2E Anna and E2E Ben: sign-in over the WebSocket, the
  announced extensions (`dashboard.v1`, `plans.v1`, `chat.v1`,
  `conversations.v1`, `calendar.v1`, `notifications.v1`, and `usage.v1` when
  the commit is the one of the checkout), `ping`, and the dashboard, plans,
  quota cards (with the forecast 40.5), calendar, conversations and Pica
  history. Each check fails when a seeded name is missing and also when a name
  appears that the account must not see, so a wrong share is as visible as a
  missing part.
- A chat attachment uploaded, downloaded and deleted through the entrance for
  each account, and for the administrator the seeded text file and picture
  downloaded through the entrance.
- The seed runs: each ends as intended (see [Plans](#test-data)).

The quota check is skipped when the commit is not the one of the checkout and
does not announce `usage.v1`.

## Report and logs

`run` writes the report into `~/.pages/tmp/android-e2e/reports/<run id>`
(`--output` chooses another folder), `instance` into `PICA_E2E_ROOT/report`,
when they end, also when they fail:

- `report.md` and `report.json` with the Pages commit (hash and subject),
  whether the build was built or cached, the versions of Node and PostgreSQL,
  the times, the endpoints, the accounts without passwords, the simulation
  switches, the seed counts, every probe step with its result and the result
  of the cleanup.
- `logs/` with cleaned copies of the API log, the entrance log, the instance
  logs and the PostgreSQL log.

Cleaning applies the redaction of the Pages logger (passwords, tokens,
cookies, authorization values, database addresses and every secret of the
run, including the control token and changed passwords) and replaces the run
folder with `<run>` and the home folder with `<home>`.

## When something is left over

The owner process removes everything itself, also after a failed start or a
signal. After a `SIGKILL` of the owner, `cleanup` ends processes that name
instance resources such as the Pages configuration or PostgreSQL directory
(`SIGTERM`, then `SIGKILL`) and removes the run folder and its short link.
Reports are kept. `cleanup` without `--run-directory` handles every run below
the work directory.

## Limits

- Linux with the PostgreSQL 18 programs is required.
- A first `run` of a commit installs the dependencies and builds the app, and
  so does the first `instance` start of a tree. That needs the dependency
  store or network access and takes several minutes; the next start of the
  same commit uses the finished build.
- Pica chat has history only; a new message to Pica is refused. The agent
  chat answers through the agent simulation.
- `time.advance` waits in real time, at most a minute per call.
- No real FCM, GitHub, Google or model provider takes part, so none of their
  behavior can be confirmed with this instance.
