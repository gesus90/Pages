import { vi } from "vitest";

import type {
  PlanSession,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type {
  AcpResourceOptions,
  AcpResourceOwner,
  AcpResourceRecord,
} from "@/definition/AcpResource";
import type { WaitingRequest } from "./AcpAdmissionRequest";

/** Owner of a test session. */
export function acpOwner(
  instanceId: string,
  runId: string | null = "run-1",
): AcpResourceOwner {
  return {
    instanceId,
    userId: "user-1",
    provider: "codex_cli",
    runId,
    stepId: runId === null ? null : "step-1",
  };
}

/** Scheduler options with memory awareness switched on by default. */
export function acpOptions(
  overrides: Partial<AcpResourceOptions> = {},
): AcpResourceOptions {
  return {
    maxConcurrentAcpSessions: 2,
    memoryAwareScheduling: true,
    minimumAvailableMemory: 100,
    queueDiscipline: "fifo",
    ...overrides,
  };
}

/** A waiting request with spies for its callbacks. */
export function waitingRequest(
  instanceId: string,
  signal: AbortSignal = new AbortController().signal,
  runId: string | null = "run-1",
): WaitingRequest {
  return {
    owner: acpOwner(instanceId, runId),
    since: "2026-01-01T00:00:00.000Z",
    signal,
    resolve: vi.fn(),
    reject: vi.fn(),
    abort: vi.fn(),
  };
}

/** A stored lease record. */
export function acpRecord(
  instanceId: string,
  runId: string | null = "run-1",
): AcpResourceRecord {
  return {
    ...acpOwner(instanceId, runId),
    state: "starting",
    since: "2026-01-01T00:00:00.000Z",
    lifecycle: "reserved",
  };
}

/** A completed turn without output. */
export function sessionTurn(): PlanSessionTurn {
  return {
    output: "",
    sessionId: null,
    failure: null,
    errorCode: null,
    endedAt: "2026-01-01T00:00:00.000Z",
    permissionDenials: 0,
    effective: {},
    events: [],
  };
}

/** A session double whose optional members are supplied by the caller. */
export function sessionDouble(
  overrides: Partial<PlanSession> = {},
): PlanSession {
  return {
    turn: Promise.resolve(sessionTurn()),
    close: vi.fn(() =>
      Promise.resolve({
        exit: null,
        endedAt: "2026-01-01T00:00:00.000Z",
        leftovers: 0,
        isConfirmed: true,
      }),
    ),
    ...overrides,
  };
}
