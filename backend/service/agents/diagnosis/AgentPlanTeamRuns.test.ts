import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { findPlanRun } from "../AgentPlanRunReader";
import { AgentPlanTeamRuns } from "./AgentPlanTeamRuns";

import type { AgentPlanRunTeamReader } from "./AgentPlanRunTeamReader";

vi.mock("../AgentPlanRunReader", () => ({ findPlanRun: vi.fn() }));

interface Setup {
  readonly teamRuns: AgentPlanTeamRuns;
  readonly access: { readonly require: Mock; readonly summaries: Mock };
  readonly runs: { readonly teamEntries: Mock };
  readonly reader: { readonly describeStarter: Mock };
}

function create(): Setup {
  const access = {
    require: vi.fn().mockResolvedValue({}),
    summaries: vi.fn().mockResolvedValue([{ id: "p1" }, { id: "p2" }]),
  };
  const runs = {
    teamEntries: vi.fn((planId: string) => Promise.resolve([{ planId }])),
  };
  const reader = {
    describeStarter: vi.fn((id: string) =>
      Promise.resolve({ id, displayName: `name-${id}` }),
    ),
  };
  const teamRuns = new AgentPlanTeamRuns(
    stub<never>({ access, runs, plans: {} }),
    reader as unknown as AgentPlanRunTeamReader,
  );
  return { teamRuns, access, runs, reader };
}

describe("AgentPlanTeamRuns", () => {
  it("lists the runs of a readable plan", async () => {
    const { teamRuns, access, runs } = create();

    await expect(teamRuns.entries("u", "p1", "oldest")).resolves.toEqual([
      { planId: "p1" },
    ]);
    expect(access.require).toHaveBeenCalledWith("u", "p1");
    expect(runs.teamEntries).toHaveBeenCalledWith("p1", "oldest");
  });

  it("leaves unreadable plans out of the overview", async () => {
    const { teamRuns, runs } = create();

    const overview = await teamRuns.overview("u", ["p1", "p3", "p2"]);

    expect([...overview.keys()]).toEqual(["p1", "p2"]);
    expect(runs.teamEntries).toHaveBeenCalledWith("p1", "newest");
  });

  it("names each starter once", async () => {
    const { teamRuns, reader } = create();

    const starters = await teamRuns.starters(["a", "b", "a"]);

    expect(reader.describeStarter).toHaveBeenCalledTimes(2);
    expect(starters.get("b")).toEqual({ id: "b", displayName: "name-b" });
  });

  it("names the plan of a visible run", async () => {
    vi.mocked(findPlanRun).mockResolvedValue(stub<never>({ planId: "p1" }));
    const { teamRuns, access } = create();

    await expect(teamRuns.planOf("u", "r1")).resolves.toBe("p1");
    expect(access.require).toHaveBeenCalledWith("u", "p1");
  });

  it("denies a missing run", async () => {
    vi.mocked(findPlanRun).mockResolvedValue(null);
    const { teamRuns } = create();

    await expect(teamRuns.planOf("u", "r1")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
