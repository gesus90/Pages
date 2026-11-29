import { vi } from "vitest";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type {
  AcpRecoveryScope,
  AcpResourceRecord,
} from "@/definition/AcpResource";

/** Builds a lease record in the state of an unconfirmed lease unless overridden. */
export function leaseRecord(
  instanceId: string,
  overrides: Partial<AcpResourceRecord> = {},
): AcpResourceRecord {
  return {
    instanceId,
    userId: "user-1",
    provider: "codex_cli",
    runId: null,
    stepId: null,
    state: "cleanup_failed",
    since: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export const TEST_SCOPE: AcpRecoveryScope = "plans";

/** A live session double that never settles. */
export function planSession(): PlanSession {
  return {
    turn: new Promise(() => undefined),
    close: vi.fn<PlanSession["close"]>(),
  };
}

/** Reads a lease the test put in place; a missing one is a test error. */
export function leaseOf(
  leases: ReadonlyMap<string, AcpResourceRecord>,
  instanceId: string,
): AcpResourceRecord {
  const record = leases.get(instanceId);
  if (!record) throw new Error(`Missing lease ${instanceId}`);
  return record;
}
