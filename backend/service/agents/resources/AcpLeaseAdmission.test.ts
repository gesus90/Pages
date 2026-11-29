import { describe, expect, it, vi } from "vitest";

import { AcpLeaseAdmission } from "./AcpLeaseAdmission";
import { leaseRecord, memoryStore } from "./AcpLeaseGroupBTestFixture";

import type {
  AcpResourceOptions,
  AcpResourceRecord,
  AcpResourceSnapshot,
} from "@/definition/AcpResource";

type ActiveLease = AcpResourceSnapshot["active"][number];

const chatLease = leaseRecord({ instanceId: "chat", runId: null });
const planLease = leaseRecord({ instanceId: "plan", runId: "run-1" });
const options: AcpResourceOptions = {
  maxConcurrentAcpSessions: 2,
  memoryAwareScheduling: false,
  minimumAvailableMemory: 0,
  queueDiscipline: "fifo",
};

describe("AcpLeaseAdmission", () => {
  it("recovers only the leases of its scope", async () => {
    const store = memoryStore([chatLease, planLease]);
    const names = async (scope: "all" | "plans" | "chat"): Promise<string[]> =>
      (await new AcpLeaseAdmission(store, scope).recoverable()).map(
        (record) => record.instanceId,
      );
    expect(await names("all")).toEqual(["chat", "plan"]);
    expect(await names("plans")).toEqual(["plan"]);
    expect(await names("chat")).toEqual(["chat"]);
    expect(new AcpLeaseAdmission(store, "chat").recoveryScope()).toBe("chat");
  });

  it("reserves through the store or saves directly", async () => {
    const plain = memoryStore();
    expect(
      await new AcpLeaseAdmission(plain, "all").reserve(planLease, 1),
    ).toBe(true);
    expect(plain.save).toHaveBeenCalledWith(planLease);
    const tryReserve = vi.fn(async () => false);
    const atomic = { ...memoryStore(), tryReserve };
    expect(
      await new AcpLeaseAdmission(atomic, "all").reserve(planLease, 3),
    ).toBe(false);
    expect(tryReserve).toHaveBeenCalledWith(planLease, 3);
  });

  it("reads persisted options only when a reader exists", async () => {
    const stored = { ...options, maxConcurrentAcpSessions: 5 };
    const store = memoryStore();
    expect(await new AcpLeaseAdmission(store, "all").options(options)).toBe(
      options,
    );
    expect(
      await new AcpLeaseAdmission(store, "all", async () => stored).options(
        options,
      ),
    ).toBe(stored);
  });

  it("describes all leases and resolves run names when supported", async () => {
    const store = memoryStore([chatLease, planLease, planLease]);
    const describeRecord = (record: AcpResourceRecord): ActiveLease => ({
      ...record,
      isPaused: false,
    });
    expect(
      await new AcpLeaseAdmission(store, "all").records(describeRecord),
    ).toEqual({
      active: [
        describeRecord(chatLease),
        describeRecord(planLease),
        describeRecord(planLease),
      ],
      runs: [],
    });
    const runReferences = vi.fn(async () => []);
    await new AcpLeaseAdmission({ ...store, runReferences }, "all").records(
      describeRecord,
    );
    expect(runReferences).toHaveBeenCalledWith(["run-1"]);
  });
});
