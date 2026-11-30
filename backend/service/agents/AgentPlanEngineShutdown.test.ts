import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DatabaseUnavailableError } from "@/backend/database/executor/DatabaseExecutorErrors";

import {
  STOP_WAIT_MILLISECONDS,
  drainPlanExecutions,
  shutdownPlanEngine,
} from "./AgentPlanEngineShutdown";

import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { PlanEngineShutdownInput } from "./AgentPlanEngineShutdown";
import type { ActivePlanRun } from "./AgentPlanRunState";

const mocks = vi.hoisted(() => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: mocks.logEvent,
  logCaughtError: mocks.logCaughtError,
  withLogContext: (unusedFacts: object, work: () => unknown) => work(),
}));

function activeWith(controller: AbortController): ActivePlanRun {
  return {
    groupCloseout: "open",
    hasPersistenceFailure: false,
    dispatched: new Set(),
    controllers: new Map([["node", controller]]),
    executions: new Set(),
    snapshot: readPlanSnapshot({
      plan: { id: "plan", nodes: [], edges: [] },
      steps: [],
    }),
    view: {
      id: "run",
      planId: "plan",
      planName: "Plan",
      planRevision: 1,
      userId: "user",
      startedAt: "2026-01-01T00:00:00Z",
      status: "running",
      stopRequested: false,
      steps: [],
    },
  };
}

function inputOf(
  overrides: Partial<PlanEngineShutdownInput> = {},
): PlanEngineShutdownInput {
  return {
    active: new Map(),
    pending: new Set(),
    interrupt: vi.fn(async () => {}),
    pump: vi.fn(async () => {}),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

it("interrupts every active run, drains and pumps once", async () => {
  const input = inputOf({
    active: new Map([
      ["a", activeWith(new AbortController())],
      ["b", activeWith(new AbortController())],
    ]),
  });
  await shutdownPlanEngine(input);
  expect(input.interrupt).toHaveBeenCalledWith("a");
  expect(input.interrupt).toHaveBeenCalledWith("b");
  expect(input.pump).toHaveBeenCalledTimes(1);
});

it("aborts the executions of a run whose interruption could not be saved and still attempts the others", async () => {
  const failing = new AbortController();
  const failure = new DatabaseUnavailableError();
  const interrupt = vi.fn(async (id: string) => {
    if (id === "a") throw failure;
  });
  const input = inputOf({
    active: new Map([
      ["a", activeWith(failing)],
      ["b", activeWith(new AbortController())],
    ]),
    interrupt,
  });
  await expect(shutdownPlanEngine(input)).rejects.toBe(failure);
  expect(failing.signal.aborted).toBe(true);
  expect(interrupt).toHaveBeenCalledTimes(2);
  expect(mocks.logEvent).toHaveBeenCalledTimes(1);
});

it("handles a failing interruption of a run that is no longer active", async () => {
  const active = new Map([["a", activeWith(new AbortController())]]);
  const failure = new Error("gone");
  const input = inputOf({
    active,
    interrupt: vi.fn(async (id: string) => {
      active.delete(id);
      throw failure;
    }),
  });
  await expect(shutdownPlanEngine(input)).rejects.toBe(failure);
});

it("reports a failing pump together with an interruption failure", async () => {
  const pumpFailure = new Error("pump");
  const input = inputOf({
    active: new Map([["a", activeWith(new AbortController())]]),
    interrupt: vi.fn(async () => {
      throw new Error("interrupt");
    }),
    pump: vi.fn(async () => {
      throw pumpFailure;
    }),
  });
  await expect(shutdownPlanEngine(input)).rejects.toBeInstanceOf(
    AggregateError,
  );
  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "AgentPlanRunEngine",
    pumpFailure,
  );
});

it("fails when the executions do not end in time", async () => {
  vi.useFakeTimers();
  const never = new Promise<void>(() => undefined);
  const result = shutdownPlanEngine(inputOf({ pending: new Set([never]) }));
  const assertion = expect(result).rejects.toThrow(
    "Agent plan shutdown timed out; reservations remain held.",
  );
  await vi.advanceTimersByTimeAsync(STOP_WAIT_MILLISECONDS);
  await assertion;
});

it("reports whether pending executions ended within the wait", async () => {
  expect(await drainPlanExecutions(new Set([Promise.resolve()]))).toBe(true);
});
