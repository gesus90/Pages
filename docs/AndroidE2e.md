# Android end-to-end instance

`pnpm run android-e2e <command>` starts a throwaway Pages instance for an
end-to-end run with the Pica Mobile app. The instance is built from a chosen
commit, has its own PostgreSQL server, its own data directory and fixed test
data, answers no request with a real provider, and is removed completely at
the end. The app connects to it like to any other Pages instance: over the
Mobile WebSocket and over the HTTP file routes behind the local entrance.

The native app is maintained in its own project. This tool belongs to Pages
and adds no app code and no app dependency.

## Commands

```text
pnpm run android-e2e run          [--commit <rev>] [--listen-address <ip>] [--output <dir>]
                                  [--work-directory <dir>] [--log-level <level>] [--rebuild]
pnpm run android-e2e ready        [--run-directory <dir>]
pnpm run android-e2e credentials  [--run-directory <dir>]
pnpm run android-e2e report       [--run-directory <dir>] [--output <dir>]
pnpm run android-e2e stop         [--run-directory <dir>]
pnpm run android-e2e cleanup      [--run-directory <dir>] [--force]
```

| Command       | What it does                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `run`         | Builds the commit, starts the instance, waits until it is ready and keeps it running until `SIGINT`, `SIGTERM` or `stop`.    |
| `ready`       | Checks a running instance from the outside; exit code `0` only when every check of the readiness probe passed.               |
| `credentials` | Prints the user names and passwords of the test accounts as JSON. It is the only place where passwords leave the run folder. |
| `report`      | Writes the report of a running instance without stopping it.                                                                 |
| `stop`        | Asks the owner of a run to stop, waits until it has cleaned up and points to the report.                                     |
| `cleanup`     | Ends the processes of a run whose owner was killed and removes its folder. A run with a living owner needs `--force`.        |

Exit codes: `0` success, `1` a check failed, `2` setup or cleanup failed, `3`
interrupted, `64` wrong usage.

`run` prints one line when the instance is ready and a harness can read it:

```text
E2E_READY {"runId":"…","runDirectory":"…","reportDirectory":"…","commit":"<sha>","commitSubject":"…",
           "endpoints":{"api":"…","mobileSocket":"ws://127.0.0.1:<port>/pica-mobile","mobileGateway":"…","ingress":"…"},
           "accounts":["e2e-admin","e2e-user","e2e-reader"]}
```

The ports are free ports picked per run. With `--listen-address 0.0.0.0` the
instance is reachable from an emulator or a device; the printed addresses then
name the loopback interface, and the app uses the address of the host (the
emulator reaches the host as `10.0.2.2`) with the same ports.

## What a run does

1. **Commit.** `--commit` (default `HEAD`) is resolved to a full hash. The
   source is exported with `git archive`, so exactly the committed files are
   built; uncommitted changes of the checkout never reach the instance, and
   the report says whether the checkout had any. The chosen commit must have
   the same database migrations as the checkout that runs the tool, because
   the test data is written with the code of that checkout.
2. **Build.** `corepack pnpm install --frozen-lockfile --prefer-offline` and
   `scripts/build.mjs` run in the exported copy. A finished build is cached
   per commit below the work directory and reused by the next run; `--rebuild`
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

- Every run lives in its own folder
  `~/.pages/tmp/android-e2e/runs/run-<id>` (`--work-directory` moves the whole
  tool folder). The folder holds `HOME` of the instance, its configuration
  (`home/.pages/config.toml`), its data directory (`home/.pages/data`), the
  PostgreSQL cluster, the logs, the temporary files and the plan workspace.
  Folders and files are private to the account that runs the tool.
- The run path must stay short: the plan runtime binds a unix socket below it,
  and such a path is limited to about 100 characters. The tool refuses a longer
  path before it creates anything and names `--work-directory` as the remedy.
- The processes get a complete environment of their own. Only `PATH` comes
  from the caller; no provider key, token or Pages setting of the caller
  reaches the instance. `HOME`, `TMPDIR` and the data folders lie in the run
  folder, so no file reaches a real account.
- Git and the build run with the login environment of the operator without
  any `PAGES_` variable.
- The instance never contacts the live installation, and the tool changes no
  live service, no live data and no credential.

## Accounts and shares

The passwords are random per run and exist only in the private
`credentials.json` of the run folder and in the output of the `credentials`
command. They appear in no report, no cleaned log and no state file.

| Account      | Person       | Role and department                                                                        | Sees                                                                                                                                     |
| ------------ | ------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e-admin`  | Erika Admin  | Administrator                                                                              | every project, plan, quota card, calendar entry and conversation; may run every plan                                                     |
| `e2e-user`   | Uwe Nutzer   | Role _E2E Mitarbeiter_ (may write), department _E2E Entwicklung_, member of the plan group | the project _E2E Plattform_, two shared plans, the Codex quota card, three calendar entries, the conversations of both                   |
| `e2e-reader` | Rita Leserin | Role _E2E Leser_ (no permissions), department _E2E Vertrieb_, member of no group           | the project _E2E Vertrieb_, the Codex quota card and the one calendar entry she is invited to; no plan, no conversation, no Pica history |

## Test data

Every identifier and every text is fixed and every time is an offset from the
start of the run, so two runs of the same commit produce the same data and a
harness can name what it expects. The data describes no real person, project
or customer.

- **Projects and tickets.** _E2E Plattform_ (department _E2E Entwicklung_),
  _E2E Vertrieb_ (department _E2E Vertrieb_) and _E2E Intern_ (only the
  administrator), with eight tickets in different states, priorities and
  assignees, some with due dates. The project of the plans has a link to a
  repository that does not exist; it holds no token and synchronizes only by
  hand, so Pages never contacts GitHub. Pages offers a workspace, and so runs a
  plan in it, only for a project with such a link.
- **Plans.**
  - _E2E Gemeinsamer Plan_: Start and End, open to the department and the plan
    group. A run finishes on its own.
  - _E2E Plan nur für Administratoren_: Start and End, no team.
  - _E2E Plan mit Agentenschritt_: one agent step on the simulated model, open
    to the department and the plan group. The simulation refuses every agent
    session, so a run ends as failed with `plan_simulation_external_blocked`.
    This is the failed run for the notification of a failed plan.
- **Quota.** Two stored AI accounts with usage windows: _E2E Codex_ (visible to
  everyone; 35 % and 62 % used) and _E2E Claude_ (visible to the administrator
  only; 48.5 % and 21 % used). The figures are stored readings. The instance
  has no login of any provider, so a refresh from the app reaches no provider
  and cannot return new figures.
- **Chat.** Pica is switched on. The administrator has a finished exchange
  with a text file, the user one with a picture. The stored history and the
  files are served; **a new message to Pica is refused** (`server_unavailable`),
  because Pica answers over a provider session that a simulated instance does
  not have.
- **Conversations.** A direct conversation and the group _E2E Plattform-Chat_
  of administrator and user with a picture. The user has not read the first
  message of the administrator, which the unread badge shows. The reader is in
  neither.
- **Media.** The two chat files and the picture of the group, stored the way
  the application stores attachments, below the data directory.
- **Calendar.** A meeting the user is invited to, a weekly series Monday to
  Friday for the plan group, an all-day entry of _E2E Plattform_, a private
  entry of the administrator and a meeting of _E2E Vertrieb_ the reader is
  invited to.
- **Notifications.** See the next section.

## Simulated providers

`NODE_ENV=development` and these switches are set for every process of the
instance. Pages honors each of them only outside production.

| Variable                          | Effect                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `PAGES_AGENT_SIMULATION=1`        | The simulated agent answers where a model would; every other model request is refused.                 |
| `PAGES_STT_SIMULATION=1`          | Speech recognition is simulated.                                                                       |
| `PAGES_TTS_SIMULATION=1`          | Speech synthesis is simulated.                                                                         |
| `PAGES_PUSH_SIMULATION=1`         | Push notifications are printed as `[pages] Simulated push: {…}` instead of sent to FCM, without token. |
| `PAGES_GOOGLE_DRIVE_SIMULATION=1` | Google Drive is an in-memory drive.                                                                    |

While the agent simulation is on, plan steps run on the simulated execution,
which refuses everything that is no simulation, instead of on the runner
boundary, which would reach a real provider for a stored connection.

**Notifications.** For each seed run the account first registers a synthetic
device (`notification_register` with a synthetic token, preview `details`). The
run then produces the events of the plan notifications, and the push
simulation prints what it would hand over to FCM: one push for a successful
run of the shared plan, one for the successful run of the administrator's plan
and one for the failed run of the plan with an agent step. They are in the
cleaned `api.log` of the report.

Two things still happen in the instance that are no provider call but are not
silent either:

- Like every Pages instance, it checks the CLI tools installed on the machine
  (version and protocol handshake). It has no login, sends no prompt, and
  `HOME` is the run folder.
- It reads the public OpenRouter price list once at start, without a key. When
  the machine is offline, the failure is only logged.

## Readiness probe

`run` checks the instance before it reports ready; `ready` repeats the checks
at any time. The probe uses only the public contract of the Mobile gateway.

- API health, the entrance forwarding `/health`, the entrance serving the
  static app, and the gateway answering a plain request with `426`.
- Unauthenticated uploads through the entrance and at the gateway answer `401`.
- For each account: sign-in over the WebSocket, the announced extensions
  (`dashboard.v1`, `plans.v1`, `chat.v1`, `conversations.v1`, `calendar.v1`,
  `notifications.v1`, and `usage.v1` when the commit is the one of the
  checkout), `ping`, and the dashboard, plans, quota cards, calendar,
  conversations and Pica history. Each check fails when a seeded name is
  missing and also when a name appears that the account must not see, so a
  wrong share is as visible as a missing part.
- A chat attachment uploaded, downloaded and deleted through the entrance for
  each account, and for the administrator the seeded text file and picture
  downloaded through the entrance.
- The three seed runs: each ends as intended (two completed, one failed).

The quota check is skipped when the commit is not the one of the checkout and
does not announce `usage.v1`.

## Report and logs

`run` writes the report into `~/.pages/tmp/android-e2e/reports/<run id>`
(`--output` chooses another folder) when it ends, also when it fails:

- `report.md` and `report.json` with the Pages commit (hash and subject),
  whether the build was built or cached, the versions of Node and PostgreSQL,
  the times, the endpoints, the accounts without passwords, the simulation
  switches, the seed counts, every probe step with its result and the result
  of the cleanup.
- `logs/` with cleaned copies of the API log, the entrance log, the instance
  logs and the PostgreSQL log.

Cleaning applies the redaction of the Pages logger (passwords, tokens,
cookies, authorization values, database addresses and every secret of the run)
and replaces the run folder with `<run>` and the home folder with `<home>`.

## When something is left over

The owner process removes everything itself, also after a failed start or a
signal. After a `SIGKILL` of the owner, `cleanup` ends every process that names
the run folder (`SIGTERM`, then `SIGKILL`) and removes the folder. Reports are
kept. `cleanup` without `--run-directory` handles every run below the work
directory.

## Limits

- Linux with the PostgreSQL 18 programs is required.
- A first `run` of a commit installs the dependencies and builds the app. That
  needs the dependency store or network access and takes several minutes; the
  next run of the same commit starts from the cache.
- Pica chat has history only; agents of conversations answer through the
  simulation only when an agent takes part in a conversation, which the test
  data does not contain.
- No real FCM, GitHub, Google or model provider takes part, so none of their
  behavior can be confirmed with this instance.
