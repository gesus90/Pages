import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolvedRemoteCommand } from "./AgentPlanRemoteResolvedCommand";
import {
  remoteGroupParameters,
  remoteSessionInput,
  remoteSessionSnapshot,
} from "./AgentPlanRemoteSession";

vi.mock("./AgentPlanRemoteResolvedCommand", () => ({
  resolvedRemoteCommand: vi.fn(),
}));

function loose(value: unknown): never {
  return value as never;
}

const target = {
  connectionId: "c1",
  workspaceId: "w1",
  workspaceName: "Work",
  path: "/work",
  workspaceRevision: 5,
  connectionName: "Host",
};

const agentStep = {
  id: "a1",
  type: "agent",
  instruction: "do it",
  bindings: {},
  configuration: {
    name: "Config",
    revision: 2,
    provider: "codex_cli",
    model: "m",
    reasoningEffort: "high",
    template: { markdown: "md", run: {} },
  },
};

function remoteOf(extra: object = {}): never {
  return loose({
    step: agentStep,
    target,
    command: { program: { kind: "cli", prompt: "p" }, workspace: "/work" },
    inputs: { base: "b" },
    ...extra,
  });
}

describe("remoteSessionSnapshot", () => {
  const plan = loose({ projectId: "p1" });

  it("refuses steps that are no configured agents", () => {
    expect(() =>
      remoteSessionSnapshot(
        remoteOf({ step: { ...agentStep, type: "script" } }),
        plan,
        {},
      ),
    ).toThrow();
    expect(() =>
      remoteSessionSnapshot(
        remoteOf({ step: { ...agentStep, configuration: undefined } }),
        plan,
        {},
      ),
    ).toThrow();
  });

  it("represents a remote agent without parameters", () => {
    const snapshot = remoteSessionSnapshot(remoteOf(), plan, { loopId: "l" });
    expect(snapshot).toMatchObject({
      loopId: "l",
      connectionId: "c1",
      provider: "codex_cli",
      name: "Config",
    });
    expect(snapshot.prepared.references).toEqual([]);
    expect(snapshot.prepared.parameters.values).toEqual({});
  });

  it("uses the agent account and the default provider, and maps parameters", () => {
    const parameters = {
      values: { v: { type: "text", text: "t" } },
      tickets: { t: 1 },
      wiki: { w: 2 },
      workspaces: {
        ref: {
          workspaceId: "r1",
          path: "/r",
          workspaceRevision: 3,
          connectionId: "c9",
        },
      },
    };
    const snapshot = remoteSessionSnapshot(
      remoteOf({
        step: {
          ...agentStep,
          configuration: { ...agentStep.configuration, provider: undefined },
        },
        command: { agentAccount: { id: "acct" }, program: {} },
        parameters,
      }),
      plan,
      {},
    );
    expect(snapshot.connectionId).toBe("acct");
    expect(snapshot.provider).toBe("openrouter");
    expect(snapshot.prepared.references).toEqual([
      expect.objectContaining({ id: "r1", directoryIdentity: "c9:3" }),
    ]);
    expect(snapshot.prepared.tickets).toEqual({ t: 1 });
  });
});

describe("remoteSessionInput", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  const run = loose({ userId: "u1" });

  function source(values: object): never {
    return loose({
      step: agentStep,
      template: { markdown: "md", run: {} },
      provider: "codex_cli",
      model: "m",
      reasoningEffort: "high",
      prepared: { parameters: { values } },
    });
  }

  it("refuses script and API programs before and after resolution", async () => {
    await expect(
      remoteSessionInput(
        run,
        source({}),
        remoteOf({ command: { program: { kind: "script" } } }),
      ),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      remoteSessionInput(
        run,
        source({}),
        remoteOf({ command: { program: { kind: "api" } } }),
      ),
    ).rejects.toBeInstanceOf(Error);
    vi.mocked(resolvedRemoteCommand).mockResolvedValue(
      loose({
        program: { kind: "script" },
      }),
    );
    await expect(
      remoteSessionInput(run, source({}), remoteOf()),
    ).rejects.toBeInstanceOf(Error);
  });

  it("builds the runner input from the resolved command", async () => {
    vi.mocked(resolvedRemoteCommand).mockResolvedValue(
      loose({
        workspace: "/work",
        program: { kind: "cli", prompt: "resolved" },
      }),
    );
    const parameters = { values: { old: { type: "text", text: "o" } } };
    const prepared = await remoteSessionInput(
      run,
      source({
        t: { type: "text", text: "text" },
        n: { type: "ticket" },
        z: null,
      }),
      remoteOf({ parameters }),
    );

    const call = vi.mocked(resolvedRemoteCommand).mock.calls[0]?.[1];
    expect(call?.inputs).toEqual({ base: "b", t: "text" });
    expect(call?.parameters?.values).toHaveProperty("t");
    expect(call?.command.program).toMatchObject({
      prompt: "md\n\ndo it",
    });
    expect(prepared.instruction).toBe("do it");
    expect(prepared.input).toMatchObject({
      userId: "u1",
      prompt: "resolved",
      runnerTarget: target,
      agent: { model: "m", connection: { id: "c1", name: "Host" } },
    });
  });

  it("keeps a missing parameter set missing", async () => {
    vi.mocked(resolvedRemoteCommand).mockResolvedValue(
      loose({
        workspace: "/work",
        program: { kind: "cli", prompt: "resolved" },
      }),
    );
    await remoteSessionInput(run, source({}), remoteOf());
    expect(
      vi.mocked(resolvedRemoteCommand).mock.calls[0]?.[1].parameters,
    ).toBeUndefined();
  });
});

describe("remoteGroupParameters (1)", () => {
  const group = loose({
    steps: [
      {
        id: "child",
        type: "agent",
        bindings: {
          mine: { kind: "source", nodeId: "port1" },
          lost: { kind: "source", nodeId: "nowhere" },
          other: { kind: "result", stepId: "x" },
        },
      },
    ],
    parameters: [{ id: "port1", name: "shared" }],
  });

  const own = (extra: object = {}): never =>
    loose({
      step: { id: "child" },
      parameters: {
        values: { keep: null },
        assets: [
          { file: { parameter: "mine", name: "old" } },
          { file: { parameter: "keep", name: "kept" } },
        ],
        resources: [
          { parameter: "mine", id: "old" },
          { parameter: "keep", id: "kept" },
        ],
        tickets: { a: 1 },
        wiki: {},
        workspaces: {},
      },
      ...extra,
    });

  const shared = loose({
    values: { shared: { type: "text", text: "s" } },
    assets: [
      { file: { parameter: "shared", name: "new" } },
      { file: { parameter: "unrelated", name: "u" } },
    ],
    resources: [
      { parameter: "shared", id: "new" },
      { parameter: "unrelated", id: "u" },
    ],
    tickets: { b: 2 },
    wiki: { w: 1 },
    workspaces: { ws: 1 },
  });

  it("refuses an unknown member or missing parameters", () => {
    expect(() =>
      remoteGroupParameters(
        group,
        loose({ step: { id: "ghost" }, parameters: {} }),
        shared,
      ),
    ).toThrow();
    expect(() =>
      remoteGroupParameters(group, loose({ step: { id: "child" } }), shared),
    ).toThrow();
  });

  it("renames shared manifests to the member's parameter", () => {
    const result = remoteGroupParameters(group, own(), shared);
    expect(result.values).toEqual({
      keep: null,
      mine: { type: "text", text: "s" },
    });
    expect(result.assets.map((asset) => asset.file)).toEqual([
      { parameter: "keep", name: "kept" },
      { parameter: "mine", name: "new" },
    ]);
    expect(result.resources).toEqual([
      { parameter: "keep", id: "kept" },
      { parameter: "mine", id: "new" },
    ]);
    expect(result.tickets).toEqual({ a: 1, b: 2 });
  });

  it("binds a missing shared value as null", () => {
    const result = remoteGroupParameters(
      group,
      own(),
      loose({
        ...(shared as object),
        values: {},
      }),
    );
    expect(result.values.mine).toBeNull();
  });
});

describe("remoteGroupParameters (2)", () => {
  const group = loose({
    steps: [
      {
        id: "child",
        type: "agent",
        bindings: {
          mine: { kind: "source", nodeId: "port1" },
          lost: { kind: "source", nodeId: "nowhere" },
          other: { kind: "result", stepId: "x" },
        },
      },
    ],
    parameters: [{ id: "port1", name: "shared" }],
  });

  const own = (extra: object = {}): never =>
    loose({
      step: { id: "child" },
      parameters: {
        values: { keep: null },
        assets: [
          { file: { parameter: "mine", name: "old" } },
          { file: { parameter: "keep", name: "kept" } },
        ],
        resources: [
          { parameter: "mine", id: "old" },
          { parameter: "keep", id: "kept" },
        ],
        tickets: { a: 1 },
        wiki: {},
        workspaces: {},
      },
      ...extra,
    });

  const shared = loose({
    values: { shared: { type: "text", text: "s" } },
    assets: [
      { file: { parameter: "shared", name: "new" } },
      { file: { parameter: "unrelated", name: "u" } },
    ],
    resources: [
      { parameter: "shared", id: "new" },
      { parameter: "unrelated", id: "u" },
    ],
    tickets: { b: 2 },
    wiki: { w: 1 },
    workspaces: { ws: 1 },
  });

  it("includes agents of the group's loops", () => {
    const withLoops = loose({
      ...(group as object),
      steps: [],
      loops: [
        {
          steps: [
            {
              id: "child",
              type: "agent",
              bindings: { mine: { kind: "source", nodeId: "port1" } },
            },
          ],
        },
      ],
    });
    expect(remoteGroupParameters(withLoops, own(), shared).values.mine).toEqual(
      { type: "text", text: "s" },
    );
  });
});
