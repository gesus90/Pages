import { beforeEach, describe, expect, it, vi } from "vitest";

import { controlOwnedNamespace } from "@/backend/agents/cli/CliNamespaceControl";

import {
  controlAcpRun,
  isPausedWaiting,
  schedulerSnapshot,
} from "./AcpSchedulerViews";
import {
  acpOptions,
  acpOwner,
  waitingRequest,
} from "./AcpAdmissionGroupTestFixture";

import type { AcpResourceRecord } from "@/definition/AcpResource";

vi.mock("@/backend/agents/cli/CliNamespaceControl", () => ({
  controlOwnedNamespace: vi.fn().mockResolvedValue(undefined),
}));

function record(runId: string, namespace?: string): AcpResourceRecord {
  return {
    instanceId: runId,
    runId,
    namespace,
  } as unknown as AcpResourceRecord;
}

describe("isPausedWaiting", () => {
  it("matches only requests of paused runs", () => {
    const paused = new Set(["run-1"]);
    expect(isPausedWaiting(waitingRequest("a"), paused)).toBe(true);
    expect(
      isPausedWaiting(waitingRequest("a", undefined, "run-2"), paused),
    ).toBe(false);
    expect(isPausedWaiting(waitingRequest("a", undefined, null), paused)).toBe(
      false,
    );
  });
});

describe("controlAcpRun", () => {
  beforeEach(() => {
    vi.mocked(controlOwnedNamespace).mockClear();
  });

  it("controls the namespaces of the run's leases only", async () => {
    await controlAcpRun(
      [record("r1", "ns"), record("r1"), record("r2", "other")],
      "r1",
      "pause",
    );
    expect(controlOwnedNamespace).toHaveBeenCalledTimes(1);
    expect(controlOwnedNamespace).toHaveBeenCalledWith("ns", "pause");
  });
});

describe("schedulerSnapshot", () => {
  it("describes active leases and waiting requests", () => {
    const request = waitingRequest("w");
    const snapshot = schedulerSnapshot({
      state: {
        options: acpOptions(),
        limitSource: "default",
        availableMemory: 1,
        problem: null,
      },
      active: [record("r1")],
      waiting: [request],
      describe: (entry) => ({ ...entry, isPaused: false }),
      reason: () => "memory",
    });
    expect(snapshot.active).toEqual([{ ...record("r1"), isPaused: false }]);
    expect(snapshot.waiting).toEqual([
      { ...acpOwner("w"), since: request.since, reason: "memory" },
    ]);
    expect(snapshot.availableMemory).toBe(1);
  });
});
