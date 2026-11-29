# Backend unit tests

Run the configured backend suite with `pnpm run test:backend`.

Test discovery is recursive: Vitest runs every `*.test.*` and `*.spec.*` file
below `backend/` with one of the source types `.ts`, `.tsx`, `.mts`, `.cts`,
`.js`, `.mjs` and `.cjs`. Coverage measures every backend source file of these
types, also when no test imports it, except test and declaration files. Every
measured file must reach 100% statements, branches, functions and lines; the
threshold is global and per file, so no file escapes it by lying outside a
package. A new directory needs no registration.

`BACKEND_COVERAGE_SECTIONS` in `vitest.backend.config.ts` only assigns files to
packages for the reports. A file belongs to the first package whose glob
matches it, and a test file to the package its own name falls into. The last
package, `backend-remaining-files`, takes every backend file that no named
package selects; the report lists its files with a warning, so they can be
assigned to a named package.

| Section                                 | Directories under `backend/`                                                                                                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discord, cache and concurrency          | `discord/`, `cache/`, `concurrency/`                                                                                                                                                                                                                                                                          |
| GitHub, security and setup              | `github/`, `security/`, `setup/`                                                                                                                                                                                                                                                                              |
| Storage, Google, config and remote      | `storage/`, `google/`, `config/`, `remote/`                                                                                                                                                                                                                                                                   |
| Auth and logging                        | `auth/`, `logging/`                                                                                                                                                                                                                                                                                           |
| Backend runtime                         | `runtime/`                                                                                                                                                                                                                                                                                                    |
| Errors                                  | `error/`                                                                                                                                                                                                                                                                                                      |
| Agent catalog, runtime and simulation   | `agents/catalog/`, `agents/runtime/`, `agents/simulation/`                                                                                                                                                                                                                                                    |
| Agent providers                         | `agents/providers/`                                                                                                                                                                                                                                                                                           |
| Local agent sessions                    | `agents/local/`                                                                                                                                                                                                                                                                                               |
| Agent ACP                               | `agents/acp/`                                                                                                                                                                                                                                                                                                 |
| Agent CLI                               | `agents/cli/`                                                                                                                                                                                                                                                                                                 |
| Agent base                              | Files directly in `agents/`                                                                                                                                                                                                                                                                                   |
| Database core, executor, PostgreSQL     | `database/` files, `database/{executor,postgres}/`                                                                                                                                                                                                                                                            |
| Database project, task, wiki repos      | `database/repositories/{project,task,wiki}/` and root files                                                                                                                                                                                                                                                   |
| Database chat, conversation repos       | `database/repositories/{chat,conversation}/`, `LiveChangeNotificationRepository.ts`                                                                                                                                                                                                                           |
| Database agent repositories             | `database/repositories/agents/`, `AgentConnectionRepository.ts`, `agent/` without the `AgentPlan` and `Plan` prefixes                                                                                                                                                                                         |
| Database agent plan repositories        | `database/repositories/agent/`: `AgentPlan{AccessRepository,AuditRepository,ChangeNotification,DeletionGuard,OneShotRepository,RemoteAccessRepository,Repository,ScriptApprovalRepository,StoredReferences,TeamRepository,TemplateRepository,WorkspaceRepository}` and `PlanBridgeGrantRepository`            |
| Database runner and plan run repos      | `database/repositories/runner/`, the `AgentPlan` and `Plan` files of `database/repositories/agent/` outside the agent plan repositories                                                                                                                                                                       |
| Database automation repositories        | `database/repositories/automation/`                                                                                                                                                                                                                                                                           |
| Database employee repositories          | `database/repositories/employee/`                                                                                                                                                                                                                                                                             |
| Database calendar and event repos       | `database/repositories/{calendar,events}/`                                                                                                                                                                                                                                                                    |
| Database integration repositories       | `database/repositories/{mobile,remote,integrations,discord,google,mcp,speech}/`, `GitHubRepository.ts`                                                                                                                                                                                                        |
| Database search, diagnosis, storage     | `database/repositories/{search,diagnosis,storage}/`, `StoredTextForm.ts`, `SystemMetricsRepository.ts`                                                                                                                                                                                                        |
| Database remaining repositories         | `database/repositories/` root: `AdministrationActivityRepository.ts`, `AuthorizationRepository.ts`, `InstanceSettingsRepository.ts`, `LegacyAccountProvisioning.ts`, `ManagementAuditRepository.ts`, `ManagementRepository.ts`, `SessionRepository.ts`, `User{,BoardPreferences,Group,Settings}Repository.ts` |
| Service wiki                            | `service/wiki/`                                                                                                                                                                                                                                                                                               |
| Service task                            | `service/task/`                                                                                                                                                                                                                                                                                               |
| Service project                         | `service/project/`                                                                                                                                                                                                                                                                                            |
| Service calendar and events             | `service/{calendar,events}/`                                                                                                                                                                                                                                                                                  |
| Service automation                      | `service/automation/`                                                                                                                                                                                                                                                                                         |
| Service external providers              | `service/{github,google,discord}/`                                                                                                                                                                                                                                                                            |
| Service remote and integrations         | `service/{remote,integrations}/`                                                                                                                                                                                                                                                                              |
| Service management, system, search      | `service/{management,system,interpreters,search}/`                                                                                                                                                                                                                                                            |
| Service chat                            | `service/chat/`                                                                                                                                                                                                                                                                                               |
| Service conversation                    | `service/conversation/`                                                                                                                                                                                                                                                                                       |
| Service employee                        | `service/employee/`                                                                                                                                                                                                                                                                                           |
| Service MCP                             | `service/mcp/`                                                                                                                                                                                                                                                                                                |
| Service mobile                          | `service/mobile/`                                                                                                                                                                                                                                                                                             |
| Service runner                          | `service/runner/`                                                                                                                                                                                                                                                                                             |
| Service design                          | `service/design/`                                                                                                                                                                                                                                                                                             |
| Service speech                          | `service/speech/`                                                                                                                                                                                                                                                                                             |
| Service root before M                   | Files directly in `service/` whose names sort before `M`                                                                                                                                                                                                                                                      |
| Service root from M, other folders      | Files directly in `service/` from `M` on, and every `service/` subdirectory without its own section                                                                                                                                                                                                           |
| Agent service assets, branching, bridge | `service/agents/{assets,branching,bridge}/`                                                                                                                                                                                                                                                                   |
| Agent service diagnosis, invocation     | `service/agents/{diagnosis,invocation}/`                                                                                                                                                                                                                                                                      |
| Agent service loop, recovery            | `service/agents/{loop,recovery}/`                                                                                                                                                                                                                                                                             |
| Agent service resources                 | `service/agents/resources/`                                                                                                                                                                                                                                                                                   |
| Agent service runs                      | `service/agents/runs/`                                                                                                                                                                                                                                                                                        |
| Agent service sessions                  | `service/agents/sessions/`                                                                                                                                                                                                                                                                                    |
| Agent service stack, swarm              | `service/agents/{stack,swarm}/`                                                                                                                                                                                                                                                                               |
| Agent service tools, usage              | `service/agents/{tools,usage}/`                                                                                                                                                                                                                                                                               |

## Agent service root packages

Six packages divide the files directly in `backend/service/agents/` by the
Unicode code points of the whole file name, extension included. Each bound
belongs to the package that starts with it, so every file name falls into
exactly one package. Their sources are measured with the same per-file
threshold as every other package.

| Package                            | Files directly in `backend/service/agents/` whose names sort |
| ---------------------------------- | ------------------------------------------------------------ |
| `service-agent-root-before-plan-n` | before `AgentPlanN`                                          |
| `service-agent-root-plan-n-to-q`   | from `AgentPlanN`, before `AgentQ`                           |
| `service-agent-root-q-to-d`        | from `AgentQ`, before `D`                                    |
| `service-agent-root-d-to-p`        | from `D`, before `P`                                         |
| `service-agent-root-p-to-s`        | from `P`, before `S`                                         |
| `service-agent-root-from-s`        | from `S`                                                     |

`AgentPlanRunControl.test.ts` also exercises `AgentPlanCommandInput.ts` and
the `recovery/` modules, `AgentPlanWorkspaceLockPolling.test.ts` renders the
browser lock view next to `AgentPlanControl.ts`, and
`PlanRunCommandIdentity.test.ts` tests the browser module
`app/components/agents/plans/plan-run-command-key.ts`; each still runs once,
in the package of its file name.

## Files outside the unit-test packages

The report classifies every file below `backend/` in
`coverage/backend/backend-files.tsv` (and `backend-files.json`) as source,
test, declaration or non-executable file, with its package or its reason. A
file of any other kind fails the run, so a new file type cannot stay unseen.
`NON_EXECUTABLE_BACKEND_FILES` in `scripts/backend-coverage-report.ts` lists
the files no test runner executes as code:

- SQL migrations in `backend/database/postgres/migrations/`, which the
  [PostgreSQL integration suite](PostgresIntegration.md) checks.
- Markdown documentation and runtime instructions, among them
  `service/chat/pica/AGENTS.md`, `service/chat/pica/SOUL.md`, the capability
  notes in `agents/acp/` and the notes in `service/agents/`.
- The patch artifacts in `agents/codex-patch/` and `agents/opencode-patch/`:
  `LICENSE`, `manifest.json` and the `.patch` file of each.

Declaration files (`*.d.ts`, `*.d.mts`, `*.d.cts`) are listed as declarations
and excluded from coverage. Modules with only type declarations, named
re-exports or empty classes have nothing to measure; the coverage inventory
marks them `not-applicable` with the reason.

Unit tests stay in `backend/` and mock external services. The PostgreSQL
integration suite (`pnpm run test:integration`) lives in
`scripts/postgres-integration/` and is not discovered by the unit suite.

Each source module must reach 100% statements, branches, functions and lines.
A metric with no instrumentable items is shown as `n/a`. The report reconciles
the backend files, the test results and the coverage summary, and fails with
one list of every gap: files of no known kind, discovered test files without
results, measured files outside the source inventory, executable modules
without measurements and modules below complete coverage.
The ignored `coverage/backend/` directory contains the raw Vitest results,
the backend file inventory, the per-section test counts (`section-tests.tsv` and `section-tests.json`),
the raw coverage reports, and the per-file coverage inventories. Test counts
include collected cases that passed, failed, or did not run. The backend CI job
summary includes `section-tests.tsv` and `adopted-backend.tsv` when present.
CI uploads the report directory even if the test command fails.

The [Discord, cache and concurrency inventory](BackendDiscordCacheConcurrency.md)
and [GitHub, security and setup inventory](BackendGitHubSecuritySetup.md) describe
the modules and their external boundaries. The [auth and logging inventory](BackendAuthLogging.md)
does the same for the fourth section. The
[agent catalog, runtime and simulation inventory](BackendAgentCatalogRuntimeSimulation.md)
and the inventories for [agent providers](BackendAgentProviders.md),
[agent ACP](BackendAgentAcp.md), [agent CLI](BackendAgentCli.md) and the
[agent base modules](BackendAgentBase.md) describe the source and its external
boundaries. The
[local agent-session inventory](LocalAgentSessions.md#aktueller-testbestand)
records the local modules and the remaining measurement and operating checks.
The [backend error inventory](BackendError.md) describes the error modules.
The [agent plan repository inventory](BackendAgentPlanRepositories.md) records the
plan definition and access repositories.
The [agent plan run and runner repository inventory](BackendAgentPlanRunRepositories.md)
records the run, checkpoint, recovery, lock and runner repositories.
The [automation repository inventory](BackendAutomationRepositories.md)
records the automation, run, event, agent delivery and notification repositories.
The [remaining repository inventory](BackendRepositoryGroups.md) assigns the
77 employee, calendar, event, mobile, remote, integration, Discord, MCP, search,
diagnosis, storage, Google, speech and root repository modules to five groups.
The [service groups inventory](BackendServiceGroups.md) assigns 186 wiki, task,
project, calendar, event, automation, GitHub, Google, Discord, remote,
integration, management, system, interpreter and search service modules to
eight disjoint groups and records the remaining service areas separately.
Tests use isolated inputs and mock external services. Live services and
instance data are outside their scope.
