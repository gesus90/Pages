import { beforeEach, describe, expect, it, vi } from "vitest";

import { canSchedule, settlePlanPause } from "./AgentPlanRunState";
import { settlePlanRun } from "./AgentPlanRunSettle";
import {
  queuePlanEvents,
  settlePlanBranching,
} from "./branching/AgentPlanBranchSettle";

import type { ActivePlanRun } from "./AgentPlanRunState";

vi.mock("./AgentPlanRunState", () => ({
  canSchedule: vi.fn(),
  settlePlanPause: vi.fn(),
}));
vi.mock("./branching/AgentPlanBranchSettle", () => ({
  queuePlanEvents: vi.fn(),
  settlePlanBranching: vi.fn(),
}));

function activeRun(status: string): ActivePlanRun {
  return { view: { status } } as unknown as ActivePlanRun;
}

describe("settlePlanRun", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("queues events of a pausing run and settles its branching", () => {
    vi.mocked(canSchedule).mockReturnValue(true);
    const active = activeRun("pausing");
    vi.mocked(settlePlanBranching).mockImplementation((run) => {
      run.view = { ...run.view };
      return true;
    });

    expect(settlePlanRun(active)).toBe(true);
    expect(queuePlanEvents).toHaveBeenCalledWith(active);
    expect(settlePlanPause).toHaveBeenCalledWith(active);
  });

  it("skips queuing and branching for a run that cannot be scheduled", () => {
    vi.mocked(canSchedule).mockReturnValue(false);

    expect(settlePlanRun(activeRun("running"))).toBe(false);
    expect(queuePlanEvents).not.toHaveBeenCalled();
    expect(settlePlanBranching).not.toHaveBeenCalled();
  });
});
