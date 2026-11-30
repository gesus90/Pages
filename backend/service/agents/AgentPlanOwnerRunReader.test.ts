import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanOwnerRunReader } from "./AgentPlanOwnerRunReader";

import type { PlanRunReadDependencies } from "./AgentPlanRunReader";

const readAuthorizedPlanRun = vi.hoisted(() => vi.fn());
const requirePlanRunResourceAccess = vi.hoisted(() => vi.fn());
const readPlanSnapshot = vi.hoisted(() => vi.fn());
const isPlanHistoryReadFailure = vi.hoisted(() => vi.fn());
const flowOrder = vi.hoisted(() => vi.fn<() => string[]>());

vi.mock("@/definition/AgentPlanGraph", () => ({
  isPlanFlowNode: (node: { flow?: boolean }) => node.flow !== false,
}));
vi.mock("@/definition/AgentPlanSequence", () => ({
  planFlowSequence: () => ({ order: flowOrder() }),
}));
vi.mock("@/backend/agents/AgentPlanRunResources", () => ({
  allRunAssetReferences: () => ["asset"],
}));
vi.mock("./AgentPlanControlAccess", () => ({ isPlanHistoryReadFailure }));
vi.mock("./AgentPlanRunReader", () => ({
  readAuthorizedPlanRun,
  requirePlanRunResourceAccess,
}));
vi.mock("./AgentPlanSnapshot", () => ({ readPlanSnapshot }));

const planGraph = {
  nodes: [
    { id: "start", type: "start" },
    { id: "a", type: "agent" },
    { id: "b", type: "agent" },
    { id: "end", type: "end" },
    { id: "jin", type: "jump", direction: "in" },
    { id: "jout", type: "jump", direction: "out" },
    { id: "dec", type: "decision" },
    { id: "stk", type: "stack" },
    { id: "free", type: "parameter", flow: false },
  ],
  edges: [
    { from: "start", to: "a" },
    { from: "start", to: "b" },
    { from: "a", to: "b" },
    { from: "free", to: "a" },
    { from: "ghost", to: "a" },
    { from: "a", to: "ghost" },
  ],
};

interface Fixture {
  readonly reader: AgentPlanOwnerRunReader;
  readonly runs: { resources: ReturnType<typeof vi.fn> };
  readonly access: {
    require: ReturnType<typeof vi.fn>;
    team: ReturnType<typeof vi.fn>;
  };
}

function build(stored: object | null): Fixture {
  const runs = {
    find: vi.fn(() => Promise.resolve(stored)),
    resources: vi.fn(() => Promise.resolve({ ticketAssets: [] })),
    snapshot: vi.fn(() => Promise.resolve("raw")),
  };
  const access = {
    require: vi.fn(() =>
      Promise.resolve({ id: "plan", name: "Plan", departmentId: "d1" }),
    ),
    team: vi.fn(() => Promise.resolve({ departmentIds: ["d1"] })),
  };
  const reader = new AgentPlanOwnerRunReader({
    runs,
    access,
  } as unknown as PlanRunReadDependencies);
  return { reader, runs, access };
}

describe("AgentPlanOwnerRunReader", () => {
  beforeEach(() => {
    readAuthorizedPlanRun.mockReset().mockResolvedValue({
      id: "run",
      planId: "plan",
    });
    requirePlanRunResourceAccess.mockReset().mockResolvedValue(undefined);
    readPlanSnapshot.mockReset().mockReturnValue({ plan: planGraph });
    isPlanHistoryReadFailure.mockReset().mockReturnValue(false);
    flowOrder.mockReset().mockReturnValue(["start", "a"]);
  });

  it("answers gone for an unknown run", async () => {
    const { reader } = build(null);
    await expect(reader.read("u", "run")).resolves.toEqual({ status: "gone" });
  });

  it("grants the starter and describes the flow", async () => {
    const { reader } = build({ userId: "u", id: "run", planId: "plan" });
    const access = await reader.read("u", "run");
    if (access.status !== "granted") throw new Error("not granted");
    expect(access).toMatchObject({
      relation: "starter",
      plan: { id: "plan", name: "Plan" },
    });
    const { flow } = access;
    expect(flow.numberOf("a")).toBe(2);
    expect(flow.numberOf("b")).toBeNull();
    expect(flow.isStep("a")).toBe(true);
    for (const id of ["start", "end", "jin", "dec", "stk", "ghost", "free"])
      expect(flow.isStep(id)).toBe(false);
    expect(flow.isStep("jout")).toBe(true);
    expect(flow.isEntry("b")).toBe(false);
    expect(flow.isEntry("a")).toBe(true);
    expect(flow.isEntry("start")).toBe(false);
  });

  it("marks a node that only Start leads into as entry", async () => {
    readPlanSnapshot.mockReturnValue({
      plan: { nodes: planGraph.nodes, edges: [{ from: "start", to: "a" }] },
    });
    const { reader } = build({ userId: "u", id: "run" });
    const access = await reader.read("u", "run");
    if (access.status !== "granted") throw new Error("not granted");
    expect(access.flow.isEntry("a")).toBe(true);
  });

  it("grants a member of the team of the plan", async () => {
    const { reader, runs } = build({ userId: "other", id: "run", planId: "p" });
    const access = await reader.read("u", "run");
    expect(access).toMatchObject({ status: "granted", relation: "team" });
    expect(runs.resources).toHaveBeenCalledWith("run");
    expect(requirePlanRunResourceAccess).toHaveBeenCalled();
  });

  it.each([[undefined], [null], ["d2"]])(
    "denies a team member when the plan department is %s",
    async (departmentId) => {
      const { reader, access } = build({ userId: "other", id: "run" });
      const plan: object = { id: "plan", name: "Plan", departmentId };
      access.require.mockResolvedValue(plan);
      await expect(reader.read("u", "run")).resolves.toEqual({
        status: "denied",
      });
      expect(requirePlanRunResourceAccess).not.toHaveBeenCalled();
    },
  );

  it("denies a history read failure and rethrows other errors", async () => {
    const { reader } = build({ userId: "u", id: "run" });
    readAuthorizedPlanRun.mockRejectedValue(new Error("lost"));
    isPlanHistoryReadFailure.mockReturnValue(true);
    await expect(reader.read("u", "run")).resolves.toEqual({
      status: "denied",
    });
    isPlanHistoryReadFailure.mockReturnValue(false);
    await expect(reader.read("u", "run")).rejects.toThrow("lost");
  });
});
