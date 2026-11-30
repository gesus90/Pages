import { describe, expect, it } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import { planBindings } from "./AgentPlanBindings";

import type {
  AgentParameter,
  AgentParameterType,
} from "@/definition/AgentParameters";
import type {
  AgentPlan,
  AgentPlanBinding,
  AgentPlanNode,
} from "@/definition/AgentPlan";

const POSITION = { x: 0, y: 0 };

function declared(name: string, type: AgentParameterType): AgentParameter {
  return { name, type, description: "", isRequired: false, defaultValue: null };
}

function planWith(
  nodes: readonly AgentPlanNode[],
  globals: Readonly<Record<string, string>> = {},
): AgentPlan {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "owner",
    revision: 1,
    projectId: "project",
    globals,
    nodes,
  };
}

function bind(
  plan: AgentPlan,
  binding: AgentPlanBinding,
  type: AgentParameterType = "text",
  tasks: readonly { id: string; markdown: string; version: string }[] = [],
): unknown {
  return planBindings(plan, { bindings: { value: binding } }, tasks, [
    declared("value", type),
  ]).value;
}

const stack = (
  entries: Extract<AgentPlanNode, { type: "stack" }>["entries"],
): AgentPlanNode => ({
  id: "stack",
  type: "stack",
  name: "s",
  ...POSITION,
  entries,
});

describe("planBindings", () => {
  it("keeps only bindings the agent declares and handles pending kinds", () => {
    const plan = planWith([]);
    const result = planBindings(
      plan,
      {
        bindings: {
          lit: { kind: "literal", value: { type: "text", text: "a" } },
          res: { kind: "result", stepId: "s" },
          prev: { kind: "previous", stepId: "s" },
          prt: { kind: "port", nodeId: "n", port: "p" },
          undeclared: { kind: "literal", value: null },
        },
      },
      [],
      [
        declared("lit", "text"),
        declared("res", "text"),
        declared("prev", "text"),
        declared("prt", "text"),
      ],
    );
    expect(result).toEqual({
      lit: { type: "text", text: "a" },
      res: { type: "text", text: "[pending predecessor result]" },
      prev: { type: "text", text: "[pending predecessor result]" },
      prt: { type: "text", text: "[pending call result]" },
    });
  });
});

describe("planBindings stack outputs", () => {
  const entries: Extract<AgentPlanNode, { type: "stack" }>["entries"] = [
    { id: "1", type: "task", taskId: "ticket" },
    { id: "2", type: "task", taskId: "other" },
  ];
  const count = (type: AgentParameterType): unknown =>
    bind(
      planWith([stack(entries)]),
      { kind: "stack", stackId: "stack", output: "count" },
      type,
    );
  const entry = (
    nodes: readonly AgentPlanNode[],
    type: AgentParameterType,
  ): unknown =>
    bind(
      planWith(nodes),
      { kind: "stack", stackId: "stack", output: "content" },
      type,
    );

  it("counts as a number or as text", () => {
    expect(count("number")).toEqual({ type: "number", number: 2 });
    expect(count("text")).toEqual({ type: "text", text: "2" });
  });

  it("stands in for an entry of a text input", () => {
    expect(entry([stack(entries)], "text")).toEqual({
      type: "text",
      text: "[pending stack entry]",
    });
  });

  it("hands over the first task, parameter or nothing", () => {
    expect(entry([stack(entries)], "ticket")).toEqual({
      type: "ticket",
      ticketId: "ticket",
    });
    expect(
      entry(
        [
          stack([
            {
              id: "p",
              type: "parameter",
              name: "n",
              format: "number",
              value: { type: "number", number: 4 },
            },
          ]),
        ],
        "number",
      ),
    ).toEqual({ type: "number", number: 4 });
    expect(entry([stack([])], "ticket")).toBeNull();
    expect(
      entry(
        [
          stack([
            {
              id: "a",
              type: "asset",
              file: {
                assetId: "asset",
                fileName: "f.png",
                mediaType: "image/png",
                kind: "image",
                size: 1,
                digest: "d",
              },
            },
          ]),
        ],
        "ticket",
      ),
    ).toBeNull();
  });

  it("is null for a missing or foreign stack", () => {
    expect(entry([], "text")).toBeNull();
    expect(
      entry(
        [{ id: "stack", type: "variable", name: "v", ...POSITION }],
        "text",
      ),
    ).toBeNull();
  });
});

describe("planBindings source nodes", () => {
  const source = (nodeId: string): AgentPlanBinding => ({
    kind: "source",
    nodeId,
  });
  const file = {
    assetId: "asset-id",
    fileName: "f.png",
    mediaType: "image/png",
    kind: "image",
    size: 1,
    digest: "d",
  } as const;

  it("reads a valid parameter and refuses an invalid one", () => {
    const parameter = (text: string): AgentPlanNode => ({
      id: "p",
      type: "parameter",
      name: "p",
      format: "number",
      value: { type: "text", text },
      ...POSITION,
    });
    expect(bind(planWith([parameter("3")]), source("p"))).toEqual({
      type: "text",
      text: "3",
    });
    expect(bind(planWith([parameter("x")]), source("p"))).toBeNull();
  });

  it("reads a file of an asset node and refuses an empty one", () => {
    const asset = (fileValue: typeof file | null): AgentPlanNode => ({
      id: "a",
      type: "asset",
      name: "a",
      file: fileValue,
      ...POSITION,
    });
    expect(bind(planWith([asset(file)]), source("a"))).toEqual({
      type: "asset",
      assetId: "asset-id",
    });
    expect(bind(planWith([asset(null)]), source("a"))).toBeNull();
  });

  it("reads a plan variable, empty when its value is missing, and refuses an undeclared one", () => {
    const variable: AgentPlanNode = {
      id: "v",
      type: "variable",
      name: "key",
      ...POSITION,
    };
    expect(bind(planWith([variable], { key: "val" }), source("v"))).toEqual({
      type: "text",
      text: "val",
    });
    expect(bind(planWith([variable], { other: "x" }), source("v"))).toBeNull();
    const hollow: Record<string, string> = {};
    Object.defineProperty(hollow, "key", {
      value: undefined,
      enumerable: true,
    });
    expect(bind(planWith([variable], hollow), source("v"))).toEqual({
      type: "text",
      text: "",
    });
  });

  it("reads a ticket node as ticket or markdown", () => {
    const task: AgentPlanNode = {
      id: "t",
      type: "task",
      taskId: "ticket",
      ...POSITION,
    };
    const tasks = [{ id: "ticket", markdown: "# Body", version: "1" }];
    expect(bind(planWith([task]), source("t"), "ticket")).toEqual({
      type: "ticket",
      ticketId: "ticket",
    });
    expect(bind(planWith([task]), source("t"), "text", tasks)).toEqual({
      type: "text",
      text: "# Body",
    });
    expect(bind(planWith([task]), source("t"), "text")).toBeNull();
  });

  it("is null for a missing node or one without a value", () => {
    expect(bind(planWith([]), source("missing"))).toBeNull();
    expect(bind(planWith([stack([])]), source("stack"), "text")).toBeNull();
  });
});
