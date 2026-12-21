# Frontend testing split for agent components

This document records the exact, non-overlapping partition of `app/components/agents/` into two balanced frontend test scopes. Every source file matching the extensions configured in `vitest.frontend.config.ts` (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`) belongs to exactly one part. Whole directories stay together so ownership and future coverage sections stay unambiguous.

`vitest.frontend.config.ts` is intentionally unchanged until test files exist for each adopted area, because every path added to `FRONTEND_COVERAGE_SECTIONS` requires 100% per-file coverage across statements, branches, functions, and lines.

## Summary

| Scope                                           | Source files | Lines | Share of files | Share of lines |
| ----------------------------------------------- | -----------: | ----: | -------------: | -------------: |
| Part 1: runs, plan editor, and terminal sidebar |          184 | 33706 |          49.9% |          51.2% |
| Part 2: remainder                               |          185 | 32173 |          50.1% |          48.8% |
| Total measurable sources                        |          369 | 65879 |         100.0% |         100.0% |

Non-script assets outside JS/TS coverage measurement: 3 CSS module files.

## Priority behavioral checks for Part 1

When tests are written for Part 1, cover normal paths, edge cases, loading and error states, keyboard handling, permissions, and SSR, with particular attention to:

- Run states (running, pausing, paused, stopping, succeeded, failed, cancelled, closeout open, and unknown status fallback) in `runs/` and `plans/plan-run-status-model.ts`.
- Permission-gated workspace lock release in `plans/plan-workspace-locks.tsx` (regular release only when `canRelease` is true) and `plans/plan-workspace-locks/plan-forced-release.tsx` (forced release panel only when `canForceRelease` is true and refusal code is forceable; non-administrators see only the admin-only notice).
- Plan graph editing and validation inputs in `plans/use-plan-graph.ts`, `plans/plan-flow-*`, and related editor hooks (selection cleanup, node move/remove/replace, link disconnection, group edge resolution, decision conditions, and canvas issues).
- Per-provider terminal sidebar display in `plans/plan-agent-console/console-sidebar.tsx` and `plans/plan-agent-console/console-context-section.tsx` (consistent block order across Antigravity, Codex, Claude Code, OpenCode, and OpenRouter; dash placeholder for unreported values; reported zeros preserved).

## Part 1 groups

| Group                        | Files | Lines | Focus                                                     |
| ---------------------------- | ----: | ----: | --------------------------------------------------------- |
| `runs`                       |    11 |  1382 | Run views and diagnosis                                   |
| `plans/(root)`               |   120 | 21367 | Plan editor, graph, canvas, status, locks, and hooks      |
| `plans/plan-agent-console`   |    33 |  6939 | Agent terminal sidebar, session stream, and terminal rows |
| `plans/plan-decision-dialog` |     3 |   573 | Plan decision dialog                                      |
| `plans/plan-loop-panel`      |     4 |   939 | Plan loop configuration panel                             |
| `plans/plan-recovery`        |     3 |   342 | Plan run recovery UI                                      |
| `plans/plan-run-log`         |     4 |   464 | Plan run log views                                        |
| `plans/plan-script`          |     5 |  1167 | Plan script node editor                                   |
| `plans/plan-workspace-locks` |     1 |   533 | Administrator forced workspace lock release               |

## Part 2 groups

| Group                   | Files | Lines | Focus                                              |
| ----------------------- | ----: | ----: | -------------------------------------------------- |
| `(root)`                |     1 |   595 | Shared model picker entry component                |
| `badges`                |     9 |   960 | Agent, model, reasoning, access, and branch badges |
| `definitions`           |     6 |   834 | Agent definition forms and sharing                 |
| `model-picker`          |     8 |  2345 | Model catalog, picker panel, and provider statuses |
| `plans/plan-jump`       |    15 |  3019 | Plan jump nodes and target resolution              |
| `plans/plan-management` |    16 |  2349 | Plan list, creation, and management views          |
| `plans/plan-node-card`  |    38 |  6429 | Plan node card rendering and sub-controls          |
| `plans/plan-swarm`      |    16 |  2435 | Plan swarm configuration and status views          |
| `plans/plan-templates`  |     7 |  1388 | Plan templates dialog and helpers                  |
| `quotas`                |    33 |  6571 | Provider quota cards, sorting, and forecasting     |
| `workspaces`            |    36 |  5248 | Local and remote workspace configuration           |

## Part 1 file list (184 files)

- `app/components/agents/plans/plan-access-notice.tsx`
- `app/components/agents/plans/plan-agent-console.tsx`
- `app/components/agents/plans/plan-agent-console/console-composer.tsx`
- `app/components/agents/plans/plan-agent-console/console-context-section.tsx`
- `app/components/agents/plans/plan-agent-console/console-header-badges.tsx`
- `app/components/agents/plans/plan-agent-console/console-header.tsx`
- `app/components/agents/plans/plan-agent-console/console-run-picker.tsx`
- `app/components/agents/plans/plan-agent-console/console-session.tsx`
- `app/components/agents/plans/plan-agent-console/console-sidebar-parts.tsx`
- `app/components/agents/plans/plan-agent-console/console-sidebar.tsx`
- `app/components/agents/plans/plan-agent-console/console-status-line.tsx`
- `app/components/agents/plans/plan-agent-console/console-step-state.ts`
- `app/components/agents/plans/plan-agent-console/console-target.ts`
- `app/components/agents/plans/plan-agent-console/console-terminal-input.tsx`
- `app/components/agents/plans/plan-agent-console/console-terminal.tsx`
- `app/components/agents/plans/plan-agent-console/console-time.ts`
- `app/components/agents/plans/plan-agent-console/console-todo-list.tsx`
- `app/components/agents/plans/plan-agent-console/session-client.ts`
- `app/components/agents/plans/plan-agent-console/session-stream.ts`
- `app/components/agents/plans/plan-agent-console/swarm-console.tsx`
- `app/components/agents/plans/plan-agent-console/swarm-session-list.tsx`
- `app/components/agents/plans/plan-agent-console/swarm-session-preview.tsx`
- `app/components/agents/plans/plan-agent-console/terminal-gutter.ts`
- `app/components/agents/plans/plan-agent-console/terminal-lines.ts`
- `app/components/agents/plans/plan-agent-console/terminal-tool-lines.ts`
- `app/components/agents/plans/plan-agent-console/terminal-tools.ts`
- `app/components/agents/plans/plan-agent-console/terminal-wrap.ts`
- `app/components/agents/plans/plan-agent-console/use-agent-session.ts`
- `app/components/agents/plans/plan-agent-console/use-run-picker.ts`
- `app/components/agents/plans/plan-agent-console/use-session-commands.ts`
- `app/components/agents/plans/plan-agent-console/use-swarm-previews.ts`
- `app/components/agents/plans/plan-agent-console/use-terminal-history.ts`
- `app/components/agents/plans/plan-agent-console/use-terminal-surface.ts`
- `app/components/agents/plans/plan-agent-console/use-terminal-text.ts`
- `app/components/agents/plans/plan-agent-console/use-virtual-rows.ts`
- `app/components/agents/plans/plan-agent-todo-model.ts`
- `app/components/agents/plans/plan-canvas-controls.tsx`
- `app/components/agents/plans/plan-canvas.tsx`
- `app/components/agents/plans/plan-cleanup-dialog.tsx`
- `app/components/agents/plans/plan-connection-refusal.ts`
- `app/components/agents/plans/plan-decision-dialog.tsx`
- `app/components/agents/plans/plan-decision-dialog/plan-decision-cases.tsx`
- `app/components/agents/plans/plan-decision-dialog/plan-decision-form.ts`
- `app/components/agents/plans/plan-decision-dialog/plan-decision-model-fields.tsx`
- `app/components/agents/plans/plan-decision-placement.ts`
- `app/components/agents/plans/plan-decision-verdict.ts`
- `app/components/agents/plans/plan-endpoint.tsx`
- `app/components/agents/plans/plan-execution-details.tsx`
- `app/components/agents/plans/plan-execution-target-select.tsx`
- `app/components/agents/plans/plan-floating-panel.tsx`
- `app/components/agents/plans/plan-flow-context.ts`
- `app/components/agents/plans/plan-flow-edge.tsx`
- `app/components/agents/plans/plan-flow-handle.tsx`
- `app/components/agents/plans/plan-flow-keys.ts`
- `app/components/agents/plans/plan-flow-model.ts`
- `app/components/agents/plans/plan-flow-ports.tsx`
- `app/components/agents/plans/plan-flow-route.ts`
- `app/components/agents/plans/plan-foreign-run-start-dialog.tsx`
- `app/components/agents/plans/plan-frame-header.tsx`
- `app/components/agents/plans/plan-git-closeout-dialog.tsx`
- `app/components/agents/plans/plan-group-adapter.tsx`
- `app/components/agents/plans/plan-group-editor.tsx`
- `app/components/agents/plans/plan-group-frame.tsx`
- `app/components/agents/plans/plan-group-legacy.tsx`
- `app/components/agents/plans/plan-group-notices.ts`
- `app/components/agents/plans/plan-group-parameters.tsx`
- `app/components/agents/plans/plan-group-progress.tsx`
- `app/components/agents/plans/plan-group-removal.tsx`
- `app/components/agents/plans/plan-group-routing.ts`
- `app/components/agents/plans/plan-group-session.tsx`
- `app/components/agents/plans/plan-layout.ts`
- `app/components/agents/plans/plan-link-style.ts`
- `app/components/agents/plans/plan-links.ts`
- `app/components/agents/plans/plan-loop-frame.tsx`
- `app/components/agents/plans/plan-loop-input.tsx`
- `app/components/agents/plans/plan-loop-panel.tsx`
- `app/components/agents/plans/plan-loop-panel/loop-condition-section.tsx`
- `app/components/agents/plans/plan-loop-panel/loop-count-section.tsx`
- `app/components/agents/plans/plan-loop-panel/loop-run-section.tsx`
- `app/components/agents/plans/plan-loop-panel/loop-while-section.tsx`
- `app/components/agents/plans/plan-loop-ports.tsx`
- `app/components/agents/plans/plan-loop-summary.ts`
- `app/components/agents/plans/plan-node-actions.tsx`
- `app/components/agents/plans/plan-node-card.tsx`
- `app/components/agents/plans/plan-node-configuration-fields.tsx`
- `app/components/agents/plans/plan-node-content-fields.tsx`
- `app/components/agents/plans/plan-node-dialog.tsx`
- `app/components/agents/plans/plan-node-execution-context.tsx`
- `app/components/agents/plans/plan-node-factory.ts`
- `app/components/agents/plans/plan-node-icon.tsx`
- `app/components/agents/plans/plan-node-palette.tsx`
- `app/components/agents/plans/plan-node-text.ts`
- `app/components/agents/plans/plan-node-warning.tsx`
- `app/components/agents/plans/plan-one-shot-notice.tsx`
- `app/components/agents/plans/plan-page.tsx`
- `app/components/agents/plans/plan-palette-button.tsx`
- `app/components/agents/plans/plan-palette-dialog.tsx`
- `app/components/agents/plans/plan-panel-controls.tsx`
- `app/components/agents/plans/plan-panel-details.tsx`
- `app/components/agents/plans/plan-panel-heading.tsx`
- `app/components/agents/plans/plan-panel-menu.tsx`
- `app/components/agents/plans/plan-panel-status-model.ts`
- `app/components/agents/plans/plan-panel-status.tsx`
- `app/components/agents/plans/plan-ports.tsx`
- `app/components/agents/plans/plan-recovery-panel.tsx`
- `app/components/agents/plans/plan-recovery/plan-failed-resume-dialog.tsx`
- `app/components/agents/plans/plan-recovery/plan-recovery-resume-dialog.tsx`
- `app/components/agents/plans/plan-recovery/plan-recovery-state.tsx`
- `app/components/agents/plans/plan-reload-button.tsx`
- `app/components/agents/plans/plan-remote-access-details.tsx`
- `app/components/agents/plans/plan-remote-history.tsx`
- `app/components/agents/plans/plan-resume-block-notice.tsx`
- `app/components/agents/plans/plan-revision-conflict.tsx`
- `app/components/agents/plans/plan-run-actions.tsx`
- `app/components/agents/plans/plan-run-command-key.ts`
- `app/components/agents/plans/plan-run-communication.tsx`
- `app/components/agents/plans/plan-run-log/plan-run-log-mark.tsx`
- `app/components/agents/plans/plan-run-log/plan-run-log-model.ts`
- `app/components/agents/plans/plan-run-log/plan-run-log.tsx`
- `app/components/agents/plans/plan-run-log/use-plan-run-log.ts`
- `app/components/agents/plans/plan-run-panel.tsx`
- `app/components/agents/plans/plan-run-status-model.ts`
- `app/components/agents/plans/plan-run-status.tsx`
- `app/components/agents/plans/plan-save-notice.tsx`
- `app/components/agents/plans/plan-script/plan-script-dialog.tsx`
- `app/components/agents/plans/plan-script/plan-script-fields.tsx`
- `app/components/agents/plans/plan-script/plan-script-inputs.tsx`
- `app/components/agents/plans/plan-script/plan-script-profile.ts`
- `app/components/agents/plans/plan-script/use-plan-script-form.ts`
- `app/components/agents/plans/plan-stack-dialog.tsx`
- `app/components/agents/plans/plan-stack-summary.ts`
- `app/components/agents/plans/plan-start-failure.tsx`
- `app/components/agents/plans/plan-start-owners.tsx`
- `app/components/agents/plans/plan-status-configuration.tsx`
- `app/components/agents/plans/plan-status-details.tsx`
- `app/components/agents/plans/plan-status-donut.tsx`
- `app/components/agents/plans/plan-status-header.tsx`
- `app/components/agents/plans/plan-status-history.tsx`
- `app/components/agents/plans/plan-status-pending.tsx`
- `app/components/agents/plans/plan-status-retry.tsx`
- `app/components/agents/plans/plan-status-sequence.tsx`
- `app/components/agents/plans/plan-status-todo-count.tsx`
- `app/components/agents/plans/plan-status-todos.tsx`
- `app/components/agents/plans/plan-status.tsx`
- `app/components/agents/plans/plan-step-sequence-actual.ts`
- `app/components/agents/plans/plan-step-sequence-context.ts`
- `app/components/agents/plans/plan-step-sequence-loop.ts`
- `app/components/agents/plans/plan-step-sequence-outlook.ts`
- `app/components/agents/plans/plan-step-sequence.ts`
- `app/components/agents/plans/plan-visible-polling.ts`
- `app/components/agents/plans/plan-workspace-cleanup.tsx`
- `app/components/agents/plans/plan-workspace-locks.tsx`
- `app/components/agents/plans/plan-workspace-locks/plan-forced-release.tsx`
- `app/components/agents/plans/plan-workspace-wait-model.ts`
- `app/components/agents/plans/use-plan-connections.ts`
- `app/components/agents/plans/use-plan-draft.ts`
- `app/components/agents/plans/use-plan-editor.ts`
- `app/components/agents/plans/use-plan-flow-connections.ts`
- `app/components/agents/plans/use-plan-flow-movement.ts`
- `app/components/agents/plans/use-plan-graph.ts`
- `app/components/agents/plans/use-plan-group-actions.ts`
- `app/components/agents/plans/use-plan-node-insertion.ts`
- `app/components/agents/plans/use-plan-node-palette.ts`
- `app/components/agents/plans/use-plan-palette-view.ts`
- `app/components/agents/plans/use-plan-pending-move.ts`
- `app/components/agents/plans/use-plan-poll.ts`
- `app/components/agents/plans/use-plan-recovery.ts`
- `app/components/agents/plans/use-plan-revision-state.ts`
- `app/components/agents/plans/use-plan-run.ts`
- `app/components/agents/plans/use-plan-save.ts`
- `app/components/agents/plans/use-plan-selection.ts`
- `app/components/agents/plans/use-plan-submission.ts`
- `app/components/agents/plans/use-plan-ticket-refresh.ts`
- `app/components/agents/runs/run-detail.tsx`
- `app/components/agents/runs/run-diagnosis-model.ts`
- `app/components/agents/runs/run-diagnosis-page.tsx`
- `app/components/agents/runs/run-error-badge.tsx`
- `app/components/agents/runs/run-failure-overview.tsx`
- `app/components/agents/runs/run-filters.tsx`
- `app/components/agents/runs/run-list.tsx`
- `app/components/agents/runs/run-logs-tab.tsx`
- `app/components/agents/runs/run-status-badge.tsx`
- `app/components/agents/runs/run-timeline-tab.tsx`
- `app/components/agents/runs/use-run-diagnosis-query.ts`

## Part 2 file list (185 files)

- `app/components/agents/badges/access-badge.tsx`
- `app/components/agents/badges/agent-model-badges.tsx`
- `app/components/agents/badges/execution-location-badge.tsx`
- `app/components/agents/badges/free-badge.tsx`
- `app/components/agents/badges/model-badge.tsx`
- `app/components/agents/badges/model-choice-badge.tsx`
- `app/components/agents/badges/reasoning-badge.tsx`
- `app/components/agents/badges/reasoning-sign.tsx`
- `app/components/agents/badges/run-branch-badge.tsx`
- `app/components/agents/definitions/page-agent-form.tsx`
- `app/components/agents/definitions/page-agent-load-error.tsx`
- `app/components/agents/definitions/page-agent-model-fields.tsx`
- `app/components/agents/definitions/page-agent-page.tsx`
- `app/components/agents/definitions/page-agent-sharing.tsx`
- `app/components/agents/definitions/use-page-agent-form.ts`
- `app/components/agents/model-picker.tsx`
- `app/components/agents/model-picker/model-catalog.ts`
- `app/components/agents/model-picker/model-field.tsx`
- `app/components/agents/model-picker/model-picker-panel.tsx`
- `app/components/agents/model-picker/model-picker-rows.tsx`
- `app/components/agents/model-picker/model-source-status.tsx`
- `app/components/agents/model-picker/tool-mark.tsx`
- `app/components/agents/model-picker/use-catalog-statuses.ts`
- `app/components/agents/model-picker/use-model-picker.ts`
- `app/components/agents/plans/plan-jump/plan-endpoint-dialog.tsx`
- `app/components/agents/plans/plan-jump/plan-entry-values.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-card.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-defaults.ts`
- `app/components/agents/plans/plan-jump/plan-jump-dialog-shell.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-dialog.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-model.ts`
- `app/components/agents/plans/plan-jump/plan-jump-out-fields.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-ports.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-run.tsx`
- `app/components/agents/plans/plan-jump/plan-jump-target-options.ts`
- `app/components/agents/plans/plan-jump/plan-jump-text.ts`
- `app/components/agents/plans/plan-jump/plan-signal-dialog.tsx`
- `app/components/agents/plans/plan-jump/plan-signal-run.tsx`
- `app/components/agents/plans/plan-jump/use-plan-jump-form.ts`
- `app/components/agents/plans/plan-management/plan-access-dialog.tsx`
- `app/components/agents/plans/plan-management/plan-access-model.ts`
- `app/components/agents/plans/plan-management/plan-access-teams.tsx`
- `app/components/agents/plans/plan-management/plan-context-fields.tsx`
- `app/components/agents/plans/plan-management/plan-context-model.ts`
- `app/components/agents/plans/plan-management/plan-create-dialog.tsx`
- `app/components/agents/plans/plan-management/plan-dialog-frame.tsx`
- `app/components/agents/plans/plan-management/plan-edit-dialog.tsx`
- `app/components/agents/plans/plan-management/plan-history-dialog.tsx`
- `app/components/agents/plans/plan-management/plan-management-dialogs.tsx`
- `app/components/agents/plans/plan-management/plan-one-shot-field.tsx`
- `app/components/agents/plans/plan-management/plan-script-approval-dialog.tsx`
- `app/components/agents/plans/plan-management/plan-settings-fields.tsx`
- `app/components/agents/plans/plan-management/use-plan-edit-settings.ts`
- `app/components/agents/plans/plan-management/use-plan-management.ts`
- `app/components/agents/plans/plan-management/use-plan-teams.ts`
- `app/components/agents/plans/plan-node-card/plan-agent-branching.tsx`
- `app/components/agents/plans/plan-node-card/plan-agent-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-agent-current-asset.tsx`
- `app/components/agents/plans/plan-node-card/plan-agent-fields.tsx`
- `app/components/agents/plans/plan-node-card/plan-agent-input.tsx`
- `app/components/agents/plans/plan-node-card/plan-agent-model.tsx`
- `app/components/agents/plans/plan-node-card/plan-asset-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-asset-format.ts`
- `app/components/agents/plans/plan-node-card/plan-asset-media.tsx`
- `app/components/agents/plans/plan-node-card/plan-asset-preview.tsx`
- `app/components/agents/plans/plan-node-card/plan-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-decision-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-decision-footer.tsx`
- `app/components/agents/plans/plan-node-card/plan-decision-output.tsx`
- `app/components/agents/plans/plan-node-card/plan-git-closeout-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-parameter-fields.tsx`
- `app/components/agents/plans/plan-node-card/plan-result-out.tsx`
- `app/components/agents/plans/plan-node-card/plan-run-notes.tsx`
- `app/components/agents/plans/plan-node-card/plan-script-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-script-profile.tsx`
- `app/components/agents/plans/plan-node-card/plan-source-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-stack-card.tsx`
- `app/components/agents/plans/plan-node-card/plan-stack-entries.tsx`
- `app/components/agents/plans/plan-node-card/plan-stack-file-drop.tsx`
- `app/components/agents/plans/plan-node-card/plan-stack-ports.tsx`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker.tsx`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/ticket-picker-filters.tsx`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/ticket-picker-list.tsx`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/ticket-picker-panel.tsx`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/ticket-picker-results.ts`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/use-ticket-picker-position.ts`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/use-ticket-picker.ts`
- `app/components/agents/plans/plan-node-card/plan-ticket-picker/use-ticket-time.ts`
- `app/components/agents/plans/plan-node-card/plan-value-input.tsx`
- `app/components/agents/plans/plan-node-card/plan-value-out.tsx`
- `app/components/agents/plans/plan-node-card/plan-value-preview.ts`
- `app/components/agents/plans/plan-node-card/use-plan-asset-upload.ts`
- `app/components/agents/plans/plan-node-card/use-plan-decision-source.ts`
- `app/components/agents/plans/plan-swarm/plan-swarm-activity.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-badges.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-card.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-execution.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-form.ts`
- `app/components/agents/plans/plan-swarm/plan-swarm-lane.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-memory-model.ts`
- `app/components/agents/plans/plan-swarm/plan-swarm-memory-settings.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-memory-tabs.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-memory.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-model-row.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-model.ts`
- `app/components/agents/plans/plan-swarm/plan-swarm-panel.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-run.tsx`
- `app/components/agents/plans/plan-swarm/plan-swarm-sections.tsx`
- `app/components/agents/plans/plan-swarm/use-plan-swarm-memory.ts`
- `app/components/agents/plans/plan-templates/plan-template-dialog.tsx`
- `app/components/agents/plans/plan-templates/plan-template-list.tsx`
- `app/components/agents/plans/plan-templates/plan-template-requests.ts`
- `app/components/agents/plans/plan-templates/plan-template-summary.ts`
- `app/components/agents/plans/plan-templates/use-plan-template-insertion.ts`
- `app/components/agents/plans/plan-templates/use-plan-template-list.ts`
- `app/components/agents/plans/plan-templates/use-plan-templates.ts`
- `app/components/agents/quotas/agents-page.tsx`
- `app/components/agents/quotas/antigravity-quota-card.tsx`
- `app/components/agents/quotas/antigravity-quota-window.tsx`
- `app/components/agents/quotas/claude-quota-card.tsx`
- `app/components/agents/quotas/codex-quota-card.tsx`
- `app/components/agents/quotas/openrouter-balance-dialog.tsx`
- `app/components/agents/quotas/openrouter-quota-card.tsx`
- `app/components/agents/quotas/openrouter-quota-content.tsx`
- `app/components/agents/quotas/openrouter-quota-format.ts`
- `app/components/agents/quotas/openrouter-quota-status.ts`
- `app/components/agents/quotas/quota-card-frame.tsx`
- `app/components/agents/quotas/quota-card-grid.tsx`
- `app/components/agents/quotas/quota-card-layout.ts`
- `app/components/agents/quotas/quota-card-order.ts`
- `app/components/agents/quotas/quota-card-pointer-drag.ts`
- `app/components/agents/quotas/quota-card-sort.ts`
- `app/components/agents/quotas/quota-card-state.ts`
- `app/components/agents/quotas/quota-forecast-details.tsx`
- `app/components/agents/quotas/quota-notice.tsx`
- `app/components/agents/quotas/quota-order-requests.ts`
- `app/components/agents/quotas/quota-order-state.ts`
- `app/components/agents/quotas/quota-placeholders.tsx`
- `app/components/agents/quotas/quota-requests.ts`
- `app/components/agents/quotas/quota-state.ts`
- `app/components/agents/quotas/quota-status-line.tsx`
- `app/components/agents/quotas/quota-status-presentation.ts`
- `app/components/agents/quotas/quota-time.ts`
- `app/components/agents/quotas/quota-window.tsx`
- `app/components/agents/quotas/use-quota-card-order.ts`
- `app/components/agents/quotas/use-quota-card-sort.ts`
- `app/components/agents/quotas/use-quota-keyboard-sort.ts`
- `app/components/agents/quotas/use-quota-sort-announcement.ts`
- `app/components/agents/quotas/zai-coding-plan-quota-card.tsx`
- `app/components/agents/workspaces/remote/console/console-activity.tsx`
- `app/components/agents/workspaces/remote/console/console-body.tsx`
- `app/components/agents/workspaces/remote/console/console-client.ts`
- `app/components/agents/workspaces/remote/console/console-heading.tsx`
- `app/components/agents/workspaces/remote/console/console-status.tsx`
- `app/components/agents/workspaces/remote/console/console-target.ts`
- `app/components/agents/workspaces/remote/console/console-view.ts`
- `app/components/agents/workspaces/remote/console/remote-console-panel.tsx`
- `app/components/agents/workspaces/remote/console/setup-progress.tsx`
- `app/components/agents/workspaces/remote/console/terminal-surface.ts`
- `app/components/agents/workspaces/remote/console/use-remote-console.ts`
- `app/components/agents/workspaces/remote/remote-action-message.tsx`
- `app/components/agents/workspaces/remote/remote-connection-dialog.tsx`
- `app/components/agents/workspaces/remote/remote-connection-fields.tsx`
- `app/components/agents/workspaces/remote/remote-connection-row.tsx`
- `app/components/agents/workspaces/remote/remote-connection-status.tsx`
- `app/components/agents/workspaces/remote/remote-connections-card.tsx`
- `app/components/agents/workspaces/remote/remote-field-style.ts`
- `app/components/agents/workspaces/remote/remote-field.tsx`
- `app/components/agents/workspaces/remote/remote-host-key.ts`
- `app/components/agents/workspaces/remote/remote-path-step.tsx`
- `app/components/agents/workspaces/remote/remote-secret-fields.tsx`
- `app/components/agents/workspaces/remote/remote-test-panel.tsx`
- `app/components/agents/workspaces/remote/remote-workspace-row.tsx`
- `app/components/agents/workspaces/remote/use-remote-connection-form.ts`
- `app/components/agents/workspaces/use-workspace-form.ts`
- `app/components/agents/workspaces/workspace-delete.tsx`
- `app/components/agents/workspaces/workspace-fields.tsx`
- `app/components/agents/workspaces/workspace-folder-browser.tsx`
- `app/components/agents/workspaces/workspace-folder-list.tsx`
- `app/components/agents/workspaces/workspace-folder-notice.tsx`
- `app/components/agents/workspaces/workspace-form.tsx`
- `app/components/agents/workspaces/workspace-page.tsx`
- `app/components/agents/workspaces/workspace-path-step.tsx`
- `app/components/agents/workspaces/workspace-row.tsx`
- `app/components/agents/workspaces/workspace-step.tsx`

## Excluded CSS module files (3 files)

- `app/components/agents/plans/plan-canvas.module.css`
- `app/components/agents/quotas/antigravity-quota-card.module.css`
- `app/components/agents/quotas/quota-loading.module.css`
