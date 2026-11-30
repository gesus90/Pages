import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  AgentPlanRunHistoryService,
  readVisiblePlanRuns,
} from "./AgentPlanRunHistoryService";
import { requirePlanRunResourceAccess } from "./AgentPlanRunReader";

import type { PlanRunReadDependencies } from "./AgentPlanRunReader";

vi.mock("./AgentPlanRunReader", () => ({
  requirePlanRunResourceAccess: vi.fn(),
}));

const requireAccess = vi.mocked(requirePlanRunResourceAccess);

function basisOf(id: string, resources: object, assets: object[] = []): object {
  return {
    id,
    startedAt: "t",
    status: "succeeded",
    used: {
      resources,
      viewAssets: assets,
    },
  };
}

function dependenciesOf(
  bases: object[],
  canReadAllRuns: boolean,
): {
  dependencies: PlanRunReadDependencies;
  visibilityBases: ReturnType<typeof vi.fn>;
} {
  const visibilityBases = vi.fn().mockResolvedValue(bases);
  const dependencies = {
    access: {
      require: vi.fn().mockResolvedValue({ rights: { canReadAllRuns } }),
    },
    runs: { visibilityBases },
  } as unknown as PlanRunReadDependencies;
  return { dependencies, visibilityBases };
}

describe("readVisiblePlanRuns", () => {
  beforeEach(() => {
    requireAccess.mockReset();
    requireAccess.mockResolvedValue(undefined);
  });

  it("lists every run with usage for a reader of all runs", async () => {
    const { dependencies, visibilityBases } = dependenciesOf(
      [basisOf("r1", { a: 1 }), { id: "r0", used: null }],
      true,
    );
    const runs = await readVisiblePlanRuns(dependencies, "u", "p");
    expect(runs).toEqual([{ id: "r1", startedAt: "t", status: "succeeded" }]);
    expect(visibilityBases).toHaveBeenCalledWith(null, "p");
    expect(requireAccess).not.toHaveBeenCalled();
  });

  it("checks runs with equal resources once and omits refused ones", async () => {
    requireAccess.mockRejectedValueOnce(new AgentError("plan_access_denied"));
    const asset = { source: "ticket", id: "x" };
    const pinned = { source: "ticket", id: "y" };
    const { dependencies, visibilityBases } = dependenciesOf(
      [
        basisOf("r1", { a: 1 }),
        basisOf("r2", { a: 1 }),
        basisOf("r3", { b: 1, ticketAssets: [pinned, asset] }, [asset]),
      ],
      false,
    );
    const runs = await readVisiblePlanRuns(dependencies, "u", "p");
    expect(visibilityBases).toHaveBeenCalledWith("u", "p");
    expect(runs.map((run) => run.id)).toEqual(["r3"]);
    expect(requireAccess).toHaveBeenCalledTimes(2);
    expect(requireAccess.mock.calls[1]?.[2].ticketAssets).toEqual([
      pinned,
      asset,
    ]);
  });

  it("rethrows an unexpected failure", async () => {
    requireAccess.mockRejectedValueOnce(new Error("boom"));
    const { dependencies } = dependenciesOf([basisOf("r1", {})], false);
    await expect(readVisiblePlanRuns(dependencies, "u", "p")).rejects.toThrow(
      "boom",
    );
  });
});

describe("AgentPlanRunHistoryService", () => {
  it("reads the visible runs through its dependencies", async () => {
    const { dependencies } = dependenciesOf([basisOf("r1", {})], true);
    const service = new AgentPlanRunHistoryService(dependencies);
    await expect(service.visibleRuns("u", "p")).resolves.toHaveLength(1);
  });
});
