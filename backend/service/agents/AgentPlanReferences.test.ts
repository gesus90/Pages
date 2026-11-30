import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";

import {
  remoteReferenceIssues,
  validatePlanReferences,
} from "./AgentPlanReferences";
import { validatePlanGraph } from "./AgentPlanGraph";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("@/definition/AgentPlanGroup", () => ({
  allPlanSteps: (plan: { steps?: object[] }) => plan.steps ?? [],
}));
vi.mock("@/definition/AgentPlanTarget", () => ({
  withInheritedPlanTarget: (plan: object) => plan,
}));
vi.mock("./AgentPlanGraph", () => ({ validatePlanGraph: vi.fn() }));
vi.mock("./AgentPlanStepFailure", () => ({
  assetFailure: (error: { isAsset?: boolean }) =>
    error.isAsset ? { assetFailure: { id: "a" } } : {},
}));
vi.mock("./AgentPlanRemoteParameters", () => ({
  remoteParameterError: (nodeId: string, port: string, type: string) => ({
    issues: [{ nodeId, port, type }],
  }),
}));

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly dependencies: never;
  readonly doubles: Record<string, Record<string, Mock>>;
}

function setup(options: { readonly withoutOptional?: boolean } = {}): Setup {
  const doubles = {
    profiles: {
      catalog: vi.fn(async () => ["catalog"]),
      isVisible: vi.fn(async () => true),
    },
    parameters: {
      requireTicket: vi.fn(async () => {}),
      requireWiki: vi.fn(async () => {}),
    },
    tasks: { snapshot: vi.fn(async () => {}) },
    workspaces: { resolve: vi.fn(async () => {}) },
    planAssets: {
      describe: vi.fn(async () => ({
        projectId: "project",
        digest: "d",
        size: 1,
      })),
    },
    remoteTargets: { list: vi.fn(async () => [{ workspaceId: "remote" }]) },
  };
  const optional = options.withoutOptional
    ? {}
    : { planAssets: doubles.planAssets, remoteTargets: doubles.remoteTargets };
  return {
    doubles,
    dependencies: double({
      profiles: doubles.profiles,
      parameters: doubles.parameters,
      tasks: doubles.tasks,
      workspaces: doubles.workspaces,
      ...optional,
    }),
  };
}

function validate(context: Setup, plan: object): Promise<void> {
  return validatePlanReferences(
    context.dependencies,
    "user",
    double({ nodes: [], steps: [], ...plan }),
    "project",
  );
}

function issuesOf(error: unknown): readonly object[] {
  return error instanceof AgentPlanValidationError
    ? Object.values(error)
        .filter((value) => Array.isArray(value))
        .flat()
    : [];
}

beforeEach(() => {
  vi.mocked(validatePlanGraph).mockReset();
});

describe("validatePlanReferences access", () => {
  it("validates the graph with the catalog", async () => {
    const context = setup();
    await validate(context, {});
    expect(validatePlanGraph).toHaveBeenCalledWith(expect.anything(), [
      "catalog",
    ]);
  });

  it("checks task snapshots and personal agents", async () => {
    const context = setup();
    await validate(context, {
      nodes: [
        { id: "t", type: "task", taskId: "task-1" },
        { id: "t2", type: "task" },
      ],
      steps: [
        { id: "a", type: "agent", personalAgentId: "mine" },
        { id: "b", type: "agent" },
      ],
    });
    expect(context.doubles.tasks.snapshot).toHaveBeenCalledWith(
      "user",
      "project",
      "task-1",
    );
    expect(context.doubles.profiles.isVisible).toHaveBeenCalledWith(
      "user",
      "mine",
    );
  });

  it("rejects a personal agent that is not visible", async () => {
    const context = setup();
    context.doubles.profiles.isVisible.mockResolvedValue(false);
    await expect(
      validate(context, {
        steps: [{ id: "a", type: "agent", personalAgentId: "mine" }],
      }),
    ).rejects.toMatchObject({ code: "parameter_reference_unavailable" });
  });

  it("includes script members of loops", async () => {
    const context = setup();
    await validate(context, {
      nodes: [
        {
          id: "loop",
          type: "loop",
          steps: [
            { id: "s", type: "script" },
            { id: "x", type: "agent" },
          ],
        },
        { id: "other", type: "agent" },
      ],
    });
    expect(context.doubles.tasks.snapshot).not.toHaveBeenCalled();
  });
});

describe("validatePlanReferences references", () => {
  function parameterNode(value: object, extra: object = {}): object {
    return { id: "p", type: "parameter", value, ...extra };
  }

  it("authorizes ticket, wiki and asset values", async () => {
    const context = setup();
    await validate(context, {
      nodes: [
        parameterNode({ type: "ticket", ticketId: "t1" }),
        parameterNode({ type: "wiki", pageId: "w1" }),
        parameterNode({ type: "asset", assetId: "a1" }),
        parameterNode({ type: "text" }),
      ],
    });
    expect(context.doubles.parameters.requireTicket).toHaveBeenCalledWith(
      "user",
      "t1",
    );
    expect(context.doubles.parameters.requireWiki).toHaveBeenCalledWith(
      "user",
      "w1",
    );
  });

  it("rejects an asset of another project or without a service", async () => {
    const context = setup();
    context.doubles.planAssets.describe.mockResolvedValue({
      projectId: "other",
    });
    await expect(
      validate(context, {
        nodes: [parameterNode({ type: "asset", assetId: "a1" })],
      }),
    ).rejects.toMatchObject({ code: "plan_asset_missing" });
    await expect(
      validate(setup({ withoutOptional: true }), {
        nodes: [parameterNode({ type: "asset", assetId: "a1" })],
      }),
    ).rejects.toMatchObject({ code: "plan_asset_missing" });
  });

  it("reads defaults, literal bindings and inputs", async () => {
    const context = setup();
    const ticket = { type: "ticket", ticketId: "t" };
    await validate(context, {
      nodes: [
        {
          id: "g",
          type: "group",
          parameters: [{ name: "a", defaultValue: ticket }, { name: "b" }],
          bindings: {
            x: { kind: "literal", value: ticket },
            y: { kind: "literal" },
            z: { kind: "source", nodeId: "n" },
          },
        },
        {
          id: "s",
          type: "start",
          inputs: [{ name: "i", defaultValue: ticket }],
        },
        { id: "s2", type: "start" },
        {
          id: "j",
          type: "jump",
          inputs: [{ name: "i", defaultValue: ticket }, { name: "k" }],
        },
        { id: "e", type: "end" },
      ],
      steps: [
        {
          id: "a",
          type: "agent",
          bindings: {},
          configuration: {
            template: { parameters: [{ name: "p", defaultValue: ticket }] },
          },
        },
        { id: "a2", type: "agent", bindings: {} },
      ],
    });
    expect(context.doubles.parameters.requireTicket).toHaveBeenCalledTimes(5);
  });

  it("resolves workspaces for local plans", async () => {
    const context = setup();
    await validate(context, {
      nodes: [parameterNode({ type: "workspace", workspaceId: "w" })],
    });
    expect(context.doubles.workspaces.resolve).toHaveBeenCalledWith(
      "user",
      "w",
      "project",
    );
  });
});

describe("validatePlanReferences remote workspaces", () => {
  const remote = { kind: "remote" };
  const workspaceNode = {
    id: "p",
    type: "parameter",
    value: { type: "workspace", workspaceId: "remote" },
  };

  it("accepts a listed workspace for a remote consumer", async () => {
    const context = setup();
    await validate(context, {
      nodes: [workspaceNode],
      steps: [
        {
          id: "consumer",
          executionTarget: remote,
          bindings: { x: { kind: "source", nodeId: "p" } },
        },
        {
          id: "unrelated",
          executionTarget: remote,
          bindings: { x: { kind: "literal" } },
        },
      ],
    });
    expect(context.doubles.workspaces.resolve).not.toHaveBeenCalled();
  });

  it("resolves when a consumer is local, the plan is local or targets are unknown", async () => {
    for (const plan of [
      {
        nodes: [workspaceNode],
        steps: [
          {
            id: "consumer",
            executionTarget: { kind: "local" },
            bindings: { x: { kind: "source", nodeId: "p" } },
          },
        ],
      },
      { nodes: [workspaceNode], executionTarget: { kind: "local" } },
    ]) {
      const context = setup();
      await validate(context, plan);
      expect(context.doubles.workspaces.resolve).toHaveBeenCalled();
    }
    const unknown = setup({ withoutOptional: true });
    await validate(unknown, {
      nodes: [workspaceNode],
      executionTarget: remote,
    });
    expect(unknown.doubles.workspaces.resolve).toHaveBeenCalled();
    const unlisted = setup();
    unlisted.doubles.remoteTargets.list.mockResolvedValue([]);
    await validate(unlisted, {
      nodes: [workspaceNode],
      executionTarget: remote,
    });
    expect(unlisted.doubles.workspaces.resolve).toHaveBeenCalled();
  });
});

describe("validatePlanReferences failures", () => {
  const remote = { kind: "remote" };
  const consumerStep = {
    id: "consumer",
    type: "agent",
    executionTarget: remote,
    bindings: { x: { kind: "source", nodeId: "p" } },
    configuration: {
      template: {
        parameters: [
          { name: "x", type: "text" },
          { name: "y", type: "ticket" },
        ],
      },
    },
  };
  const ticketNode = {
    id: "p",
    type: "parameter",
    value: { type: "ticket", ticketId: "t" },
  };

  it("passes validation errors through", async () => {
    const context = setup();
    const error = new AgentPlanValidationError([]);
    context.doubles.tasks.snapshot.mockRejectedValue(error);
    await expect(
      validate(context, { nodes: [{ id: "t", type: "task", taskId: "x" }] }),
    ).rejects.toBe(error);
  });

  it("rethrows an error that maps to no remote consumer", async () => {
    const context = setup();
    const error = new AgentError("parameter_ticket_unavailable");
    context.doubles.parameters.requireTicket.mockRejectedValue(error);
    await expect(validate(context, { nodes: [ticketNode] })).rejects.toBe(
      error,
    );
    context.doubles.tasks.snapshot.mockRejectedValue(error);
    await expect(
      validate(context, { nodes: [{ id: "t", type: "task", taskId: "x" }] }),
    ).rejects.toBe(error);
  });

  it("collects issues of remote consumers", async () => {
    const context = setup();
    context.doubles.parameters.requireTicket.mockRejectedValue(
      new AgentError("parameter_ticket_unavailable"),
    );
    const error = await validate(context, {
      nodes: [ticketNode],
      steps: [consumerStep],
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AgentPlanValidationError);
    expect(issuesOf(error)).toEqual([
      { nodeId: "consumer", port: "x", type: "text" },
    ]);
  });

  it("maps an unavailable task to the remote consumers", async () => {
    const context = setup();
    context.doubles.tasks.snapshot.mockRejectedValue(
      new AgentError("parameter_ticket_unavailable"),
    );
    const error = await validate(context, {
      nodes: [{ id: "p", type: "task", taskId: "x" }],
      steps: [consumerStep],
    }).catch((caught: unknown) => caught);
    expect(issuesOf(error)).toEqual([
      { nodeId: "consumer", port: "x", type: "ticket" },
    ]);
  });

  it("keeps issues of a named parameter only for that parameter", async () => {
    const context = setup();
    context.doubles.parameters.requireTicket.mockRejectedValue(
      new AgentError("parameter_ticket_unavailable"),
    );
    const own = {
      ...consumerStep,
      id: "p",
      configuration: {
        template: {
          parameters: [
            {
              name: "x",
              type: "text",
              defaultValue: { type: "ticket", ticketId: "t" },
            },
            { name: "y", type: "ticket" },
          ],
        },
      },
    };
    const error = await validate(context, { steps: [own] }).catch(
      (caught: unknown) => caught,
    );
    expect(issuesOf(error)).toEqual([{ nodeId: "p", port: "x", type: "text" }]);
  });
});

describe("remoteReferenceIssues", () => {
  it("maps an unavailable task to ticket issues and asset failures of local steps", () => {
    const plan = double({
      steps: [
        {
          id: "local",
          bindings: { x: { kind: "source", nodeId: "t" } },
          configuration: {
            template: { parameters: [{ name: "x", type: "text" }] },
          },
        },
        { id: "bare", executionTarget: { kind: "remote" } },
      ],
    });
    const source = double({ id: "t", type: "task" });
    expect(remoteReferenceIssues(plan, source, new Error("x"))).toEqual([]);
    expect(
      remoteReferenceIssues(
        plan,
        source,
        Object.assign(new Error("x"), { isAsset: true }),
      ),
    ).toEqual([{ nodeId: "local", port: "x", type: "ticket" }]);
  });
});

describe("validatePlanReferences asset files", () => {
  const file = { assetId: "a", digest: "d", size: 1 };

  it("accepts unchanged files once per asset", async () => {
    const context = setup();
    await validate(context, {
      nodes: [
        { id: "n1", type: "asset", file },
        { id: "n2", type: "asset" },
        {
          id: "s",
          type: "stack",
          entries: [{ type: "asset", file }, { type: "text" }],
        },
        { id: "other", type: "end" },
      ],
    });
    expect(context.doubles.planAssets.describe).toHaveBeenCalledTimes(1);
  });

  it("refuses files without a service, of another project or changed", async () => {
    const plan = { nodes: [{ id: "n1", type: "asset", file }] };
    await expect(
      validate(setup({ withoutOptional: true }), plan),
    ).rejects.toMatchObject({ code: "parameter_asset_transfer_unsupported" });
    const other = setup();
    other.doubles.planAssets.describe.mockResolvedValue({ projectId: "x" });
    await expect(validate(other, plan)).rejects.toMatchObject({
      code: "plan_asset_missing",
    });
    for (const stored of [
      { digest: "other", size: 1 },
      { digest: "d", size: 2 },
    ]) {
      const changed = setup();
      changed.doubles.planAssets.describe.mockResolvedValue({
        projectId: "project",
        ...stored,
      });
      await expect(validate(changed, plan)).rejects.toMatchObject({
        code: "plan_asset_changed",
      });
    }
  });
});
