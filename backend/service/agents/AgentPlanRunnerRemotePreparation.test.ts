import { beforeEach, describe, expect, it, vi } from "vitest";

import { hasPlanGroupAliases } from "@/definition/AgentPlanGroup";

import { bindGroupStep } from "./AgentPlanGroupParameters";
import { AgentPlanRunnerRemotePreparation } from "./AgentPlanRunnerRemotePreparation";
import {
  remoteGroupParameters,
  remoteSessionInput,
  remoteSessionSnapshot,
} from "./AgentPlanRemoteSession";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: vi.fn((value: unknown) => JSON.stringify(value)),
}));
vi.mock("@/definition/AgentPlanGroup", () => ({
  hasPlanGroupAliases: vi.fn(() => true),
}));
vi.mock("./AgentPlanGroupParameters", () => ({
  bindGroupStep: vi.fn(async (...args: [object, object]) => ({
    ...args[1],
    bound: true,
  })),
}));
vi.mock("./AgentPlanRemoteSession", () => ({
  remoteSessionSnapshot: vi.fn(() => ({ prepared: "shared" })),
  remoteGroupParameters: vi.fn(() => "group-parameters"),
  remoteSessionInput: vi.fn(async () => ({ input: { prompt: "p" } })),
}));

const plan = {
  projectId: "project",
  nodes: [
    { id: "n1", type: "task", taskId: "t1" },
    { id: "n2", type: "task", taskId: "t2" },
    { id: "n3", type: "wiki" },
  ],
};

const group = {
  id: "g",
  parameters: [],
  bindings: {
    a: { kind: "source", nodeId: "n1" },
    b: { kind: "literal" },
  },
};

function snapshotOf(overrides: object = {}): never {
  return double({
    plan,
    groups: [group],
    steps: [
      {
        groupId: "g",
        step: { id: "s1", configuration: { template: {} } },
        template: {},
      },
      { groupId: undefined, step: { id: "s2" } },
    ],
    remoteSteps: [
      { step: { id: "s1", type: "agent" }, target: "T", parameters: { p: 1 } },
      { step: { id: "s2", type: "agent" }, target: "T" },
      { step: { id: "other", type: "script" }, target: "T" },
    ],
    ...overrides,
  });
}

const run = double({ userId: "u", planId: "plan" });

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly dependencies: {
    readonly access: Record<string, Mock>;
    readonly tasks: Record<string, Mock>;
    readonly parameters: Record<string, Mock>;
    readonly validateModel: Mock;
  };
  readonly preparation: AgentPlanRunnerRemotePreparation;
}

function setup(overrides: object = {}): Setup {
  const dependencies = {
    access: { require: vi.fn(async () => {}) },
    tasks: { snapshot: vi.fn(async () => ({ id: "snap" })) },
    parameters: { authorize: vi.fn(async () => {}) },
    prepare: vi.fn(async () => ({ parameters: { values: {} } })),
    validateModel: vi.fn(async () => {}),
    target: vi.fn(async () => "T"),
    ...overrides,
  };
  return {
    dependencies,
    preparation: new AgentPlanRunnerRemotePreparation(dependencies as never),
  };
}

beforeEach(() => {
  vi.mocked(hasPlanGroupAliases).mockReturnValue(true);
  vi.mocked(remoteSessionSnapshot).mockReturnValue(
    double({ prepared: "shared" }),
  );
});

describe("authorizeScript", () => {
  const source = double({ step: { id: "s1" } });

  it("accepts an unchanged target", async () => {
    const { preparation, dependencies } = setup();
    await preparation.authorizeScript(run, snapshotOf(), source);
    expect(dependencies.access.require).toHaveBeenCalledWith("u", "plan");
  });

  it("rejects a changed or unknown target", async () => {
    const { preparation } = setup({ target: vi.fn(async () => "other") });
    await expect(
      preparation.authorizeScript(run, snapshotOf(), source),
    ).rejects.toThrow();
    await expect(
      setup().preparation.authorizeScript(
        run,
        snapshotOf({ remoteSteps: undefined }),
        source,
      ),
    ).rejects.toThrow();
  });
});

describe("prepareGroupSession", () => {
  it("rejects an unknown group or a group without a configured step", async () => {
    const { preparation } = setup();
    await expect(
      preparation.prepareGroupSession(run, snapshotOf(), "missing"),
    ).rejects.toThrow();
    await expect(
      preparation.prepareGroupSession(
        run,
        snapshotOf({ groups: undefined }),
        "g",
      ),
    ).rejects.toThrow();
    await expect(
      preparation.prepareGroupSession(
        run,
        snapshotOf({ steps: [{ groupId: "g", step: {} }] }),
        "g",
      ),
    ).rejects.toThrow();
  });

  it("keeps a group without aliases", async () => {
    vi.mocked(hasPlanGroupAliases).mockReturnValue(false);
    const snapshot = snapshotOf();
    const { preparation } = setup();
    expect(await preparation.prepareGroupSession(run, snapshot, "g")).toBe(
      snapshot,
    );
  });

  it("binds the group steps and remote parameters", async () => {
    const { preparation, dependencies } = setup();
    const result = (await preparation.prepareGroupSession(
      run,
      snapshotOf(),
      "g",
    )) as never as {
      steps: object[];
      remoteSteps: { parameters?: unknown }[];
    };
    expect(dependencies.tasks.snapshot).toHaveBeenCalledTimes(1);
    expect(dependencies.tasks.snapshot).toHaveBeenCalledWith(
      "u",
      "project",
      "t1",
    );
    expect(result.steps[0]).toMatchObject({ bound: true });
    expect(result.steps[1]).not.toHaveProperty("bound");
    expect(result.remoteSteps[0].parameters).toBe("group-parameters");
    expect(result.remoteSteps[1].parameters).toBeUndefined();
    expect(remoteGroupParameters).toHaveBeenCalledTimes(1);
    expect(bindGroupStep).toHaveBeenCalledTimes(1);
  });

  it("handles a snapshot without remote steps", async () => {
    const { preparation } = setup();
    const result = await preparation.prepareGroupSession(
      run,
      snapshotOf({ remoteSteps: undefined }),
      "g",
    );
    expect(result.remoteSteps).toBeUndefined();
  });

  it("fails when the prepared step has no parameters", async () => {
    const { preparation } = setup({ prepare: vi.fn(async () => ({})) });
    await expect(
      preparation.prepareGroupSession(run, snapshotOf(), "g"),
    ).rejects.toThrow();
  });

  it("fails when a bound task needs a missing task service", async () => {
    const { preparation } = setup({ tasks: undefined });
    await expect(
      preparation.prepareGroupSession(run, snapshotOf(), "g"),
    ).rejects.toThrow();
  });
});

describe("prepareSession", () => {
  const source = double({ step: { id: "s1" } });

  it("rejects an unknown or non-agent step", async () => {
    const { preparation } = setup();
    await expect(
      preparation.prepareSession(
        run,
        snapshotOf(),
        double({ step: { id: "zz" } }),
      ),
    ).rejects.toThrow();
    await expect(
      preparation.prepareSession(
        run,
        snapshotOf(),
        double({ step: { id: "other" } }),
      ),
    ).rejects.toThrow();
    await expect(
      preparation.prepareSession(
        run,
        snapshotOf({ remoteSteps: undefined }),
        source,
      ),
    ).rejects.toThrow();
  });

  it("authorizes the inputs and again before start", async () => {
    const { preparation, dependencies } = setup();
    const prepared = await preparation.prepareSession(
      run,
      snapshotOf(),
      source,
    );
    expect(remoteSessionInput).toHaveBeenCalled();
    expect(dependencies.validateModel).toHaveBeenCalledTimes(1);
    expect(dependencies.parameters.authorize).toHaveBeenCalledWith(
      "u",
      { p: 1 },
      { projectId: "project", target: "T" },
    );
    await prepared.input.beforeStart?.();
    expect(dependencies.validateModel).toHaveBeenCalledTimes(2);
  });

  it("skips parameter authorization without parameters or service", async () => {
    const { preparation, dependencies } = setup();
    await preparation.prepareSession(
      run,
      snapshotOf(),
      double({
        step: { id: "s2" },
      }),
    );
    expect(dependencies.parameters.authorize).not.toHaveBeenCalled();
    const withoutService = setup({ parameters: undefined });
    await withoutService.preparation.prepareSession(run, snapshotOf(), source);
  });

  it("rejects a changed target", async () => {
    const { preparation } = setup({ target: vi.fn(async () => "other") });
    await expect(
      preparation.prepareSession(run, snapshotOf(), source),
    ).rejects.toThrow();
  });
});
