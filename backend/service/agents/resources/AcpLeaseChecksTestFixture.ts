import { vi } from "vitest";

import { leaseRecord, TEST_SCOPE } from "./AcpLeaseTestFixture";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { AcpLeaseCheckHost } from "./AcpLeaseChecks";
import type { AcpLeaseRelease, AcpResourceStore } from "./AcpResourceStore";

export interface ChecksSetup {
  readonly host: AcpLeaseCheckHost;
  readonly store: {
    -readonly [Key in keyof AcpResourceStore]: AcpResourceStore[Key];
  };
  readonly stored: AcpResourceRecord[];
  readonly active: Map<string, AcpResourceRecord>;
  readonly sessions: Map<string, PlanSession>;
  readonly pausedRuns: Set<string>;
  readonly unverified: Set<string>;
  readonly wake: ReturnType<typeof vi.fn<() => void>>;
  readonly releaseUncertain: ReturnType<
    typeof vi.fn<(instanceId: string) => Promise<AcpLeaseRelease>>
  >;
  readonly recordCheck: ReturnType<
    typeof vi.fn<NonNullable<AcpResourceStore["recordCheck"]>>
  >;
}

/** Builds a scheduler double whose leases are both stored and active. */
export function checksSetup(
  records: readonly AcpResourceRecord[] = [leaseRecord("a")],
): ChecksSetup {
  const stored = [...records];
  const active = new Map(records.map((record) => [record.instanceId, record]));
  const sessions = new Map<string, PlanSession>();
  const pausedRuns = new Set<string>();
  const unverified = new Set<string>();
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
  const store: ChecksSetup["store"] = {
    list: vi.fn(() => Promise.resolve([...stored])),
    save: vi.fn<AcpResourceStore["save"]>(),
    remove: vi.fn((instanceId: string) => {
      drop(instanceId);
      return Promise.resolve();
    }),
    releaseUncertain,
    recordCheck,
  };
  const host: AcpLeaseCheckHost = {
    store,
    scope: TEST_SCOPE,
    active,
    sessions,
    pausedRuns,
    unverifiedLocal: () => unverified,
    owns: () => true,
    persist: (task) => task(),
    wake,
  };
  return {
    host,
    store,
    stored,
    active,
    sessions,
    pausedRuns,
    unverified,
    wake,
    releaseUncertain,
    recordCheck,
  };
}
