# Frontend testing inventory and gate readiness report

This report records the complete static source inventory of `app/` and `definition/` as of base revision `d4855c5c7a97781c61800c2284d26a0c57604c6e`, documents the final frontend scope (part 2 of `app/components/agents/`, `app/components/agent-settings/`, `app/service-worker/`, `app/root.tsx`, `app/entry.server.tsx`, and `app/routes.ts`), lists every statically non-measurable file, and states the mandatory-gate decision for `pnpm run test:frontend`.

Tests, V8 coverage collection, type checks, linting, formatting checks, and builds were not executed in this pass. Accordingly, runtime coverage percentages (statements, branches, functions, and lines) are unavailable and reported as unmeasured rather than assumed. `vitest.frontend.config.ts` and `.github/workflows/frontend-tests.yml` remain unchanged.

## Summary

| Metric                                                     |  Count |
| ---------------------------------------------------------- | -----: |
| Total files under `app/` and `definition/`                 |   2401 |
| Source files matching `FRONTEND_SOURCE_GLOB`               |   2383 |
| Total lines in measured-glob source files                  | 322413 |
| Executable source files (AST-classified)                   |   2331 |
| Type-declaration-only files (`not-applicable`)             |     52 |
| Named-reexport-only files (`not-applicable`)               |      0 |
| Empty-class-only files                                     |      0 |
| Existing frontend test files (`*.test.*`, `*.spec.*`)      |      0 |
| Declaration files (`*.d.ts`, `*.d.mts`, `*.d.cts`)         |      0 |
| Non-script stylesheet files outside `FRONTEND_SOURCE_GLOB` |     18 |

## Final scope overview

| Area                                                    | Files | Lines | Executable | Type-only | Current `FRONTEND_COVERAGE_SECTIONS` status                                      |
| ------------------------------------------------------- | ----: | ----: | ---------: | --------: | -------------------------------------------------------------------------------- |
| `app/components/agents/` (part 2)                       |   185 | 32173 |        185 |         0 | Not adopted (see [FrontendTestingAgentsSplit.md](FrontendTestingAgentsSplit.md)) |
| `app/components/agent-settings/`                        |    47 |  6673 |         46 |         1 | Not adopted                                                                      |
| `app/service-worker/`                                   |     1 |   198 |          1 |         0 | Adopted (`service-worker`)                                                       |
| `app/root.tsx`, `app/entry.server.tsx`, `app/routes.ts` |     3 |   994 |          3 |         0 | Not adopted                                                                      |

The partition in [FrontendTestingAgentsSplit.md](FrontendTestingAgentsSplit.md) matches the current repository state: part 1 contains 184 files, part 2 contains 185 files, total is 369 files, with zero overlap and zero missing or extra entries. All 369 JS/TS files in `app/components/agents/` are executable.

### Priority behavioral checks for this scope

- **`app/components/agents/` (part 2):** Model picker catalog and provider status rendering, badges, agent definition forms and sharing, plan jump/management/node-card/swarm/template interactions, quota cards with drag and keyboard sorting, and local/remote workspace forms and console states.
- **`app/components/agent-settings/`:** Tab availability and fallback resolution in `agent-settings-tabs.ts` (`resolveAgentSettingsTab`, `readAvailableAgentSettingsTab`, `isAgentSettingsTabAvailable`), dialog lifecycle, sessions/logbook/dreaming/lessons/recipes loading and error states, draft editing, polling cleanup, and request handling with mocked fetch.
- **`app/service-worker/install-service-worker.ts`:** `normalizePagePath` case/slash normalization, pattern matching for plain, `:param`, `:param?`, and `*` segments, cache installation and old-cache eviction on activate, document timeout fallback to cached `index.html`, cached asset retrieval, and bypass of non-GET, cross-origin, forwarded, and sensitive routes.
- **`app/root.tsx`:** `shouldRevalidate` across account boundaries (`/login`, `/change-password`) and overlay/local-state/storage navigations, `clientLoader` delegation, `HydrateFallback`, `links`/`meta`, `Layout` fallback without root loader data and superseded-session hiding, and `ErrorBoundary` copy for `403`, `404`, `503` (unavailable vs. `database_outcome_unknown`), and unexpected errors without leaking stack traces.
- **`app/entry.server.tsx`:** `HEAD` short-circuit response, bot/SPA mode switching between `onAllReady` and `onShellReady`, `handleError` database failure recording and structured logging, `onShellError` rejection, and post-shell `onError` handling in a Node test environment with server imports mocked at the module boundary.
- **`app/routes.ts`:** Consistent route generation across `spa`, `api`, and `all` route targets, forwarded resource routing (`routes/backend-request.ts`), and server route ID suffixing (`-server`).

## Complete directory inventory (`app/` and `definition/`)

| Group                            |    Files |      Lines | Executable | Type-only | Adopted section                  |
| -------------------------------- | -------: | ---------: | ---------: | --------: | -------------------------------- |
| `app/(root)`                     |        3 |        994 |          3 |         0 | No                               |
| `app/components/agent-settings/` |       47 |       6673 |         46 |         1 | No                               |
| `app/components/agents/`         |      369 |      65879 |        369 |         0 | No                               |
| `app/components/auth/`           |        8 |        368 |          8 |         0 | No                               |
| `app/components/automations/`    |       32 |       4546 |         31 |         1 | No                               |
| `app/components/calendar/`       |       29 |       3730 |         29 |         0 | No                               |
| `app/components/chat-call/`      |       27 |       5682 |         27 |         0 | No                               |
| `app/components/chat-page/`      |      190 |      36818 |        190 |         0 | No                               |
| `app/components/chat/`           |       67 |       7044 |         67 |         0 | No                               |
| `app/components/common/`         |       26 |       3199 |         26 |         0 | No                               |
| `app/components/dashboard/`      |       10 |       1234 |         10 |         0 | No                               |
| `app/components/editor/`         |       44 |       5450 |         43 |         1 | No                               |
| `app/components/login/`          |        3 |        148 |          3 |         0 | No                               |
| `app/components/markdown/`       |        6 |        935 |          6 |         0 | No                               |
| `app/components/mcp-pairing/`    |        4 |        288 |          4 |         0 | No                               |
| `app/components/projects/`       |      100 |       9952 |        100 |         0 | No                               |
| `app/components/settings/`       |      123 |      17692 |        123 |         0 | No                               |
| `app/components/setup/`          |       18 |       1115 |         18 |         0 | No                               |
| `app/components/storage/`        |       53 |       7739 |         53 |         0 | No                               |
| `app/components/tasks/`          |       76 |      13676 |         76 |         0 | No                               |
| `app/components/ui/`             |       41 |       3876 |         41 |         0 | No                               |
| `app/components/users/`          |       63 |       7710 |         63 |         0 | No                               |
| `app/components/wiki/`           |       46 |       6407 |         46 |         0 | No                               |
| `app/lib/`                       |      287 |      36745 |        282 |         5 | No                               |
| `app/routes/`                    |      375 |      24364 |        375 |         0 | No                               |
| `app/service-worker/`            |        1 |        198 |          1 |         0 | Yes (`service-worker`)           |
| `definition/(root)`              |      290 |      43911 |        246 |        44 | No                               |
| `definition/AgentTools/`         |       45 |       6040 |         45 |         0 | No                               |
| **Total**                        | **2383** | **322413** |   **2331** |    **52** | **1 adopted (`service-worker`)** |

## `app/components/agent-settings/` file list (47 files)

| File                                                               | Lines | Static classification      |
| ------------------------------------------------------------------ | ----: | -------------------------- |
| `app/components/agent-settings/agent-dream-fields.ts`              |   186 | executable                 |
| `app/components/agent-settings/agent-dreaming-api.ts`              |   217 | executable                 |
| `app/components/agent-settings/agent-dreaming-display.ts`          |   181 | executable                 |
| `app/components/agent-settings/agent-dreaming-files.tsx`           |   125 | executable                 |
| `app/components/agent-settings/agent-dreaming-log.tsx`             |    66 | executable                 |
| `app/components/agent-settings/agent-dreaming-schedule-fields.tsx` |   161 | executable                 |
| `app/components/agent-settings/agent-dreaming-schedule.tsx`        |   186 | executable                 |
| `app/components/agent-settings/agent-dreaming-shell.tsx`           |    79 | executable                 |
| `app/components/agent-settings/agent-dreaming-status.tsx`          |   121 | executable                 |
| `app/components/agent-settings/agent-dreaming-tab.tsx`             |   194 | executable                 |
| `app/components/agent-settings/agent-dreaming-widgets.tsx`         |    58 | executable                 |
| `app/components/agent-settings/agent-dreaming-wire.ts`             |   166 | executable                 |
| `app/components/agent-settings/agent-lesson-editor.tsx`            |    91 | executable                 |
| `app/components/agent-settings/agent-lessons-actions.tsx`          |   128 | executable                 |
| `app/components/agent-settings/agent-lessons-api.ts`               |   213 | executable                 |
| `app/components/agent-settings/agent-lessons-display.ts`           |   150 | executable                 |
| `app/components/agent-settings/agent-lessons-list.tsx`             |   142 | executable                 |
| `app/components/agent-settings/agent-lessons-tab.tsx`              |    96 | executable                 |
| `app/components/agent-settings/agent-logbook-api.ts`               |   191 | executable                 |
| `app/components/agent-settings/agent-logbook-display.ts`           |    75 | executable                 |
| `app/components/agent-settings/agent-logbook-entries.tsx`          |   239 | executable                 |
| `app/components/agent-settings/agent-logbook-summary.tsx`          |   287 | executable                 |
| `app/components/agent-settings/agent-logbook-tab.tsx`              |   169 | executable                 |
| `app/components/agent-settings/agent-recipe-details.tsx`           |   127 | executable                 |
| `app/components/agent-settings/agent-recipe-draft.ts`              |   181 | executable                 |
| `app/components/agent-settings/agent-recipe-editor.tsx`            |   221 | executable                 |
| `app/components/agent-settings/agent-recipe-flow-fields.tsx`       |   248 | executable                 |
| `app/components/agent-settings/agent-recipes-list.tsx`             |   199 | executable                 |
| `app/components/agent-settings/agent-session-api.ts`               |   183 | executable                 |
| `app/components/agent-settings/agent-session-display.ts`           |    99 | executable                 |
| `app/components/agent-settings/agent-session-widgets.tsx`          |   136 | executable                 |
| `app/components/agent-settings/agent-sessions-summary.tsx`         |   173 | executable                 |
| `app/components/agent-settings/agent-sessions-tab.tsx`             |   176 | executable                 |
| `app/components/agent-settings/agent-sessions-table.tsx`           |   191 | executable                 |
| `app/components/agent-settings/agent-settings-dialog.tsx`          |   200 | executable                 |
| `app/components/agent-settings/agent-settings-tabs.ts`             |    56 | executable                 |
| `app/components/agent-settings/agent-settings-types.ts`            |    22 | not-applicable (type-only) |
| `app/components/agent-settings/use-agent-dreaming.ts`              |   155 | executable                 |
| `app/components/agent-settings/use-agent-lessons.ts`               |   140 | executable                 |
| `app/components/agent-settings/use-agent-logbook.ts`               |   118 | executable                 |
| `app/components/agent-settings/use-agent-session-request.ts`       |    72 | executable                 |
| `app/components/agent-settings/use-agent-sessions.ts`              |    97 | executable                 |
| `app/components/agent-settings/use-dream-schedule-draft.ts`        |    58 | executable                 |
| `app/components/agent-settings/use-dreaming-poll.ts`               |    59 | executable                 |
| `app/components/agent-settings/use-logbook-settings-draft.ts`      |    84 | executable                 |
| `app/components/agent-settings/use-recipe-draft.ts`                |    96 | executable                 |
| `app/components/agent-settings/use-session-settings-draft.ts`      |    61 | executable                 |

## `app/service-worker/` and root entry files (4 files)

| File                                           | Lines | Static classification |
| ---------------------------------------------- | ----: | --------------------- |
| `app/service-worker/install-service-worker.ts` |   198 | executable            |
| `app/root.tsx`                                 |   274 | executable            |
| `app/entry.server.tsx`                         |    87 | executable            |
| `app/routes.ts`                                |   633 | executable            |

## Non-measurable and outside-measurement files

Classification follows `declarationReason` and `emptyClassReason` in `scripts/coverage-report.ts`:

- **Type-declaration-only files (`not-applicable`):** 52 files total (8 in `app/`, 44 in `definition/`). These contain only type aliases, interfaces, type-only imports/exports, or empty statements and produce no executable V8 coverage points.
- **Named-reexport-only files (`not-applicable`):** 0 files.
- **Empty-class-only files:** 0 files.
- **Boundary-sensitive executable files (not unmeasurable):** `app/entry.server.tsx` requires a Node environment with `@/backend/logging/Logger` and `@/app/lib/database-failure.server` mocked at the import boundary; `app/root.tsx` imports `?url` / `?url&no-inline` assets and generated `./+types/root` types; `app/service-worker/install-service-worker.ts` expects an injected `ServiceWorkerScope`. These remain measurable once properly mocked.

### Type-declaration-only files in `app/` (8 files)

- `app/components/agent-settings/agent-settings-types.ts` (22 lines)
- `app/components/automations/automation-section-props.ts` (13 lines)
- `app/components/editor/block-editor-types.ts` (67 lines)
- `app/lib/agent-plan-response.ts` (28 lines)
- `app/lib/agent-session-response.ts` (27 lines)
- `app/lib/phase-plan/plan-types.ts` (163 lines)
- `app/lib/route-builder.ts` (26 lines)
- `app/lib/tasks-view.ts` (2 lines)

### Type-declaration-only files in `definition/` (44 files)

- `definition/AgentAssetTransfer.ts` (28 lines)
- `definition/AgentAvailability.ts` (36 lines)
- `definition/AgentChat.ts` (121 lines)
- `definition/AgentDeletion.ts` (58 lines)
- `definition/AgentEmployeePage.ts` (38 lines)
- `definition/AgentImportApply.ts` (46 lines)
- `definition/AgentImportUpdate.ts` (64 lines)
- `definition/AgentModelSelection.ts` (6 lines)
- `definition/AgentPlanBindingEntry.ts` (28 lines)
- `definition/AgentPlanClone.ts` (20 lines)
- `definition/AgentPlanContinuation.ts` (15 lines)
- `definition/AgentPlanDecisionEntry.ts` (46 lines)
- `definition/AgentPlanDiagnostics.ts` (62 lines)
- `definition/AgentPlanInvocation.ts` (96 lines)
- `definition/AgentPlanIssue.ts` (104 lines)
- `definition/AgentPlanJumpEntry.ts` (127 lines)
- `definition/AgentPlanProgress.ts` (52 lines)
- `definition/AgentPlanRecoveryEntry.ts` (51 lines)
- `definition/AgentPlanRemoteStatus.ts` (7 lines)
- `definition/AgentPlanRunReads.ts` (178 lines)
- `definition/AgentPlanSession.ts` (283 lines)
- `definition/AgentPlanStartRejection.ts` (29 lines)
- `definition/AgentPlanWork.ts` (56 lines)
- `definition/AgentPlanWorkspaceConflict.ts` (15 lines)
- `definition/AgentSessionEvents.ts` (89 lines)
- `definition/AgentSessionPricing.ts` (101 lines)
- `definition/AgentTicketChecklist.ts` (66 lines)
- `definition/AgentTickets.ts` (310 lines)
- `definition/AgentUsage.ts` (26 lines)
- `definition/AgentWikiComments.ts` (93 lines)
- `definition/AgentWikiFields.ts` (118 lines)
- `definition/AgentWorkspace.ts` (123 lines)
- `definition/AgentWorkspaceCleanup.ts` (16 lines)
- `definition/ChatSessionOperations.ts` (18 lines)
- `definition/Connections.ts` (10 lines)
- `definition/ConversationAnswerJob.ts` (16 lines)
- `definition/PagesAgentApi.ts` (113 lines)
- `definition/PicaMobileChat.ts` (181 lines)
- `definition/PicaSettings.ts` (20 lines)
- `definition/RequestEntry.ts` (18 lines)
- `definition/RunnerGitHub.ts` (36 lines)
- `definition/Session.ts` (15 lines)
- `definition/StorageAccess.ts` (24 lines)
- `definition/TicketAssetAudit.ts` (25 lines)

### Stylesheet files outside `FRONTEND_SOURCE_GLOB` (18 files)

- `app/components/agents/plans/plan-canvas.module.css`
- `app/components/agents/quotas/antigravity-quota-card.module.css`
- `app/components/agents/quotas/quota-loading.module.css`
- `app/components/chat/chat-composer.module.css`
- `app/components/common/app-shell/app-shell.module.css`
- `app/components/editor/block-editor.module.css`
- `app/components/projects/project-integrations-tab.module.css`
- `app/components/storage/storage-file-list.module.css`
- `app/components/storage/storage-loading-bar.module.css`
- `app/components/tasks/task-detail-panel.module.css`
- `app/components/tasks/tasks-kanban.module.css`
- `app/components/ui/foreground-panel.module.css`
- `app/components/ui/scroll-viewport.module.css`
- `app/components/ui/side-panel.module.css`
- `app/components/ui/toast.module.css`
- `app/components/wiki/wiki-page-cover.module.css`
- `app/styles/materials.css`
- `app/styles/tailwind.css`

## Gate decision for `pnpm run test:frontend`

**Decision: Do not enable `pnpm run test:frontend` as a mandatory gate for all frontend files yet.**

Reasons:

1. No frontend test files (`*.test.*` or `*.spec.*`) currently exist under `app/` or `definition/`.
2. All 2331 executable source files lack recorded V8 coverage measurements; live runs were not executed in this pass, so no `coverage/frontend/` reports exist.
3. `vitest.frontend.config.ts` currently adopts only `app/service-worker/**` in `FRONTEND_COVERAGE_SECTIONS` with strict 100% per-file thresholds (statements, branches, functions, lines) and `passWithNoTests: false`. Expanding the required sections before tests exist would fail the suite immediately.
4. `.github/workflows/frontend-tests.yml` triggers only on pushes to `main` and runs without pull-request gating.

Prerequisites before enforcing `test:frontend` across all frontend files:

1. Author behavioral unit, component, hook, and SSR tests alongside sources following [FrontendTesting.md](FrontendTesting.md), with no coverage ignores, skipped tests, or lowered thresholds.
2. Execute `pnpm run test:frontend` and confirm complete `coverage/frontend/` tables (`frontend-files.tsv`, `adopted-frontend.tsv`, `untested-frontend.tsv`, `file-tests.tsv`, `scope-inventory.json`) with the checked-out commit recorded.
3. Confirm runtime classification matches the 52 type-only `not-applicable` files and that all 2331 executable files report 100% across statements, branches, functions, and lines.
4. Expand `FRONTEND_COVERAGE_SECTIONS` in `vitest.frontend.config.ts` for each verified area while keeping discovery and source globs unchanged.
5. Confirm `pnpm run check` and `pnpm run lint` pass on the same committed revision.
