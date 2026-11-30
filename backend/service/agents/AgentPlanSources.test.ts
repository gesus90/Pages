import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";
import {
  planCallableEntries,
  planEntryContract,
} from "@/definition/AgentPlanJump";
import { planStartIssues } from "@/definition/AgentPlanStart";
import { canRunPlan } from "@/definition/AgentPlanTeam";

import { readPlanSources } from "./AgentPlanSources";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("@/definition/AgentPlanJump", () => ({
  planCallableEntries: vi.fn(),
  planEntryContract: vi.fn(),
}));
vi.mock("@/definition/AgentPlanStart", () => ({ planStartIssues: vi.fn() }));
vi.mock("@/definition/AgentPlanTeam", () => ({ canRunPlan: vi.fn() }));

const workspace = { projectId: "project" };

function required(): Record<string, unknown> {
  return {
    profiles: {
      catalog: vi.fn().mockResolvedValue(["agent"]),
      planModels: vi.fn().mockResolvedValue(["model"]),
    },
    tasks: { list: vi.fn().mockResolvedValue(["task"]) },
    phases: { list: vi.fn().mockResolvedValue(["phase"]) },
    scripts: { interpreters: vi.fn().mockResolvedValue(["shell"]) },
  };
}

function read(
  extra: Record<string, unknown> = {},
): ReturnType<typeof readPlanSources> {
  return readPlanSources(
    cast<never>({ ...required(), ...extra }),
    "user",
    workspace as never,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("readPlanSources", () => {
  it("reads the local sources only", async () => {
    await expect(read()).resolves.toEqual({
      agents: ["agent"],
      tasks: ["task"],
      phases: ["phase"],
      models: ["model"],
      interpreters: ["shell"],
      remoteTargets: undefined,
      remoteStatus: undefined,
    });
  });

  it("adds remote sources and hides the local runner", async () => {
    const remoteExecution = {
      sources: vi.fn().mockResolvedValue({
        models: ["remote-model"],
        interpreters: ["remote-shell"],
        statuses: ["status"],
      }),
    };
    const remoteTargets = {
      list: vi
        .fn()
        .mockResolvedValue([
          { connectionId: LOCAL_RUNNER_CONNECTION_ID },
          { connectionId: "remote" },
        ]),
    };
    const result = await read({ remoteExecution, remoteTargets });
    expect(result.models).toEqual(["model", "remote-model"]);
    expect(result.interpreters).toEqual(["shell", "remote-shell"]);
    expect(result.remoteTargets).toEqual([{ connectionId: "remote" }]);
    expect(result.remoteStatus).toEqual(["status"]);
  });

  it("adds the decision models", async () => {
    const decisionModels = {
      list: vi.fn().mockResolvedValue(["decision"]),
      defaultName: vi.fn().mockResolvedValue("default"),
    };
    const result = await read({ decisionModels });
    expect(result.decisionModels).toEqual(["decision"]);
    expect(result.defaultDecisionModel).toBe("default");
  });

  it("qualifies a denied read with its section", async () => {
    const profiles = {
      catalog: vi.fn().mockRejectedValue(new AgentError("plan_access_denied")),
      planModels: vi.fn(),
    };
    await expect(read({ profiles })).rejects.toThrow(
      expect.objectContaining({ code: "plan_access_denied" }),
    );
  });
});

describe("call targets", () => {
  const entry = { id: "entry" };
  const contract = {
    entryName: "Entry",
    direction: "call",
    inputs: ["in"],
    returns: ["out"],
    hasReturnConflict: false,
  };

  function plan(name: string): object {
    return { id: `id-${name}`, name, revision: 2 };
  }

  async function targets(plans: object[]): Promise<unknown> {
    const access = { list: vi.fn().mockResolvedValue(plans) };
    return (await read({ access })).callTargets;
  }

  it("offers runnable plans with startable entries", async () => {
    vi.mocked(canRunPlan).mockReturnValue(true);
    vi.mocked(planCallableEntries).mockReturnValue([entry] as never);
    vi.mocked(planEntryContract).mockReturnValue(contract as never);
    vi.mocked(planStartIssues).mockReturnValue([]);
    await expect(targets([plan("a")])).resolves.toEqual([
      {
        planId: "id-a",
        planName: "a",
        revision: 2,
        entries: [
          {
            entryNodeId: "entry",
            entryName: "Entry",
            kind: "call",
            inputs: ["in"],
            returns: ["out"],
            hasReturnConflict: false,
          },
        ],
      },
    ]);
  });

  it("skips plans that cannot run", async () => {
    vi.mocked(canRunPlan).mockReturnValue(false);
    await expect(targets([plan("a")])).resolves.toEqual([]);
  });

  it("skips entries without contract or with start issues", async () => {
    vi.mocked(canRunPlan).mockReturnValue(true);
    vi.mocked(planCallableEntries).mockReturnValue([entry] as never);
    vi.mocked(planEntryContract).mockReturnValueOnce(null);
    await expect(targets([plan("a")])).resolves.toEqual([]);
    vi.mocked(planEntryContract).mockReturnValue(contract as never);
    vi.mocked(planStartIssues).mockReturnValue([{}] as never);
    await expect(targets([plan("a")])).resolves.toEqual([]);
  });
});
