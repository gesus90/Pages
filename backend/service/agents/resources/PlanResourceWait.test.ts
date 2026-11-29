import { describe, expect, it, vi } from "vitest";

import { persistPlanResourceWaits } from "./PlanResourceWait";

import type { ActivePlanRun } from "../AgentPlanRunState";

function activeRun(
  id: string,
  status: string,
  waitReason?: string,
): ActivePlanRun {
  return { view: { id, status, waitReason } } as unknown as ActivePlanRun;
}

describe("persistPlanResourceWaits", () => {
  it("persists a changed reason and clears reasons of inactive runs", async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const waiting = activeRun("a", "running");
    const same = activeRun("b", "running", "memory");
    const finished = activeRun("c", "completed", "memory");
    await persistPlanResourceWaits(
      [waiting, same, finished],
      [
        { runId: "a", reason: "capacity" },
        { runId: "b", reason: "memory" },
        { runId: "c", reason: "memory" },
      ] as never,
      { update },
    );
    expect(update).toHaveBeenCalledTimes(2);
    expect(waiting.view.waitReason).toBe("capacity");
    expect(finished.view.waitReason).toBeUndefined();
    expect(same.view.waitReason).toBe("memory");
  });
});
