import { describe, expect, it } from "vitest";

import { writePlanNotation } from "./PlanNotationWriter";

const AT = { x: 0, y: 0 };
const REMOTE = "22222222-2222-4222-8222-222222222222";

function agentChoice(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name,
    model: "gpt",
    reasoningEffort: null,
    provider: null,
    purposes: [],
    revision: 1,
    configuration: {
      markdown: "",
      parameters: [],
      directoryParameter: null,
      accessMode: "shared",
    },
    availability: {
      isUsable: true,
      reason: null,
      personalChoices: [
        { id: "pa1", name: "Pers" },
        { id: "pa2", name: "auto" },
      ],
    },
    ...extra,
  };
}

function write(
  nodes: readonly unknown[],
  options: {
    readonly plan?: Record<string, unknown>;
    readonly sources?: Record<string, unknown>;
  } = {},
): string {
  const catalogue: unknown = {
    workspaces: [{ id: "ws1", name: "Main" }],
    sources: {
      agents: [agentChoice("a1", "Coder"), agentChoice("a2", "Coder")],
      tasks: [
        { id: "t1", key: "PG-1" },
        { id: "t2", key: "PG-1" },
        { id: "t3", key: "PG 3" },
        { id: "t4", key: "PG-4" },
        { id: "t5", key: "PG,5" },
      ],
      interpreters: [
        { id: "bash", name: "Bash" },
        { id: "rbash", name: "Bash", runnerWorkspaceId: REMOTE },
      ],
      remoteTargets: [{ workspaceId: REMOTE, workspaceName: "Remote box" }],
      ...options.sources,
    },
    wikiPages: [{ id: "w1", title: "Home" }],
  };
  const stored: unknown = {
    name: "P",
    workspaceId: "ws1",
    usage: "private",
    sharing: { isGlobal: false, targets: [], operator: "or" },
    globals: {},
    nodes,
    edges: [],
    revision: 1,
    ...options.plan,
  };
  return writePlanNotation(stored as never, catalogue as never);
}

function line(text: string, id: string): string {
  const found = text.split("\n").find((entry) => entry.trim().startsWith(id));
  if (found === undefined) throw new Error(`no line for ${id}`);
  return found.trim();
}

describe("jump, signal, start and end nodes", () => {
  const out = (id: string, extra: Record<string, unknown>): unknown => ({
    id,
    type: "jump",
    direction: "out",
    target: null,
    wait: "continue",
    timeout: { kind: "minutes", minutes: 60 },
    workspace: "own",
    inputs: [],
    returns: [],
    bindings: {},
    ...AT,
    ...extra,
  });

  it("writes calls with every setting", () => {
    const text = write([
      out("o1", {}),
      out("o2", {
        name: "Call",
        target: {
          planId: "p",
          entryNodeId: "e",
          planName: "P",
          entryName: "E",
        },
        wait: "signal",
        signalName: "go",
        timeout: { kind: "unlimited" },
        workspace: "shared",
        payloadType: "number",
        inputs: [
          { name: "a", type: "ticket", isRequired: true, defaultValue: null },
        ],
        returns: [{ name: "r", type: "text" }],
      }),
      out("o3", {
        timeout: { kind: "minutes", minutes: 5 },
        inputs: [
          {
            name: "a",
            type: "text",
            isRequired: false,
            defaultValue: { type: "text", text: "d" },
          },
          { name: "b c", type: "text", isRequired: false, defaultValue: null },
        ],
      }),
    ]);
    expect(line(text, "o1 ")).toBe("o1 [type=jump, direction=out];");
    const full = line(text, "o2 ");
    expect(full).toContain('name="Call"');
    expect(full).toContain("wait=signal, signalName=go");
    expect(full).toContain("timeoutMinutes=unlimited");
    expect(full).toContain("workspace=shared");
    expect(full).toContain("payloadType=number");
    expect(full).toContain('inputs="a:ticket!"');
    expect(full).toContain('returns="r"');
    const custom = line(text, "o3 ");
    expect(custom).toContain("timeoutMinutes=5");
    expect(custom).toContain("inputs=");
    expect(custom).not.toContain('inputs="a');
  });
});

describe("receiving jumps, signals, starts and ends", () => {
  const inbound = (id: string, extra: Record<string, unknown>): unknown => ({
    id,
    type: "jump",
    direction: "in",
    name: id,
    isEnabled: true,
    inputs: [],
    ...AT,
    ...extra,
  });

  it("writes receiving jumps, signals, starts and ends", () => {
    const text = write([
      inbound("i1", {}),
      inbound("i2", {
        name: "Entry",
        isEnabled: false,
        inputs: [
          { name: "a", type: "text", isRequired: false, defaultValue: null },
        ],
      }),
      { id: "sg1", type: "signal", signalName: "s", bindings: {}, ...AT },
      {
        id: "sg2",
        type: "signal",
        name: "Sig",
        signalName: "s",
        payloadType: "wiki",
        bindings: {},
        ...AT,
      },
      { id: "st1", type: "start", ...AT },
      {
        id: "st2",
        type: "start",
        name: "Go",
        callable: true,
        inputs: [],
        ...AT,
      },
      {
        id: "st3",
        type: "start",
        callable: false,
        inputs: [
          { name: "a", type: "text", isRequired: true, defaultValue: null },
        ],
        ...AT,
      },
      { id: "en1", type: "end", bindings: undefined, returns: [], ...AT },
    ]);
    expect(line(text, "i1 ")).toBe("i1 [type=jump, direction=in];");
    expect(line(text, "i2 ")).toContain('name="Entry", isEnabled=false');
    expect(line(text, "sg1 ")).toBe("sg1 [type=signal, signalName=s];");
    expect(line(text, "sg2 ")).toContain("payloadType=wiki");
    expect(line(text, "st1 ")).toBe("st1 [type=start];");
    expect(line(text, "st2 ")).toContain(
      'name="Go", callable=true, inputs="[]"',
    );
    expect(line(text, "st3 ")).toContain('callable=false, inputs="a!"');
    expect(line(text, "en1 ")).toContain('returns="[]"');
  });
});
