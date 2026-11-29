import { describe, expect, it, vi } from "vitest";

import { readRunForReading } from "./RunReading";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { ReadableRun } from "./AgentPlanRunTeamReader";

const run = stub<AgentPlanRun>({ id: "r1", userId: "u1" });

describe("readRunForReading", () => {
  it("uses the team-wide rule when the plan service has one", async () => {
    const readable = stub<ReadableRun>({ run });
    const readableRun = vi.fn().mockResolvedValue(readable);
    const plans = { run: vi.fn(), readableRun };

    await expect(readRunForReading(plans, "u2", "r1")).resolves.toBe(readable);
    expect(readableRun).toHaveBeenCalledWith("u2", "r1");
    expect(plans.run).not.toHaveBeenCalled();
  });

  it("reads the executor's own run without the team-wide rule", async () => {
    const plans = { run: vi.fn().mockResolvedValue(run) };

    await expect(readRunForReading(plans, "u1", "r1")).resolves.toEqual({
      run,
      startedBy: { id: "u1", displayName: "u1" },
      hiddenFields: [],
      hiddenSources: [],
    });
    expect(plans.run).toHaveBeenCalledWith("u1", "r1");
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
