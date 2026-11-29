import { beforeEach, describe, expect, it, vi } from "vitest";

import { hasInactiveRecordedUnit } from "@/backend/agents/cli/CliWorkerUnit";
import {
  hasEndedOwnedNamespace,
  previousBootNamespaceState,
} from "@/backend/agents/cli/CliOwnedNamespace";
import { readScopeSince } from "@/backend/agents/cli/CliProcessScan";
import { inspectManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";

import { leaseRecord } from "./AcpLeaseGroupBTestFixture";
import {
  classifyLease,
  isReleaseReason,
  isUnitBound,
  startedBeforeBoot,
} from "./AcpLeaseEvidence";

import type {
  AcpLeaseCheckReason,
  AcpLeaseLifecycle,
} from "@/definition/AcpResource";
import type { AcpLeaseEvidenceContext } from "./AcpLeaseEvidence";

vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  hasInactiveRecordedUnit: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  hasEndedOwnedNamespace: vi.fn(),
  previousBootNamespaceState: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  readScopeSince: vi.fn(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  inspectManagedLocalOwner: vi.fn(),
}));

const namespace = { pid: 1, uid: 2, start: 3, boot: "b" };
const context: AcpLeaseEvidenceContext = {
  isUnverifiedLocal: false,
  units: new Set(),
};

function sinceBoot(isBeforeBoot: boolean): void {
  vi.mocked(readScopeSince).mockResolvedValue({
    earliestStart: isBeforeBoot ? Number.POSITIVE_INFINITY : 1,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(inspectManagedLocalOwner).mockReturnValue(null);
  vi.mocked(previousBootNamespaceState).mockResolvedValue("current");
  sinceBoot(false);
});

describe("helpers", () => {
  it("recognizes release reasons", () => {
    expect(isReleaseReason("unit_ended")).toBe(true);
    expect(isReleaseReason("process_alive")).toBe(false);
  });

  it("recognizes unit-bound leases", () => {
    expect(
      isUnitBound(leaseRecord({ workerUnit: "u", lifecycle: "process" })),
    ).toBe(true);
    expect(
      isUnitBound(leaseRecord({ workerUnit: "u", lifecycle: "spawning" })),
    ).toBe(true);
    expect(
      isUnitBound(leaseRecord({ workerUnit: "u", lifecycle: "reserved" })),
    ).toBe(false);
    expect(isUnitBound(leaseRecord({ lifecycle: "process" }))).toBe(false);
  });

  it("detects a start before the current boot", async () => {
    sinceBoot(true);
    expect(await startedBeforeBoot("s")).toBe(true);
    sinceBoot(false);
    expect(await startedBeforeBoot("s")).toBe(false);
  });
});

describe("classifyLease after a boot change", () => {
  const withNamespace = leaseRecord({ namespace });

  it("keeps a lease whose supervisor still lives", async () => {
    vi.mocked(previousBootNamespaceState).mockResolvedValue("alive");
    expect(await classifyLease(withNamespace, context)).toBe("process_alive");
  });

  it("keeps a lease with a running unit", async () => {
    vi.mocked(previousBootNamespaceState).mockResolvedValue("dead");
    const units = new Set(["pages-acp-lease-1-a"]);
    expect(await classifyLease(withNamespace, { ...context, units })).toBe(
      "unit_active",
    );
  });

  it("fails when units are unreadable", async () => {
    vi.mocked(previousBootNamespaceState).mockResolvedValue("dead");
    await expect(
      classifyLease(leaseRecord({ namespace, workerUnit: "u" }), {
        ...context,
        units: null,
      }),
    ).rejects.toThrow("unreadable");
  });

  it("checks the recorded unit of the namespace", async () => {
    vi.mocked(previousBootNamespaceState).mockResolvedValue("dead");
    const record = leaseRecord({ namespace: { ...namespace, unit: "u" } });
    vi.mocked(hasInactiveRecordedUnit).mockResolvedValueOnce(false);
    expect(await classifyLease(record, context)).toBe("unit_active");
    vi.mocked(hasInactiveRecordedUnit).mockResolvedValueOnce(true);
    expect(await classifyLease(record, context)).toBe("previous_boot");
    expect(
      await classifyLease(withNamespace, { ...context, units: null }),
    ).toBe("previous_boot");
  });
});

describe("classifyLease on the current boot", () => {
  it("keeps unverified and managed owners", async () => {
    expect(
      await classifyLease(leaseRecord(), {
        ...context,
        isUnverifiedLocal: true,
      }),
    ).toBe("owner_unverified");
    vi.mocked(inspectManagedLocalOwner).mockReturnValue("owned");
    expect(await classifyLease(leaseRecord(), context)).toBe("owner_managed");
  });

  it("classifies the namespace", async () => {
    const record = leaseRecord({ namespace });
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValueOnce(false);
    expect(await classifyLease(record, context)).toBe("process_alive");
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(true);
    expect(
      await classifyLease(record, {
        ...context,
        units: new Set(["pages-acp-lease-1-x"]),
      }),
    ).toBe("unit_active");
    expect(await classifyLease(record, context)).toBe("namespace_ended");
    await expect(
      classifyLease(leaseRecord({ namespace: { ...namespace, unit: "u" } }), {
        ...context,
        units: null,
      }),
    ).rejects.toThrow("unreadable");
    expect(await classifyLease(record, { ...context, units: null })).toBe(
      "namespace_ended",
    );
  });

  it("releases a lease its managed owner released", async () => {
    vi.mocked(inspectManagedLocalOwner).mockReturnValue("released");
    expect(await classifyLease(leaseRecord(), context)).toBe("owner_released");
  });

  it("keeps a lease with a running unit", async () => {
    const units = new Set(["pages-acp-lease-1-x"]);
    expect(await classifyLease(leaseRecord(), { ...context, units })).toBe(
      "unit_active",
    );
  });

  it("classifies unit-bound leases", async () => {
    const bound = leaseRecord({ workerUnit: "u", lifecycle: "process" });
    expect(await classifyLease(bound, context)).toBe("unit_inactive");
    await expect(
      classifyLease(bound, { ...context, units: null }),
    ).rejects.toThrow("unreadable");
  });

  it("classifies leases without identity", async () => {
    const reason = (
      lifecycle: AcpLeaseLifecycle | undefined,
    ): Promise<AcpLeaseCheckReason> =>
      classifyLease(leaseRecord({ lifecycle }), context);
    expect(await reason("not_spawned")).toBe("not_spawned");
    expect(await reason("reserved")).toBe("start_interrupted");
    expect(await reason("spawning")).toBe("start_unconfirmed");
    expect(await reason(undefined)).toBe("legacy_unproven");
    sinceBoot(true);
    expect(await reason("reserved")).toBe("previous_boot");
  });

  it("proves an end through the unit history", async () => {
    const journal = vi.fn(async () => true);
    const withJournal = { ...context, journal };
    expect(
      await classifyLease(leaseRecord({ lifecycle: "spawning" }), withJournal),
    ).toBe("unit_ended");
    journal.mockResolvedValue(false);
    expect(
      await classifyLease(leaseRecord({ lifecycle: "spawning" }), withJournal),
    ).toBe("start_unconfirmed");
    expect(
      await classifyLease(leaseRecord({ lifecycle: "reserved" }), withJournal),
    ).toBe("start_interrupted");
    expect(
      await classifyLease(leaseRecord({ lifecycle: "spawning" }), {
        ...withJournal,
        units: null,
      }),
    ).toBe("start_unconfirmed");
  });
});
