import { describe, expect, it, vi } from "vitest";

import { withRunCommand } from "./RunCommandView";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { PlanRunCommandReceipt } from "@/definition/PagesRuns";

const run = { id: "run-1" } as unknown as AgentPlanRun;

describe("withRunCommand", () => {
  it("returns the run unchanged without an engine", async () => {
    expect(await withRunCommand(undefined, run)).toBe(run);
  });

  it("returns the run unchanged when the engine has no receipt reader", async () => {
    expect(await withRunCommand({}, run)).toBe(run);
  });

  it("returns the run unchanged when there is no receipt", async () => {
    const commandReceipt = vi.fn(() => Promise.resolve(null));

    expect(await withRunCommand({ commandReceipt }, run)).toBe(run);
    expect(commandReceipt).toHaveBeenCalledWith("run-1");
  });

  it("adds the receipt as command", async () => {
    const receipt = { id: "command-1" } as unknown as PlanRunCommandReceipt;
    const commandReceipt = vi.fn(() => Promise.resolve(receipt));

    expect(await withRunCommand({ commandReceipt }, run)).toEqual({
      id: "run-1",
      command: receipt,
    });
  });
});
