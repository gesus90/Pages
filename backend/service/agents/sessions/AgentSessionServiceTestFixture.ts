import { vi } from "vitest";

import { AgentSessionService } from "./AgentSessionService";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentSessionKey } from "@/definition/AgentSessionJournal";
import type { AgentSessionAttempt } from "./AgentSessionAttempts";
import type { AgentSessionServiceDependencies } from "./AgentSessionService";

export const KEY: AgentSessionKey = {
  planId: "plan",
  runId: "run",
  stepId: "step",
  attemptId: "attempt",
};

/** A run in the given status. */
export function runOf(
  status: string = "running",
  fields: Record<string, unknown> = {},
): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    userId: "user",
    status,
    stopRequested: false,
    steps: [],
    ...fields,
  } as unknown as AgentPlanRun;
}

/** An attempt of the key's node. */
export function attemptOf(
  step: Record<string, unknown> = {},
  record: Record<string, unknown> = {},
  isLegacy = false,
): AgentSessionAttempt {
  return {
    key: KEY,
    step: { status: "running", ...step },
    record: {
      runner: "codex",
      instanceId: "instance",
      sessionId: null,
      startedAt: null,
      endedAt: null,
      ...record,
    },
    isLegacy,
  } as unknown as AgentSessionAttempt;
}

/** The dependency doubles of a service. */
export function dependenciesOf(
  overrides: Partial<AgentSessionServiceDependencies> = {},
): AgentSessionServiceDependencies {
  return {
    runs: {
      run: vi.fn(async () => runOf()),
      stop: vi.fn(async () => runOf("stopping")),
    },
    store: {
      findAttempt: vi.fn(async () => null),
      listRunUsage: vi.fn(async () => []),
      listMessages: vi.fn(async () => []),
    },
    journal: {
      page: vi.fn(async () => ({ events: [] })),
      follow: vi.fn(() => () => undefined),
      append: vi.fn(async () => undefined),
    },
    inbox: {
      send: vi.fn(),
      deliverNow: vi.fn(),
      turnStarted: vi.fn(),
      turnEnded: vi.fn(),
    },
    clock: () => "now",
    ...overrides,
  } as unknown as AgentSessionServiceDependencies;
}

/** A service over doubles. */
export function serviceOf(
  overrides: Partial<AgentSessionServiceDependencies> = {},
): {
  service: AgentSessionService;
  dependencies: AgentSessionServiceDependencies;
} {
  const dependencies = dependenciesOf(overrides);
  return { service: new AgentSessionService(dependencies), dependencies };
}
