import { describe, expect, it, vi } from "vitest";

import { forceReleaseAcpRun, releaseAcpForResume } from "./AcpRunRelease";
import {
  acpRecord,
  sessionDouble,
  waitingRequest,
} from "./AcpAdmissionGroupTestFixture";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { AcpResourceStore } from "./AcpResourceStore";

describe("forceReleaseAcpRun", () => {
  it("aborts waiters and finishes leases of the run", async () => {
    const mine = waitingRequest("w1");
    const theirs = waitingRequest("w2", undefined, "run-2");
    const finish = vi.fn((id: string) => Promise.resolve(id !== "bad"));
    const pausedRuns = new Set(["run-1"]);
    const active = new Map<string, AcpResourceRecord>([
      ["a", acpRecord("a")],
      ["other", acpRecord("other", "run-2")],
    ]);
    const released = await forceReleaseAcpRun("run-1", {
      active,
      waiting: [mine, theirs],
      pausedRuns,
      finish,
    });
    expect(released).toBe(true);
    expect(mine.abort).toHaveBeenCalledOnce();
    expect(theirs.abort).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith("a", true);
    expect(pausedRuns.size).toBe(0);
  });

  it("reports an unreleased lease", async () => {
    const released = await forceReleaseAcpRun("run-1", {
      active: new Map([["a", acpRecord("a")]]),
      waiting: [],
      pausedRuns: new Set(),
      finish: () => Promise.resolve(false),
    });
    expect(released).toBe(false);
  });
});

describe("releaseAcpForResume", () => {
  it("removes stored and active leases of the run and wakes", async () => {
    const store = {
      list: vi.fn(() =>
        Promise.resolve([acpRecord("stored"), acpRecord("keep", "run-2")]),
      ),
      remove: vi.fn(() => Promise.resolve()),
    } as unknown as AcpResourceStore;
    const active = new Map<string, AcpResourceRecord>([
      ["live", acpRecord("live")],
    ]);
    const sessions = new Map<string, PlanSession>([["live", sessionDouble()]]);
    const wake = vi.fn();
    await releaseAcpForResume("run-1", {
      store,
      active,
      sessions,
      persist: (task) => task(),
      wake,
    });
    expect(store.remove).toHaveBeenCalledTimes(2);
    expect(store.remove).not.toHaveBeenCalledWith("keep");
    expect(active.size).toBe(0);
    expect(sessions.size).toBe(0);
    expect(wake).toHaveBeenCalledOnce();
  });
});
