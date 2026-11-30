import { describe, expect, it, vi } from "vitest";

import {
  readPlanListRequest,
  readPlanReadRequest,
  readPlanReportsRequest,
  readPlanRunRequest,
  readPlanRunsRequest,
  readPlanSourcesRequest,
  readPlanWriteRequest,
} from "./AgentPlanOperationInput";

vi.mock("@/backend/agents/AgentPlanInput", () => ({
  readPlanBinding: vi.fn((input: unknown) => ({ kind: "read", input })),
}));
vi.mock("./AgentPlanGroupChangeInput", () => ({
  readPlanGroupChange: vi.fn((grouped: { action: string }) => ({
    action: grouped.action,
    grouped: true,
  })),
}));
vi.mock("./AgentPlanTeamInput", () => ({
  readPlanOwnerParameter: vi.fn((input: unknown) => input),
  readPlanTeamsParameter: vi.fn((input: unknown) => input),
}));
vi.mock("./PageAgentOperationInput", () => ({
  readPageAgentRevision: vi.fn((input: unknown) => input),
  readPageAgentSharing: vi.fn((input: unknown) => input),
}));

const target = { operationId: "op", planId: "plan", expectedRevision: 3 };

function change(input: unknown): unknown {
  const request = readPlanWriteRequest("plans.update", {
    ...target,
    changes: [input],
  });
  return request.changes[0];
}

function invalid(run: () => unknown): void {
  expect(run).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
}

describe("changes", () => {
  it("delegates group changes", () => {
    for (const action of [
      "placeNode",
      "placeLoopNode",
      "ungroup",
      "insertTemplate",
    ])
      expect(change({ action })).toEqual({ action, grouped: true });
  });

  it("adds nodes with their default fields", () => {
    expect(
      change({
        action: "addNode",
        node: { type: "signal", id: "n", x: 1, name: "s" },
      }),
    ).toEqual({
      action: "addNode",
      type: "signal",
      id: "n",
      fields: { bindings: {}, x: 1, name: "s" },
    });
    expect(
      change({ action: "addNode", node: { type: "task", taskId: "t" } }),
    ).toEqual({
      action: "addNode",
      type: "task",
      id: null,
      fields: { taskId: "t" },
    });
    expect(
      change({
        action: "addNode",
        node: { type: "jump", direction: "in", name: "j" },
      }),
    ).toMatchObject({ fields: { isEnabled: true, inputs: [], name: "j" } });
    expect(
      change({ action: "addNode", node: { type: "jump", direction: "out" } }),
    ).toMatchObject({ fields: { wait: "continue", workspace: "own" } });
  });

  it.each([
    [{ action: "addNode", node: { type: "unknown" } }],
    [{ action: "addNode", node: { type: "jump" } }],
    [
      {
        action: "addNode",
        node: { type: "jump", direction: "in", target: "x" },
      },
    ],
    [{ action: "addNode", node: { type: "task", other: 1 } }],
    [{ action: "addNode" }],
    [{ action: "unknown" }],
    [{}],
  ])("refuses an invalid addition %j", (input) => {
    invalid(() => change(input));
  });
});

describe("changes of nodes and links", () => {
  it("updates node fields", () => {
    expect(
      change({
        action: "updateNode",
        nodeId: "n",
        fields: { x: 1, taskId: "t" },
      }),
    ).toEqual({
      action: "updateNode",
      nodeId: "n",
      fields: { x: 1, taskId: "t" },
    });
    invalid(() => change({ action: "updateNode", nodeId: "n", fields: {} }));
    invalid(() =>
      change({ action: "updateNode", nodeId: "n", fields: { bogus: 1 } }),
    );
  });

  it("removes nodes", () => {
    expect(change({ action: "removeNode", nodeId: "n" })).toEqual({
      action: "removeNode",
      nodeId: "n",
    });
  });

  it("connects with and without ports", () => {
    expect(change({ action: "connect", from: "a", to: "b" })).toEqual({
      action: "connect",
      from: "a",
      to: "b",
      ports: null,
    });
    expect(
      change({
        action: "disconnect",
        from: "a",
        to: "b",
        fromPort: "o",
        toPort: "i",
      }),
    ).toMatchObject({ ports: { fromPort: "o", toPort: "i" } });
    invalid(() =>
      change({ action: "connect", from: "a", to: "b", fromPort: "o" }),
    );
    invalid(() =>
      change({ action: "connect", from: "a", to: "b", toPort: "i" }),
    );
  });

  it("binds and unbinds", () => {
    expect(
      change({
        action: "bind",
        nodeId: "n",
        parameter: "p",
        binding: { b: 1 },
      }),
    ).toMatchObject({ action: "bind", binding: { kind: "read" } });
    expect(change({ action: "unbind", nodeId: "n", parameter: "p" })).toEqual({
      action: "unbind",
      nodeId: "n",
      parameter: "p",
    });
  });

  it("limits the number of changes", () => {
    invalid(() =>
      readPlanWriteRequest("plans.update", { ...target, changes: "x" }),
    );
    invalid(() =>
      readPlanWriteRequest("plans.update", {
        ...target,
        changes: Array.from({ length: 201 }, () => ({
          action: "removeNode",
          nodeId: "n",
        })),
      }),
    );
  });
});

describe("read requests", () => {
  it("reads a plan list request", () => {
    expect(readPlanListRequest({})).toEqual({
      text: null,
      projectId: null,
      cursor: undefined,
      limit: undefined,
    });
    expect(
      readPlanListRequest({
        text: " a ",
        projectId: "p",
        cursor: "c",
        limit: 5,
      }),
    ).toEqual({ text: "a", projectId: "p", cursor: "c", limit: 5 });
    for (const text of [1, " ", "x".repeat(121)])
      invalid(() => readPlanListRequest({ text }));
  });

  it("reads a plan read request", () => {
    expect(
      readPlanReadRequest({ planId: "p", cursor: "c", maxBytes: 1 }),
    ).toEqual({
      planId: "p",
      cursor: "c",
      maxBytes: 1,
    });
  });

  it("reads the sources request", () => {
    expect(readPlanSourcesRequest({})).toBeNull();
    expect(readPlanSourcesRequest({ workspaceId: "w" })).toBe("w");
  });

  it("reads a runs request", () => {
    expect(readPlanRunsRequest({ planId: "p" })).toMatchObject({
      order: "newest",
    });
    expect(
      readPlanRunsRequest({ planId: "p", order: "oldest", limit: 2 }),
    ).toMatchObject({ order: "oldest", limit: 2 });
    invalid(() => readPlanRunsRequest({ planId: "p", order: "other" }));
  });

  it("reads a run selection", () => {
    expect(readPlanRunRequest({ runId: "r" })).toEqual({
      runId: "r",
      planId: null,
    });
    expect(readPlanRunRequest({ runId: "r", planId: "p" })).toEqual({
      runId: "r",
      planId: "p",
    });
    expect(readPlanRunRequest({ planId: "p", select: "first" })).toEqual({
      planId: "p",
      select: "first",
    });
    expect(readPlanRunRequest({ planId: "p", select: "latest" })).toMatchObject(
      {
        select: "latest",
      },
    );
    invalid(() => readPlanRunRequest({ runId: "r", select: "latest" }));
    invalid(() => readPlanRunRequest({ planId: "p", select: "other" }));
    invalid(() => readPlanRunRequest({ planId: "p" }));
  });

  it("reads a reports request", () => {
    expect(readPlanReportsRequest({ runId: "r" })).toEqual({
      run: { runId: "r", planId: null },
      stepId: null,
    });
    expect(
      readPlanReportsRequest({ planId: "p", select: "latest", stepId: "s" }),
    ).toMatchObject({ stepId: "s" });
  });
});

describe("plans.create", () => {
  const minimal = { operationId: "op", name: " Name ", workspaceId: "w" };

  it("reads a minimal request", () => {
    expect(readPlanWriteRequest("plans.create", minimal)).toEqual({
      operation: "plans.create",
      operationId: "op",
      name: "Name",
      workspaceId: "w",
      sharing: null,
      changes: [],
    });
  });

  it("reads all optional fields", () => {
    expect(
      readPlanWriteRequest("plans.create", {
        ...minimal,
        sharing: { s: 1 },
        executionTarget: { kind: "remote", workspaceId: "w" },
        oneShot: true,
        changes: [{ action: "removeNode", nodeId: "n" }],
      }),
    ).toMatchObject({
      sharing: { s: 1 },
      executionTarget: { kind: "remote", workspaceId: "w" },
      oneShot: true,
      changes: [{ action: "removeNode" }],
    });
  });

  it.each([
    [{ name: 1 }],
    [{ name: " " }],
    [{ name: "x".repeat(121) }],
    [{ executionTarget: { kind: "bogus" } }],
    [{ oneShot: "yes" }],
  ])("refuses %j", (overrides) => {
    invalid(() =>
      readPlanWriteRequest("plans.create", { ...minimal, ...overrides }),
    );
  });
});

describe("plans.update", () => {
  it("reads every optional field", () => {
    expect(
      readPlanWriteRequest("plans.update", {
        ...target,
        name: "N",
        sharing: { s: 1 },
        workspaceId: "w",
        executionTarget: { kind: "local" },
        oneShot: false,
        teams: [{ t: 1 }],
        ownerId: "o",
      }),
    ).toMatchObject({
      name: "N",
      workspaceId: "w",
      executionTarget: { kind: "local" },
      oneShot: false,
      teams: [{ t: 1 }],
      ownerId: "o",
      parameterId: null,
    });
  });

  it("refuses an empty update", () => {
    invalid(() => readPlanWriteRequest("plans.update", target));
  });

  it.each([
    [{ name: "N" }],
    [{ sharing: { s: 1 } }],
    [{ workspaceId: "w" }],
    [{ executionTarget: { kind: "local" } }],
    [{ oneShot: true }],
    [{ changes: [{ action: "removeNode", nodeId: "n" }] }],
    [{ teams: [] }],
    [{ ownerId: "o" }],
  ])("accepts a single change %j", (overrides) => {
    expect(
      readPlanWriteRequest("plans.update", { ...target, ...overrides }),
    ).toBeDefined();
  });
});

describe("parameter operations", () => {
  it("creates a parameter", () => {
    expect(
      readPlanWriteRequest("plans.parameter.create", {
        ...target,
        name: "n",
        value: "v",
        format: "text",
        x: 1,
      }),
    ).toMatchObject({
      parameterId: null,
      changes: [
        {
          action: "addNode",
          type: "parameter",
          id: null,
          fields: { name: "n", value: "v", format: "text", x: 1 },
        },
      ],
    });
  });

  it("updates a parameter", () => {
    expect(
      readPlanWriteRequest("plans.parameter.update", {
        ...target,
        parameterId: "p",
        value: "v",
      }),
    ).toMatchObject({
      parameterId: "p",
      changes: [{ action: "updateNode", nodeId: "p", fields: { value: "v" } }],
    });
    invalid(() =>
      readPlanWriteRequest("plans.parameter.update", {
        ...target,
        parameterId: "p",
      }),
    );
  });

  it("removes a parameter", () => {
    expect(
      readPlanWriteRequest("plans.parameter.remove", {
        ...target,
        parameterId: "p",
      }),
    ).toMatchObject({ changes: [{ action: "removeNode", nodeId: "p" }] });
    invalid(() =>
      readPlanWriteRequest("plans.parameter.remove", {
        ...target,
        parameterId: "p",
        value: "v",
      }),
    );
  });
});
