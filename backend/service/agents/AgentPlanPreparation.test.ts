import { beforeEach, describe, expect, it, vi } from "vitest";

import { unsupportedRunOption } from "@/backend/agents/cli/CliSessionPlans";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { isAcpProvider } from "@/definition/AgentConfiguration";
import { planStepTemplate } from "@/definition/AgentPlanConfiguration";
import { allPlanDecisions } from "@/definition/AgentPlanDecision";
import { planStartIssues } from "@/definition/AgentPlanStart";
import { planTargetIssues } from "@/definition/AgentPlanTarget";

import { planBindings } from "./AgentPlanBindings";
import { arePlanNodesOrdered } from "./AgentPlanGraph";
import { validateGroupRuntimes } from "./AgentPlanGroupRuntime";
import { AgentPlanPreparation } from "./AgentPlanPreparation";
import { remoteReferenceIssues } from "./AgentPlanReferences";
import { remoteSessionSnapshot } from "./AgentPlanRemoteSession";
import { planStepDirectory } from "./AgentPlanSnapshot";
import { validatePlanWorkingCopies } from "./AgentPlanWorkingCopies";

import type { AgentPlan } from "@/definition/AgentPlan";
import type { AgentParameterService } from "./AgentParameterService";
import type { AgentPlanTasks } from "./AgentPlanTasks";
import type { AgentProfileService } from "./AgentProfileService";
import type { Mock } from "vitest";

vi.mock("@/backend/agents/cli/CliSessionPlans", () => ({
  unsupportedRunOption: vi.fn(),
}));
vi.mock("@/definition/AgentConfiguration", () => ({
  agentRunOptionsFor: (...args: [string, unknown]) => args[1],
  isAcpProvider: vi.fn(),
}));
vi.mock("@/definition/AgentPlanConfiguration", () => ({
  planStepTemplate: vi.fn(),
}));
vi.mock("@/definition/AgentPlanDecision", () => ({
  allPlanDecisions: vi.fn(),
  planDecisionMode: (decision: { mode: string }) => decision.mode,
}));
vi.mock("@/definition/AgentPlanStart", () => ({
  executablePlan: (plan: unknown) => plan,
  planStartIssues: vi.fn(),
}));
vi.mock("@/definition/AgentPlanTarget", () => ({
  planTargetIssues: vi.fn(),
  withInheritedPlanTarget: (plan: unknown) => plan,
}));
vi.mock("@/definition/AgentPlanGroupLoop", () => ({
  planGroupAgents: (group: { members?: { id: string }[] }) =>
    group.members ?? [],
}));
vi.mock("@/definition/AgentPlanGroupUpgrade", () => ({
  withPortlessPlanGroups: (plan: unknown) => plan,
}));
vi.mock("@/definition/AgentPlanGroup", () => ({
  expandPlanGroups: (plan: unknown) => plan,
}));
vi.mock("@/definition/AgentPlanLoop", () => ({
  expandPlanLoops: (plan: unknown) => plan,
  planLoopEdges: (node: { loopEdges?: unknown[] }) => node.loopEdges ?? [],
  planLoopDecisions: (node: { loopDecisions?: unknown[] }) =>
    node.loopDecisions ?? [],
  planLoopGroups: (node: { groups?: unknown[] }) => node.groups ?? [],
  planLoopMembers: (node: { members?: unknown[] }) => node.members ?? [],
}));
vi.mock("./AgentPlanRemoteWorkspaceKey", () => ({
  remoteWorkspaceKeys: (target: { keys: string[] }) => target.keys,
}));
vi.mock("./AgentPlanRemoteSession", () => ({ remoteSessionSnapshot: vi.fn() }));
vi.mock("./AgentPlanGroupRuntime", () => ({ validateGroupRuntimes: vi.fn() }));
vi.mock("./AgentPlanReferences", () => ({ remoteReferenceIssues: vi.fn() }));
vi.mock("./AgentPlanBindings", () => ({ planBindings: vi.fn() }));
vi.mock("./AgentPlanGraph", () => ({
  arePlanNodesOrdered: vi.fn(),
  planSteps: (plan: { steps?: unknown[] }) => plan.steps ?? [],
}));
vi.mock("./AgentPlanSnapshot", () => ({ planStepDirectory: vi.fn() }));
vi.mock("./AgentPlanWorkingCopies", () => ({
  validatePlanWorkingCopies: vi.fn(),
}));
vi.mock("./invocation/AgentPlanEntryBinding", () => ({
  bindEntryInputs: (plan: unknown) => plan,
  entryValues: () => ({}),
}));
vi.mock("./AgentPlanExecutionTargets", () => ({
  hasRemotePlanTarget: (plan: { remote?: boolean }) => plan.remote === true,
  remotePlanWorkspaceIds: () => ["w"],
}));
vi.mock("./AgentPlanWorkspaceConflict", () => ({
  remoteWorkspaceEntry: (remote: { step: { id: string } }) => ({
    id: remote.step.id,
  }),
  workspaceConflict: (kind: string, nodes: unknown[]) => ({ kind, nodes }),
}));

type Parts = Record<string, unknown>;

function planOf(parts: Parts = {}): AgentPlan {
  return {
    id: "plan",
    projectId: "project",
    workspaceId: "ws",
    nodes: [],
    edges: [],
    steps: [],
    ...parts,
  } as unknown as AgentPlan;
}

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

interface Dependencies {
  readonly profiles: {
    catalog: Mock<AgentProfileService["catalog"]>;
    resolveDefinition: Mock<AgentProfileService["resolveDefinition"]>;
  };
  readonly parameters: { prepare: Mock<AgentParameterService["prepare"]> };
  readonly tasks: { snapshot: Mock<AgentPlanTasks["snapshot"]> };
}

interface Fixture {
  readonly deps: Dependencies;
  readonly preparation: AgentPlanPreparation;
}

function dependencies(parts: Parts = {}): Dependencies {
  return {
    profiles: {
      catalog: vi
        .fn<AgentProfileService["catalog"]>()
        .mockResolvedValue(stubOf(["catalog"])),
      resolveDefinition: vi
        .fn<AgentProfileService["resolveDefinition"]>()
        .mockResolvedValue(
          stubOf({
            assignment: {
              connection: { id: "c", name: "Conn", provider: "claude_code" },
              model: "m",
              reasoningEffort: "low",
            },
            profile: { name: "Profile", revision: 4 },
          }),
        ),
    },
    parameters: {
      prepare: vi
        .fn<AgentParameterService["prepare"]>()
        .mockResolvedValue(stubOf({ workspace: { projectId: "project" } })),
    },
    tasks: { snapshot: vi.fn<AgentPlanTasks["snapshot"]>() },
    ...parts,
  };
}

function preparationOf(parts: Parts = {}): Fixture {
  const deps = dependencies(parts);
  return {
    deps,
    preparation: new AgentPlanPreparation(deps),
  };
}

beforeEach(() => {
  vi.mocked(planStartIssues).mockReset().mockReturnValue([]);
  vi.mocked(allPlanDecisions).mockReset().mockReturnValue([]);
  vi.mocked(planTargetIssues).mockReset().mockReturnValue([]);
  vi.mocked(remoteReferenceIssues).mockReset().mockReturnValue([]);
  vi.mocked(remoteSessionSnapshot)
    .mockReset()
    .mockReturnValue({ remote: true } as unknown as never);
  vi.mocked(validateGroupRuntimes).mockReset();
  vi.mocked(validatePlanWorkingCopies).mockReset();
  vi.mocked(planStepTemplate)
    .mockReset()
    .mockReturnValue({
      parameters: ["p"],
      run: undefined,
    } as unknown as never);
  vi.mocked(planBindings).mockReset().mockReturnValue({});
  vi.mocked(isAcpProvider).mockReset().mockReturnValue(false);
  vi.mocked(planStepDirectory)
    .mockReset()
    .mockReturnValue("/dir" as never);
  vi.mocked(unsupportedRunOption).mockReset().mockReturnValue(null);
  vi.mocked(arePlanNodesOrdered).mockReset().mockReturnValue(true);
});

describe("validateScripts", () => {
  it("asks the scripts to validate local plans", async () => {
    const validate = vi.fn().mockResolvedValue(undefined);
    const { preparation } = preparationOf({ scripts: { validate } });
    await preparation.validateScripts("u", planOf());
    expect(validate).toHaveBeenCalledOnce();
    await expect(
      preparationOf().preparation.validateScripts("u", planOf()),
    ).resolves.toBeUndefined();
  });

  it("prepares a plan with a remote target instead", async () => {
    const { preparation } = preparationOf();
    const prepare = vi
      .spyOn(preparation, "prepare")
      .mockResolvedValue({} as unknown as never);
    await preparation.validateScripts("u", planOf({ remote: true }));
    expect(prepare).toHaveBeenCalledOnce();
  });
});

describe("decision models", () => {
  const decisions = [
    { id: "d1", mode: "model" },
    { id: "d2", mode: "model", model: "own" },
    { id: "d3", mode: "boolean" },
  ];

  it("requires a default model for decisions without one", async () => {
    vi.mocked(allPlanDecisions).mockReturnValue(decisions as never);
    const hasDefault = vi.fn().mockResolvedValue(false);
    const { preparation } = preparationOf({
      decisionModels: { hasDefault },
    });
    await expect(preparation.prepare("u", planOf())).rejects.toMatchObject({
      issues: [{ nodeId: "d1", port: "model", reason: "decisionModel" }],
    });
    hasDefault.mockResolvedValue(true);
    await expect(preparation.prepare("u", planOf())).resolves.toBeDefined();
  });

  it("skips the check when every decision has a model", async () => {
    vi.mocked(allPlanDecisions).mockReturnValue([decisions[1]] as never);
    const hasDefault = vi.fn();
    const { preparation } = preparationOf({
      decisionModels: { hasDefault },
    });
    await preparation.prepare("u", planOf());
    expect(hasDefault).not.toHaveBeenCalled();
  });
});

describe("remote support", () => {
  const remoteNode = {
    id: "r1",
    type: "agent",
    executionTarget: { kind: "remote" },
  };

  it("defers a missing remote service to the nodes", async () => {
    const { preparation } = preparationOf();
    const snapshot = await preparation.prepare(
      "u",
      planOf({
        remote: true,
        nodes: [remoteNode, { id: "l", type: "agent" }],
      }),
    );
    expect(snapshot.preparationFailures).toEqual({
      r1: "plan_remote_unavailable",
    });
  });

  it("refuses targets the sources report as unusable", async () => {
    const sources = vi.fn().mockResolvedValue({ statuses: [] });
    const { preparation } = preparationOf({
      remoteExecution: { sources, prepare: vi.fn() },
    });
    vi.mocked(planTargetIssues).mockReturnValue([
      { nodeId: "r1", port: "p", problem: "bad" },
      { nodeId: "r1", problem: "worse" },
    ] as never);
    const snapshot = await preparation.prepare(
      "u",
      planOf({ remote: true, nodes: [remoteNode] }),
    );
    expect(sources).toHaveBeenCalledWith("u", "project", ["w"]);
    expect(snapshot.preparationFailures).toHaveProperty("r1");
    vi.mocked(planTargetIssues).mockReturnValue([]);
    await expect(
      preparation.prepare("u", planOf({ remote: true, nodes: [remoteNode] })),
    ).resolves.toBeDefined();
  });
});

describe("tasks", () => {
  const tasksPlan = (extra: Parts[] = []): AgentPlan =>
    planOf({
      nodes: [
        { id: "t1", type: "task", taskId: "T1" },
        { id: "a1", type: "agent" },
        {
          id: "st",
          type: "stack",
          entries: [
            { id: "e1", type: "task", taskId: "T2" },
            { id: "e2", type: "text" },
          ],
        },
        ...extra,
      ],
    });

  it("reads every ticket, the entries of stacks included", async () => {
    const snapshot = vi
      .fn<AgentPlanTasks["snapshot"]>()
      .mockImplementation(async (...args) =>
        stubOf({ id: args[2], version: 1 }),
      );
    const { preparation } = preparationOf({ tasks: { snapshot } });
    await preparation.prepare("u", tasksPlan());
    expect(snapshot.mock.calls.map((call) => call[2])).toEqual(["T1", "T2"]);
  });

  it("drops tickets with reference issues and rethrows other errors", async () => {
    const failing = vi
      .fn<AgentPlanTasks["snapshot"]>()
      .mockRejectedValue(new Error("gone"));
    const { preparation } = preparationOf({ tasks: { snapshot: failing } });
    await expect(preparation.prepare("u", tasksPlan())).rejects.toThrow("gone");
    vi.mocked(remoteReferenceIssues).mockReturnValue([
      { nodeId: "t1" },
    ] as never);
    const snapshot = await preparation.prepare("u", tasksPlan());
    expect(snapshot.preparationFailures).toBeDefined();
  });
});

const remoteScript = {
  id: "rs",
  type: "script",
  executionTarget: { kind: "remote" },
};

describe("scripts and remote steps", () => {
  it("prepares enabled scripts and defers a missing interpreter", async () => {
    const prepare = vi.fn().mockResolvedValue([{ step: { id: "sc" } }]);
    const nodes = [
      { id: "sc", type: "script" },
      { id: "off", type: "script", disabled: true },
      { id: "a", type: "agent" },
    ];
    const { preparation } = preparationOf({ scripts: { prepare } });
    const snapshot = await preparation.prepare("u", planOf({ nodes }));
    expect(snapshot.scripts).toEqual([{ step: { id: "sc" } }]);
    expect(
      prepare.mock.calls[0]?.[1].nodes.map((node: { id: string }) => node.id),
    ).toEqual(["sc", "a"]);
    prepare.mockResolvedValue(undefined);
    await preparation.prepare("u", planOf({ nodes }));
    const none = await preparationOf().preparation.prepare(
      "u",
      planOf({ nodes }),
    );
    expect(none.preparationFailures).toEqual({
      sc: "plan_script_interpreter_unavailable",
    });
  });
});

describe("scripts and remote steps (remote scripts)", () => {
  it("prepares remote agents and scripts and snapshots remote scripts", async () => {
    const target = {
      workspaceId: "rw",
      path: "/p",
      workspaceRevision: 3,
      connectionId: "cn",
      keys: ["k"],
    };
    const scriptStep = { id: "rs", type: "script" };
    const remote = vi
      .fn()
      .mockResolvedValueOnce({
        step: scriptStep,
        target,
        inputs: { i: "1" },
        command: { program: { kind: "script", interpreter: "sh" } },
      })
      .mockResolvedValueOnce({
        step: { id: "ra", type: "agent" },
        target,
        command: { program: { kind: "cli" } },
      })
      .mockResolvedValueOnce({
        step: { id: "rs2", type: "script" },
        target,
        command: { program: { kind: "other" } },
      })
      .mockResolvedValueOnce(undefined);
    const { preparation } = preparationOf({
      remoteExecution: { prepare: remote },
    });
    const nodes = [
      remoteScript,
      { id: "ra", type: "agent", executionTarget: { kind: "remote" } },
      { ...remoteScript, id: "rs2" },
      { ...remoteScript, id: "rs3" },
      { ...remoteScript, id: "off", disabled: true },
      { id: "local", type: "agent", executionTarget: { kind: "local" } },
      { id: "gate", type: "decision", executionTarget: { kind: "remote" } },
    ];
    const snapshot = await preparation.prepare("u", planOf({ nodes }));
    expect(snapshot.scripts).toEqual([
      {
        step: scriptStep,
        interpreter: "sh",
        workspace: {
          id: "rw",
          path: "/p",
          revision: 3,
          directoryIdentity: "cn:3",
          projectId: "project",
          github: null,
        },
        inputs: { i: "1" },
        taskIds: [],
      },
    ]);
    expect(snapshot.remoteSteps).toHaveLength(3);
  });

  it("records reference issues of tickets as a deferred failure", async () => {
    const snapshot = vi
      .fn<AgentPlanTasks["snapshot"]>()
      .mockRejectedValue(new Error("gone"));
    vi.mocked(remoteReferenceIssues).mockReturnValue([
      { nodeId: "t1" },
    ] as never);
    const { preparation } = preparationOf({
      tasks: { snapshot },
      remoteExecution: { prepare: vi.fn() },
    });
    const result = await preparation.prepare(
      "u",
      planOf({
        nodes: [{ id: "t1", type: "task", taskId: "T" }, { ...remoteScript }],
      }),
    );
    expect(result.preparationFailures).toHaveProperty("t1");
  });
});

describe("prepare", () => {
  it("refuses a plan with start issues", async () => {
    vi.mocked(planStartIssues).mockReturnValue([{ nodeId: "n" }] as never);
    await expect(
      preparationOf().preparation.prepare("u", planOf()),
    ).rejects.toBeInstanceOf(AgentPlanValidationError);
  });

  it("freezes an empty plan and carries the invocation", async () => {
    const resolve = vi.fn().mockResolvedValue(undefined);
    const { preparation } = preparationOf({
      workspaceCatalog: { resolve },
    });
    const invocation = { entryNodeId: "e" };
    const snapshot = await preparation.prepare(
      "u",
      planOf(),
      invocation as never,
    );
    expect(resolve).toHaveBeenCalledOnce();
    expect(snapshot).toMatchObject({
      runnerProtocolVersion: 1,
      preparationFailures: {},
      invocation,
      steps: [],
      scripts: [],
    });
    const plain = await preparationOf().preparation.prepare("u", planOf());
    expect(plain).not.toHaveProperty("invocation");
  });
});
