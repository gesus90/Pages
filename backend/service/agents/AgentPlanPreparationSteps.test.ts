import { beforeEach, describe, expect, it, vi } from "vitest";

import { unsupportedRunOption } from "@/backend/agents/cli/CliSessionPlans";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanWorkspaceConflictError } from "@/backend/error/AgentPlanWorkspaceConflictError";
import { isAcpProvider } from "@/definition/AgentConfiguration";
import { planStepTemplate } from "@/definition/AgentPlanConfiguration";
import { allPlanDecisions } from "@/definition/AgentPlanDecision";
import { planStartIssues } from "@/definition/AgentPlanStart";
import { planTargetIssues } from "@/definition/AgentPlanTarget";

import { planBindings } from "./AgentPlanBindings";
import { arePlanNodesOrdered } from "./AgentPlanGraph";
import { validateGroupRuntimes } from "./AgentPlanGroupRuntime";
import {
  AgentPlanPreparation,
  validateRemoteWorkingCopies,
} from "./AgentPlanPreparation";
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

function stepOf(id: string, parts: Parts = {}): Parts {
  return { id, type: "agent", agentId: "a", bindings: {}, ...parts };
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

function agentStep(id: string, parts: Parts = {}): Parts {
  return stepOf(id, parts);
}

describe("steps", () => {
  it("snapshots a remote step of the plan and falls back for a missing one", async () => {
    const target = {
      workspaceId: "rw",
      path: "/p",
      workspaceRevision: 1,
      connectionId: "c",
      keys: [],
    };
    const remoteNodes = [
      { id: "ra", type: "agent", executionTarget: { kind: "remote" } },
    ];
    const remote = vi.fn().mockResolvedValue({
      step: { id: "ra", type: "agent" },
      target,
      command: { program: { kind: "cli" } },
    });
    const groups = [
      { id: "g", type: "group", members: [{ id: "ra" }] },
      { id: "other", type: "group", members: [] },
    ];
    const loop = {
      id: "lp",
      type: "loop",
      steps: [{ id: "ra" }],
      groups: [{ id: "lg", members: [{ id: "x" }] }],
      members: [{ id: "ra" }],
    };
    const { preparation } = preparationOf({
      remoteExecution: { prepare: remote },
    });
    const decided = {
      id: "lp2",
      type: "loop",
      steps: [],
      groups: [{ id: "lg2", members: [] }],
      members: [],
      loopDecisions: [{ id: "dec" }],
    };
    const plan = planOf({
      nodes: [...remoteNodes, ...groups, loop, decided],
      steps: [
        { id: "ra", executionTarget: { kind: "remote" } },
        { id: "missing", executionTarget: { kind: "remote" } },
      ],
    });
    const snapshot = await preparation.prepare("u", plan);
    expect(remoteSessionSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { groupId: "g", loopId: "lp" },
    );
    expect(snapshot.steps).toEqual([{ remote: true }]);
    expect(snapshot.groups?.map((group) => group.id)).toEqual([
      "g",
      "other",
      "lg",
      "lg2",
    ]);
  });
});

describe("steps (origin)", () => {
  it("prepares local steps with their origin, loop, group and tickets", async () => {
    const nodes = [
      { id: "g", type: "group", members: [{ id: "a1" }] },
      { id: "tk", type: "task", taskId: "T1" },
      { id: "other", type: "agent" },
      { id: "lp", type: "loop", steps: [{ id: "a1" }] },
    ];
    const steps = [
      agentStep("a1", {
        bindings: {
          one: { kind: "source", nodeId: "tk" },
          two: { kind: "source", nodeId: "other" },
          three: { kind: "literal" },
        },
        configuration: { name: "Named", revision: 9 },
      }),
      agentStep("a2"),
    ];
    const snapshotTask = vi
      .fn<AgentPlanTasks["snapshot"]>()
      .mockResolvedValue(stubOf({ id: "T1", version: 7 }));
    const { preparation, deps } = preparationOf({
      tasks: { snapshot: snapshotTask },
    });
    const result = await preparation.prepare("u", planOf({ nodes, steps }));
    const [first, second] = result.steps as unknown as Parts[];
    expect(first).toMatchObject({
      groupId: "g",
      loopId: "lp",
      name: "Named",
      revision: 9,
      connectionId: "c",
      connectionName: "Conn",
      provider: "claude_code",
      model: "m",
      reasoningEffort: "low",
      taskIds: ["T1"],
      taskVersions: { T1: 7 },
    });
    expect(second).toMatchObject({
      name: "Profile",
      revision: 4,
      taskIds: [],
    });
    expect(second).not.toHaveProperty("loopId");
    expect(deps.profiles.resolveDefinition).toHaveBeenCalledTimes(2);
  });

  it("defaults the revision of a profile without one", async () => {
    const { preparation, deps } = preparationOf();
    deps.profiles.resolveDefinition.mockResolvedValue(
      stubOf({
        assignment: {
          connection: { id: "c", name: "C", provider: "p" },
          model: "m",
        },
        profile: { name: "P" },
      }),
    );
    const result = await preparation.prepare(
      "u",
      planOf({ steps: [agentStep("a")] }),
    );
    expect(result.steps[0]).toMatchObject({ revision: 1, name: "P" });
  });
});

describe("steps (origin) (failures)", () => {
  it("defers a step whose template is missing", async () => {
    const { preparation } = preparationOf();
    vi.mocked(planStepTemplate).mockReturnValue(undefined);
    const result = await preparation.prepare(
      "u",
      planOf({ steps: [agentStep("a")] }),
    );
    expect(result.preparationFailures).toEqual({
      a: "configuration_invalid",
    });
  });

  it("translates parameter failures into reference issues", async () => {
    const { preparation, deps } = preparationOf();
    deps.parameters.prepare.mockRejectedValue(new Error("param"));
    await expect(
      preparation.prepare("u", planOf({ steps: [agentStep("a")] })),
    ).rejects.toThrow("param");
    vi.mocked(remoteReferenceIssues).mockReturnValue([
      { nodeId: "a" },
    ] as never);
    const result = await preparation.prepare(
      "u",
      planOf({ steps: [agentStep("a")] }),
    );
    expect(result.preparationFailures).toHaveProperty("a");
  });

  it("checks the prepared runtime of the step", async () => {
    const { preparation, deps } = preparationOf();
    const plan = planOf({ steps: [agentStep("a")] });
    deps.parameters.prepare.mockResolvedValue(
      stubOf({ workspace: { projectId: "other" } }),
    );
    await expect(preparation.prepare("u", plan)).rejects.toMatchObject({
      code: "plan_context_changed",
    });
    deps.parameters.prepare.mockResolvedValue(
      stubOf({ workspace: { projectId: "project" } }),
    );
    vi.mocked(isAcpProvider).mockReturnValue(true);
    vi.mocked(planStepDirectory).mockReturnValue(null);
    expect((await preparation.prepare("u", plan)).preparationFailures).toEqual({
      a: "plan_directory_required",
    });
    vi.mocked(planStepDirectory).mockReturnValue("/dir" as never);
    vi.mocked(unsupportedRunOption).mockReturnValue("run_notes_unsupported");
    expect((await preparation.prepare("u", plan)).preparationFailures).toEqual({
      a: "run_notes_unsupported",
    });
    vi.mocked(unsupportedRunOption).mockReturnValue(null);
    expect((await preparation.prepare("u", plan)).preparationFailures).toEqual(
      {},
    );
  });
});

describe("finish", () => {
  it("validates groups and working copies of local and remote steps", async () => {
    const target = {
      workspaceId: "rw",
      path: "/p",
      workspaceRevision: 1,
      connectionId: "c",
      keys: ["k"],
    };
    const remote = vi.fn().mockResolvedValue({
      step: {
        id: "rs",
        type: "script",
        executionTarget: { kind: "remote" },
      },
      target,
      inputs: {},
      command: { program: { kind: "script", interpreter: "sh" } },
    });
    const localScript = {
      step: { id: "ls", executionTarget: { kind: "local" } },
    };
    const { preparation } = preparationOf({
      remoteExecution: { prepare: remote },
      scripts: { prepare: vi.fn().mockResolvedValue([localScript]) },
    });
    vi.mocked(validateGroupRuntimes).mockImplementation(() => {
      throw new AgentError("configuration_invalid");
    });
    vi.mocked(remoteSessionSnapshot).mockImplementation(
      (remoteStep) =>
        ({
          step: remoteStep.step,
          remoteTarget: remoteStep.step.id === "ra" ? { id: "t" } : undefined,
        }) as unknown as never,
    );
    const plan = planOf({
      nodes: [
        { id: "g", type: "group", members: [] },
        { id: "rs", type: "script", executionTarget: { kind: "remote" } },
        { id: "ls", type: "script" },
      ],
      steps: [{ id: "ra", executionTarget: { kind: "remote" } }],
    });
    const result = await preparation.prepare("u", plan);
    expect(result.preparationFailures).toMatchObject({
      g: "configuration_invalid",
    });
    const [, local, scripts] =
      vi.mocked(validatePlanWorkingCopies).mock.calls[0] ?? [];
    expect(local).toEqual([]);
    expect(scripts).toEqual([localScript, localScript]);
  });

  it("records a workspace conflict of remote writers", async () => {
    const target = (key: string): Parts => ({
      keys: [key, "shared"],
      workspaceId: key,
      path: "/",
      workspaceRevision: 1,
      connectionId: "c",
    });
    const remote = vi
      .fn()
      .mockResolvedValueOnce({
        step: { id: "r1", type: "agent" },
        target: target("a"),
        command: { program: { kind: "cli" } },
      })
      .mockResolvedValueOnce({
        step: { id: "r2", type: "agent" },
        target: target("b"),
        command: { program: { kind: "cli" } },
      });
    vi.mocked(arePlanNodesOrdered).mockReturnValue(false);
    const { preparation } = preparationOf({
      remoteExecution: { prepare: remote },
    });
    const result = await preparation.prepare(
      "u",
      planOf({
        nodes: [
          { id: "r1", type: "agent", executionTarget: { kind: "remote" } },
          { id: "r2", type: "agent", executionTarget: { kind: "remote" } },
        ],
      }),
    );
    expect(Object.keys(result.preparationFailures ?? {}).sort()).toEqual([
      "r1",
      "r2",
    ]);
  });
});

describe("validateRemoteWorkingCopies", () => {
  const remote = (id: string, keys: string[]): never =>
    ({ step: { id }, target: { keys } }) as unknown as never;

  it("accepts ordered, grouped or unrelated writers", () => {
    const plan = planOf();
    expect(() =>
      validateRemoteWorkingCopies(plan, [
        remote("a", ["x"]),
        remote("b", ["y"]),
      ]),
    ).not.toThrow();
    expect(() =>
      validateRemoteWorkingCopies(
        plan,
        [remote("a", ["x"]), remote("b", ["x"])],
        [
          { step: { id: "a" }, groupId: "g" },
          { step: { id: "b" }, groupId: "g" },
        ] as never,
      ),
    ).not.toThrow();
    expect(() =>
      validateRemoteWorkingCopies(plan, [
        remote("a", ["x"]),
        remote("b", ["x"]),
      ]),
    ).not.toThrow();
  });

  it("refuses unordered writers of one working copy", () => {
    vi.mocked(arePlanNodesOrdered).mockReturnValue(false);
    const writers = [remote("a", ["x"]), remote("b", ["x"])];
    expect(() => validateRemoteWorkingCopies(planOf(), writers)).toThrow(
      AgentPlanWorkspaceConflictError,
    );
    expect(() =>
      validateRemoteWorkingCopies(planOf(), writers, [
        { step: { id: "a" }, groupId: "g" },
        { step: { id: "b" } },
      ] as never),
    ).toThrow(AgentPlanWorkspaceConflictError);
    expect(() =>
      validateRemoteWorkingCopies(planOf(), writers, [
        { step: { id: "a" } },
        { step: { id: "b" } },
      ] as never),
    ).toThrow(AgentPlanWorkspaceConflictError);
  });
});
