import { vi } from "vitest";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { AcpResourceStore } from "./AcpResourceStore";

/** A lease record with fixed ownership facts and optional overrides. */
export function leaseRecord(
  overrides: Partial<AcpResourceRecord> = {},
): AcpResourceRecord {
  return {
    instanceId: "lease-1",
    userId: "user-1",
    provider: "codex_cli",
    runId: "run-1",
    stepId: "step-1",
    state: "running",
    since: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** A store double that keeps its records in memory. */
export function memoryStore(
  records: readonly AcpResourceRecord[] = [],
): AcpResourceStore {
  return {
    list: vi.fn(async () => records),
    save: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  };
}

/** A session double whose closeout reports the given confirmation. */
export function closingSession(isConfirmed: boolean): PlanSession {
  return {
    turn: new Promise(() => undefined),
    close: vi.fn(async () => ({
      exit: null,
      endedAt: "2026-01-01T00:00:00.000Z",
      leftovers: 0,
      isConfirmed,
    })),
  };
}
