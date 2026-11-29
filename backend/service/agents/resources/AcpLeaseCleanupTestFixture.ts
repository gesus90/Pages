import { vi } from "vitest";

import { leaseRecord, TEST_SCOPE } from "./AcpLeaseTestFixture";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { AcpResourceRecord } from "@/definition/AcpResource";
import type {
  AcpLeaseCleanupEvidence,
  AcpLeaseCleanupHost,
} from "./AcpLeaseCleanup";
import type { AcpLeaseRelease, AcpResourceStore } from "./AcpResourceStore";

export interface CleanupSetup {
  readonly host: AcpLeaseCleanupHost;
  readonly store: {
    -readonly [Key in keyof AcpResourceStore]: AcpResourceStore[Key];
  };
  readonly stored: AcpResourceRecord[];
  readonly active: Map<string, AcpResourceRecord>;
  readonly sessions: Map<string, PlanSession>;
  readonly pausedRuns: Set<string>;
  readonly opening: Set<string>;
  readonly wake: ReturnType<typeof vi.fn<() => void>>;
  readonly releaseUncertain: ReturnType<
    typeof vi.fn<(instanceId: string) => Promise<AcpLeaseRelease>>
  >;
  readonly recordCheck: ReturnType<
    typeof vi.fn<NonNullable<AcpResourceStore["recordCheck"]>>
  >;
  readonly evidence: {
    readonly units: ReturnType<typeof vi.fn<AcpLeaseCleanupEvidence["units"]>>;
    readonly journal: ReturnType<
      typeof vi.fn<AcpLeaseCleanupEvidence["journal"]>
    >;
    readonly classify: ReturnType<
      typeof vi.fn<AcpLeaseCleanupEvidence["classify"]>
    >;
  };
}

/** Builds a scheduler double whose leases are both stored and active. */
export function cleanupSetup(
  records: readonly AcpResourceRecord[] = [leaseRecord("a")],
): CleanupSetup {
  const stored = [...records];
  const active = new Map(records.map((record) => [record.instanceId, record]));
  const sessions = new Map<string, PlanSession>();
  const pausedRuns = new Set<string>();
  const opening = new Set<string>();
  const wake = vi.fn<() => void>();
  const drop = (instanceId: string): void => {
    const kept = stored.filter((entry) => entry.instanceId !== instanceId);
    stored.splice(0, stored.length, ...kept);
  };
  const releaseUncertain = vi.fn((instanceId: string) => {
    drop(instanceId);
    return Promise.resolve<AcpLeaseRelease>("released");
  });
  const recordCheck = vi.fn<NonNullable<AcpResourceStore["recordCheck"]>>(() =>
    Promise.resolve(),
  );
  const store: CleanupSetup["store"] = {
    list: vi.fn(() => Promise.resolve([...stored])),
    save: vi.fn<AcpResourceStore["save"]>(),
    remove: vi.fn((instanceId: string) => {
      drop(instanceId);
      return Promise.resolve();
    }),
    releaseUncertain,
    recordCheck,
  };
  const host: AcpLeaseCleanupHost = {
    store,
    scope: TEST_SCOPE,
    active,
    sessions,
    pausedRuns,
    isOpening: (instanceId) => opening.has(instanceId),
    isUnverifiedLocal: () => false,
    owns: () => true,
    persist: (task) => task(),
    wake,
  };
  const evidence = {
    units: vi.fn<AcpLeaseCleanupEvidence["units"]>(() =>
      Promise.resolve(new Set<string>()),
    ),
    journal: vi.fn<AcpLeaseCleanupEvidence["journal"]>(() =>
      Promise.resolve(new Map<string, boolean>()),
    ),
    classify: vi.fn<AcpLeaseCleanupEvidence["classify"]>(() =>
      Promise.resolve("unit_ended"),
    ),
  };
  return {
    host,
    store,
    stored,
    active,
    sessions,
    pausedRuns,
    opening,
    wake,
    releaseUncertain,
    recordCheck,
    evidence,
  };
}
