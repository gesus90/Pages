import { describe, expect, it } from "vitest";

import { MAX_ACP_SESSIONS } from "@/definition/AcpResource";

import {
  acpAdmissionCap,
  acpRequestWaitReason,
  buildAcpResourceSnapshot,
  isAcpRequestPaused,
} from "./AcpResourceSnapshot";
import {
  acpOptions,
  acpRecord,
  waitingRequest,
} from "./AcpAdmissionGroupTestFixture";

import type { AcpWaitReasonInput } from "./AcpResourceSnapshot";
import type { AcpLeaseChecks } from "./AcpLeaseChecks";

function reasonInput(
  overrides: Partial<AcpWaitReasonInput> = {},
): AcpWaitReasonInput {
  return {
    isPaused: false,
    isReady: true,
    problem: null,
    activeCount: 0,
    cap: 1,
    options: acpOptions({ memoryAwareScheduling: false }),
    availableMemory: null,
    ...overrides,
  };
}

describe("acpAdmissionCap", () => {
  it("maps zero to the environment ceiling", () => {
    expect(acpAdmissionCap(acpOptions({ maxConcurrentAcpSessions: 0 }))).toBe(
      MAX_ACP_SESSIONS,
    );
    expect(acpAdmissionCap(acpOptions({ maxConcurrentAcpSessions: 3 }))).toBe(
      3,
    );
  });
});

describe("isAcpRequestPaused", () => {
  it("only pauses requests of a paused run", () => {
    const paused = new Set(["run-1"]);
    expect(isAcpRequestPaused(paused, waitingRequest("a"))).toBe(true);
    expect(
      isAcpRequestPaused(paused, waitingRequest("a", undefined, "r2")),
    ).toBe(false);
    expect(
      isAcpRequestPaused(paused, waitingRequest("a", undefined, null)),
    ).toBe(false);
  });
});

describe("acpRequestWaitReason", () => {
  it("ranks the reasons", () => {
    expect(acpRequestWaitReason(reasonInput({ isPaused: true }))).toBe(
      "paused",
    );
    expect(acpRequestWaitReason(reasonInput({ isReady: false }))).toBe(
      "recovery",
    );
    expect(acpRequestWaitReason(reasonInput({ problem: "storage" }))).toBe(
      "scheduler_error",
    );
    expect(acpRequestWaitReason(reasonInput({ activeCount: 1 }))).toBe(
      "capacity",
    );
    expect(
      acpRequestWaitReason(
        reasonInput({ options: acpOptions(), availableMemory: 1 }),
      ),
    ).toBe("memory");
    expect(acpRequestWaitReason(reasonInput())).toBe("capacity");
  });
});

describe("buildAcpResourceSnapshot", () => {
  it("describes active leases and waiting requests", () => {
    const checks = {
      summary: () => null,
      describe: (record: { instanceId: string }) => ({
        instanceId: record.instanceId,
      }),
    } as unknown as AcpLeaseChecks;
    const options = acpOptions({ memoryAwareScheduling: false });
    const snapshot = buildAcpResourceSnapshot(checks, {
      options,
      limitSource: "config",
      availableMemory: null,
      problem: null,
      isReady: true,
      active: [acpRecord("x")],
      waiting: [waitingRequest("a")],
      pausedRuns: new Set(["run-1"]),
      cap: 1,
    });
    expect(snapshot.active).toEqual([{ instanceId: "x" }]);
    expect(snapshot.waiting[0]).toMatchObject({
      instanceId: "a",
      reason: "paused",
      since: "2026-01-01T00:00:00.000Z",
    });
    expect(snapshot.options).toBe(options);
  });
});
