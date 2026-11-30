import { beforeEach, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  bindGroupStep,
  prepareGroupParameters,
  withGroupIterationInputs,
} from "./AgentPlanGroupParameters";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type {
  BoundAgentParameters,
  bindAgentParameters,
} from "./AgentParameterBinding";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { PreparedAgentParameters } from "./AgentParameterService";
import type { AgentPlanStepSnapshot } from "./AgentPlanSnapshot";

const mocks = vi.hoisted(() => ({
  bind: vi.fn<typeof bindAgentParameters>(),
  planBindings: vi.fn(),
  validateContext: vi.fn(),
  retain: vi.fn(),
  validateRuntimes: vi.fn(),
  runtimeFields: vi.fn(),
  compatible: vi.fn(),
}));

vi.mock("./AgentParameterBinding", () => ({
  bindAgentParameters: mocks.bind,
}));
vi.mock("./AgentPlanBindings", () => ({ planBindings: mocks.planBindings }));
vi.mock("./AgentPlanParameterContext", () => ({
  validatePlanParameterContext: mocks.validateContext,
}));
vi.mock("./AgentPlanTicketSnapshots", () => ({
  retainTicketSnapshots: mocks.retain,
}));
vi.mock("./AgentPlanGroupRuntime", () => ({
  groupRuntimeFields: mocks.runtimeFields,
  requireCompatibleFields: mocks.compatible,
  validateGroupRuntimes: mocks.validateRuntimes,
}));

function isGroup(value: unknown): value is AgentPlanGroup {
  return typeof value === "object" && value !== null;
}

function isStep(value: unknown): value is AgentPlanStepSnapshot {
  return typeof value === "object" && value !== null;
}

function isPrepared(value: unknown): value is PreparedAgentParameters {
  return typeof value === "object" && value !== null;
}

function groupOf(): AgentPlanGroup {
  const value: unknown = {
    id: "g",
    parameters: [{ id: "p1", name: "topic" }],
    bindings: { topic: { kind: "source", nodeId: "t1" } },
    steps: [
      {
        id: "a",
        type: "agent",
        bindings: {
          topic: { kind: "source", nodeId: "p1" },
          outside: { kind: "source", nodeId: "elsewhere" },
          prior: { kind: "previous" },
        },
      },
    ],
  };
  if (!isGroup(value)) throw new Error("fixture");
  return value;
}

function boundOf(values: object): BoundAgentParameters {
  const value: unknown = {
    markdown: "",
    directory: null,
    values,
    wikiVersions: {},
    tickets: {},
    assetInputs: [],
  };
  if (!isBound(value)) throw new Error("fixture");
  return value;
}

function isBound(value: unknown): value is BoundAgentParameters {
  return typeof value === "object" && value !== null;
}

function preparedOf(extra: object = {}): PreparedAgentParameters {
  const value: unknown = {
    parameters: { values: {} },
    references: [],
    tickets: {},
    wiki: {},
    directory: null,
    ...extra,
  };
  if (!isPrepared(value)) throw new Error("fixture");
  return value;
}

function stepOf(id: string, extra: object = {}): AgentPlanStepSnapshot {
  const value: unknown = {
    step: { id, agentId: "agent", bindings: {} },
    groupId: "g",
    template: { markdown: "text", parameters: [], directoryParameter: null },
    prepared: preparedOf(),
    ...extra,
  };
  if (!isStep(value)) throw new Error("fixture");
  return value;
}

const run: AgentPlanRun = {
  id: "run",
  planId: "plan",
  planName: "Plan",
  planRevision: 1,
  userId: "user",
  startedAt: "2026-01-01T00:00:00Z",
  status: "running",
  stopRequested: false,
  steps: [],
};

const prepare = vi.fn();
const taskSnapshot = vi.fn();
const dependencies = {
  parameters: { prepare },
  tasks: { snapshot: taskSnapshot },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.retain.mockImplementation(
    (unusedPrevious: unknown, next: unknown) => next,
  );
  mocks.runtimeFields.mockReturnValue({});
  mocks.bind.mockResolvedValue(boundOf({}));
});

function snapshotOf(options: {
  readonly nodes?: readonly object[];
  readonly groups?: readonly AgentPlanGroup[];
  readonly steps?: readonly AgentPlanStepSnapshot[];
}): ReturnType<typeof readPlanSnapshot> {
  return readPlanSnapshot({
    plan: {
      id: "plan",
      projectId: "project",
      workspaceId: "workspace",
      nodes: options.nodes ?? [],
      edges: [],
    },
    groups: options.groups,
    steps: options.steps ?? [],
  });
}

it("rejects an unknown group and a group without members", async () => {
  await expect(
    prepareGroupParameters(dependencies, run, snapshotOf({}), "g"),
  ).rejects.toThrow(AgentError);
  await expect(
    prepareGroupParameters(
      dependencies,
      run,
      snapshotOf({
        groups: [groupOf()],
        steps: [stepOf("a", { groupId: "x" })],
      }),
      "g",
    ),
  ).rejects.toThrow(AgentError);
});

it("returns the snapshot of a group without input aliases", async () => {
  const group = { ...groupOf(), steps: [] };
  const snapshot = snapshotOf({ groups: [group], steps: [stepOf("a")] });
  expect(await prepareGroupParameters(dependencies, run, snapshot, "g")).toBe(
    snapshot,
  );
});

it("prepares shared values once and binds each member of the group", async () => {
  taskSnapshot.mockResolvedValue({ id: "task" });
  prepare.mockResolvedValue(
    preparedOf({
      parameters: { values: { topic: { type: "text", text: "T" } } },
    }),
  );
  const member = stepOf("a");
  const outsider = stepOf("b", { groupId: "other" });
  const snapshot = snapshotOf({
    nodes: [
      { id: "t1", type: "task", taskId: "task-1" },
      { id: "t2", type: "task", taskId: "task-2" },
      { id: "x", type: "agent" },
    ],
    groups: [groupOf()],
    steps: [member, outsider],
  });
  const prepared = await prepareGroupParameters(
    dependencies,
    run,
    snapshot,
    "g",
  );
  expect(taskSnapshot).toHaveBeenCalledTimes(1);
  expect(taskSnapshot).toHaveBeenCalledWith("user", "project", "task-1");
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(prepared.steps[1]).toBe(outsider);
  expect(prepared.steps[0]).not.toBe(member);
  expect(mocks.validateRuntimes).toHaveBeenCalledTimes(1);
});

it("rejects a member that the group does not contain", async () => {
  await expect(
    bindGroupStep(groupOf(), stepOf("unknown"), preparedOf()),
  ).rejects.toThrow(AgentError);
});

it("copies shared values into the bound inputs and keeps outside references", async () => {
  const shared = preparedOf({
    parameters: { values: { topic: { type: "workspace", workspaceId: "w1" } } },
    references: [{ id: "w1" }, { id: "w2" }],
    tickets: { t: { id: "t" } },
    wiki: { p: { id: "p" } },
  });
  mocks.bind.mockResolvedValue(boundOf({}));
  const step = stepOf("a", {
    prepared: preparedOf({
      references: [{ id: "own" }],
      parameters: { values: {} },
    }),
  });
  const bound = await bindGroupStep(groupOf(), step, shared);
  const call = mocks.bind.mock.calls[0];
  expect(call?.[1]).toEqual({
    topic: { type: "workspace", workspaceId: "w1" },
  });
  expect(bound.prepared.references.map((entry) => entry.id)).toEqual([
    "own",
    "w1",
  ]);
  expect(mocks.compatible).toHaveBeenCalledTimes(1);
  expect(mocks.validateContext).toHaveBeenCalledTimes(1);
});

it("uses a null value for a shared input the group did not receive", async () => {
  await bindGroupStep(groupOf(), stepOf("a"), preparedOf());
  expect(mocks.bind.mock.calls[0]?.[1]).toEqual({ topic: null });
});

it("resolves tickets, workspaces and wiki pages of the member only from its references", async () => {
  const step = stepOf("a", {
    prepared: preparedOf({
      references: [{ id: "w" }],
      tickets: { t: { id: "t" } },
      wiki: { p: { id: "p" } },
    }),
  });
  await bindGroupStep(groupOf(), step, preparedOf());
  const resolvers = mocks.bind.mock.calls[0]?.[2];
  await expect(resolvers?.ticket?.("t")).resolves.toEqual({ id: "t" });
  await expect(resolvers?.ticket?.("none")).rejects.toThrow(AgentError);
  await expect(resolvers?.workspace("w")).resolves.toEqual({ id: "w" });
  await expect(resolvers?.workspace("none")).rejects.toThrow(AgentError);
  await expect(resolvers?.wiki("p")).resolves.toEqual({ id: "p" });
  await expect(resolvers?.wiki("none")).rejects.toThrow(AgentError);
});

it("takes the directory from a bound workspace parameter", async () => {
  const template = {
    markdown: "",
    parameters: [],
    directoryParameter: "dir",
  };
  const step = stepOf("a", {
    template,
    prepared: preparedOf({
      references: [{ id: "w" }],
      directory: { id: "old" },
    }),
  });
  mocks.bind.mockResolvedValueOnce(
    boundOf({ dir: { type: "workspace", workspaceId: "w" } }),
  );
  mocks.bind.mockResolvedValueOnce(
    boundOf({ dir: { type: "workspace", workspaceId: "missing" } }),
  );
  mocks.bind.mockResolvedValueOnce(boundOf({ dir: null }));
  const found = await bindGroupStep(groupOf(), step, preparedOf());
  expect(found.prepared.directory).toEqual({ id: "w" });
  const missing = await bindGroupStep(groupOf(), step, preparedOf());
  expect(missing.prepared.directory).toBeNull();
  const unchanged = await bindGroupStep(groupOf(), step, preparedOf());
  expect(unchanged.prepared.directory).toEqual({ id: "old" });
});

it("keeps the prepared member outside loops as it is", () => {
  const prepared = stepOf("a");
  expect(withGroupIterationInputs(prepared, stepOf("a"))).toBe(prepared);
});

it("keeps the result bindings of the current loop iteration", () => {
  const prepared = stepOf("a", {
    step: {
      id: "a",
      bindings: {
        kept: { kind: "previous" },
        gone: { kind: "previous" },
        nil: { kind: "previous" },
        fixed: { kind: "value" },
      },
    },
    prepared: preparedOf({
      parameters: {
        values: { kept: "old", gone: "old", nil: "old", fixed: "f" },
      },
    }),
  });
  const current = stepOf("a", {
    loopId: "loop",
    step: { id: "a", bindings: { replaced: { kind: "value" } } },
    prepared: preparedOf({
      parameters: { values: { kept: "new", nil: undefined } },
    }),
  });
  const merged = withGroupIterationInputs(prepared, current);
  expect(merged.prepared.parameters.values).toEqual({
    kept: "new",
    nil: null,
    fixed: "f",
  });
  expect(merged.step.bindings).toEqual({ replaced: { kind: "value" } });
});
