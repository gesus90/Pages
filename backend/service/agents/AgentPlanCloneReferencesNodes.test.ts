import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { AgentPlanCloneReferences } from "./AgentPlanCloneReferences";

import type { AgentParameterValue } from "@/definition/AgentParameters";
import type { AgentPlanCloneAdjustment } from "@/definition/AgentPlanClone";
import type {
  AgentPlanBinding,
  AgentPlanDecision,
  AgentPlanNode,
  AgentPlanStep,
} from "@/definition/AgentPlan";
import type { AgentPlanEntryInput } from "@/definition/AgentPlanJump";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { AgentPlanScript } from "@/definition/AgentPlanScript";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { CloneReferenceDependencies } from "./AgentPlanCloneReferences";

/** The reference repair reads a few methods of each collaborator; a fake provides those. */
function fake<T>(parts: object): T {
  return parts as T;
}

const POSITION = { x: 0, y: 0 };
const TICKET: AgentParameterValue = { type: "ticket", ticketId: "t" };
const TEXT: AgentParameterValue = { type: "text", text: "kept" };
const EMPTY_TEXT: AgentParameterValue = { type: "text", text: "" };
const NUMBER: AgentParameterValue = { type: "number", number: 1 };
const CLEARED_TICKET: AgentPlanBinding = { kind: "literal", value: TICKET };

const DECISION_MODEL: PageAgentModel = {
  id: "decision-model",
  connectionId: "c1",
  name: "d",
  model: "m1",
  reasoning: "none",
  reasoningEfforts: [],
  catalogDefaultReasoningEffort: null,
  reasoningEffort: null,
  provider: "openrouter",
};

interface Setup {
  readonly references: AgentPlanCloneReferences;
  readonly adjustments: AgentPlanCloneAdjustment[];
  readonly requireTicket: Mock<
    (user: string, ticket: string) => Promise<object>
  >;
  readonly snapshot: Mock<
    (user: string, project: string, ticket: string) => Promise<object>
  >;
}

function setup(hasDecisionModels = true): Setup {
  const requireTicket = vi.fn<
    (user: string, ticket: string) => Promise<object>
  >(async () => ({}));
  const snapshot = vi.fn<
    (user: string, project: string, ticket: string) => Promise<object>
  >(async () => ({}));
  const adjustments: AgentPlanCloneAdjustment[] = [];
  const dependencies = fake<CloneReferenceDependencies>({
    profiles: {
      catalog: async () => [],
      planModels: async () => [],
      isVisible: async () => true,
      resolveDefinition: async () => ({}),
    },
    parameters: { requireTicket, requireWiki: async () => ({}) },
    workspaces: { choices: async () => [] },
    tasks: { snapshot },
    ...(hasDecisionModels
      ? { decisionModels: { list: async () => [DECISION_MODEL] } }
      : {}),
  });
  return {
    references: new AgentPlanCloneReferences(dependencies, "user", adjustments),
    adjustments,
    requireTicket,
    snapshot,
  };
}

async function prepare(
  subject: Setup,
  nodes: readonly AgentPlanNode[],
): Promise<readonly AgentPlanNode[]> {
  const plan = { ...emptyAgentPlan(), projectId: "project", nodes };
  return (await subject.references.prepare(plan)).nodes;
}

async function only(
  subject: Setup,
  node: AgentPlanNode,
): Promise<AgentPlanNode> {
  const [result] = await prepare(subject, [node]);
  if (!result) throw new Error("Expected a node");
  return result;
}

function denyTickets(subject: Setup): void {
  subject.requireTicket.mockRejectedValue(
    new AgentError("parameter_ticket_unavailable"),
  );
}

function script(overrides: Partial<AgentPlanScript> = {}): AgentPlanScript {
  return {
    id: "script",
    type: "script",
    name: "s",
    ...POSITION,
    interpreterProfileId: "bash",
    content: "echo",
    inputs: [],
    outputs: [],
    timeoutSeconds: 60,
    bindings: {},
    ...overrides,
  };
}

function entryInput(
  defaultValue: AgentParameterValue | null,
): AgentPlanEntryInput {
  return { name: "in", type: "text", isRequired: false, defaultValue };
}

function decision(
  overrides: Partial<AgentPlanDecision> = {},
): AgentPlanDecision {
  return { id: "decision", type: "decision", ...POSITION, ...overrides };
}

function agent(id: string): AgentPlanStep {
  return {
    id,
    type: "agent",
    ...POSITION,
    agentId: "",
    personalAgentId: null,
    instruction: "",
    bindings: {},
  };
}

describe("call nodes", () => {
  it("repairs the defaults of a start with inputs and leaves other starts", async () => {
    const subject = setup();
    denyTickets(subject);
    expect(
      await only(subject, {
        id: "start",
        type: "start",
        ...POSITION,
        inputs: [entryInput(TICKET), entryInput(null), entryInput(TEXT)],
      }),
    ).toMatchObject({
      inputs: [
        { defaultValue: null },
        { defaultValue: null },
        { defaultValue: TEXT },
      ],
    });
    const bare = { id: "start", type: "start" as const, ...POSITION };
    expect(await only(subject, bare)).toEqual(bare);
  });

  it("repairs jump entries and exits", async () => {
    const subject = setup();
    denyTickets(subject);
    expect(
      await only(subject, {
        id: "in",
        type: "jump",
        direction: "in",
        name: "n",
        isEnabled: true,
        ...POSITION,
        inputs: [entryInput(TICKET)],
      }),
    ).toMatchObject({ inputs: [{ defaultValue: null }] });
    expect(
      await only(subject, {
        id: "out",
        type: "jump",
        direction: "out",
        target: null,
        wait: "continue",
        timeout: { kind: "unlimited" },
        workspace: "own",
        ...POSITION,
        inputs: [entryInput(TICKET)],
        returns: [],
        bindings: { fixed: CLEARED_TICKET },
      }),
    ).toMatchObject({
      inputs: [{ defaultValue: null }],
      bindings: { fixed: { kind: "literal", value: null } },
    });
  });

  it("repairs the bindings of signals and ends", async () => {
    const subject = setup();
    denyTickets(subject);
    expect(
      await only(subject, {
        id: "signal",
        type: "signal",
        signalName: "go",
        ...POSITION,
        bindings: { fixed: CLEARED_TICKET },
      }),
    ).toMatchObject({ bindings: { fixed: { value: null } } });
    expect(
      await only(subject, {
        id: "end",
        type: "end",
        ...POSITION,
        bindings: { fixed: CLEARED_TICKET },
      }),
    ).toMatchObject({ bindings: { fixed: { value: null } } });
    const bare = { id: "end", type: "end" as const, ...POSITION };
    expect(await only(subject, bare)).toEqual(bare);
  });
});

describe("decisions", () => {
  it("keeps an offered model and repairs the input", async () => {
    const subject = setup();
    denyTickets(subject);
    expect(
      await only(
        subject,
        decision({
          model: { connectionId: "c1", model: "m1" },
          input: CLEARED_TICKET,
        }),
      ),
    ).toMatchObject({
      model: { connectionId: "c1", model: "m1" },
      input: { kind: "literal", value: null },
    });
    expect(subject.adjustments).toHaveLength(1);
  });

  it.each([
    ["another model", { connectionId: "c1", model: "other" }],
    ["another connection", { connectionId: "c2", model: "m1" }],
  ])("clears %s", async (name, model) => {
    const subject = setup();
    const result = await only(subject, decision({ model }));
    expect(result).toMatchObject({ model: undefined });
    expect(subject.adjustments).toEqual([
      { code: "reference_cleared", nodeId: "decision" },
    ]);
  });

  it("clears every model when the person may use none", async () => {
    const subject = setup(false);
    const result = await only(
      subject,
      decision({ model: { connectionId: "c1", model: "m1" } }),
    );
    expect(result).toMatchObject({ model: undefined });
  });

  it("keeps a decision without a model or input", async () => {
    expect(await only(setup(), decision())).toEqual({
      ...decision(),
      model: undefined,
    });
  });
});

describe("leaf nodes", () => {
  it("keeps a usable parameter and resets an unusable one to empty text", async () => {
    const subject = setup();
    const parameter = {
      id: "p",
      type: "parameter" as const,
      name: "p",
      format: "number" as const,
      ...POSITION,
      value: NUMBER,
    };
    expect(await only(subject, parameter)).toEqual(parameter);
    denyTickets(subject);
    expect(await only(subject, { ...parameter, value: TICKET })).toMatchObject({
      format: "string",
      value: EMPTY_TEXT,
    });
  });

  it("clears a ticket node the person cannot read", async () => {
    const subject = setup();
    const task = {
      id: "task",
      type: "task" as const,
      ...POSITION,
      taskId: "t",
    };
    expect(await only(subject, task)).toEqual(task);
    subject.snapshot.mockRejectedValue(
      new AgentError("parameter_ticket_unavailable"),
    );
    expect(await only(subject, task)).toEqual({ ...task, taskId: "" });
    expect(await only(subject, { ...task, taskId: "" })).toEqual({
      ...task,
      taskId: "",
    });
    expect(subject.adjustments).toEqual([
      { code: "reference_cleared", nodeId: "task" },
    ]);
  });
});

describe("stack and script nodes", () => {
  it("repairs the entries of a stack", async () => {
    const subject = setup();
    subject.snapshot.mockImplementation(async (user, project, id) => {
      if (id === "denied") throw new AgentError("parameter_ticket_unavailable");
      return {};
    });
    denyTickets(subject);
    const file = {
      assetId: "a",
      fileName: "f.png",
      mediaType: "image/png",
      kind: "image" as const,
      size: 1,
      digest: "d",
    };
    const result = await only(subject, {
      id: "stack",
      type: "stack",
      name: "s",
      ...POSITION,
      entries: [
        { id: "1", type: "task", taskId: "denied" },
        { id: "2", type: "task", taskId: "allowed" },
        { id: "3", type: "asset", file },
        {
          id: "4",
          type: "parameter",
          name: "p",
          format: "string",
          value: TEXT,
        },
        {
          id: "5",
          type: "parameter",
          name: "q",
          format: "number",
          value: TICKET,
        },
      ],
    });
    expect(result).toMatchObject({
      entries: [
        { id: "2" },
        { id: "3" },
        { id: "4", value: TEXT },
        { id: "5", format: "string", value: EMPTY_TEXT },
      ],
    });
    if (result.type !== "stack") throw new Error("Expected a stack");
    expect(result.entries).toHaveLength(4);
  });

  it("repairs a script and leaves other nodes untouched", async () => {
    const subject = setup();
    denyTickets(subject);
    expect(
      await only(subject, script({ bindings: { fixed: CLEARED_TICKET } })),
    ).toMatchObject({ bindings: { fixed: { value: null } } });
    const variable = {
      id: "v",
      type: "variable" as const,
      ...POSITION,
      name: "n",
    };
    expect(await only(subject, variable)).toBe(variable);
  });
});

describe("containers", () => {
  const loop = (
    steps: AgentPlanLoop["steps"],
    overrides: Partial<AgentPlanLoop> = {},
  ): AgentPlanLoop => ({
    id: "loop",
    type: "loop",
    name: "l",
    ...POSITION,
    steps,
    edges: [],
    runs: 1,
    runsSource: "value",
    bindings: { fixed: CLEARED_TICKET },
    countMode: "max",
    sessionPolicy: "reuse",
    condition: null,
    ...overrides,
  });

  const group = (overrides: Partial<AgentPlanGroup> = {}): AgentPlanGroup => ({
    id: "group",
    type: "group",
    name: "g",
    ...POSITION,
    steps: [agent("g-step")],
    parameters: [
      {
        id: "gp",
        name: "p",
        type: "text",
        description: "",
        isRequired: false,
        defaultValue: TICKET,
      },
      {
        id: "gq",
        name: "q",
        type: "text",
        description: "",
        isRequired: false,
        defaultValue: null,
      },
    ],
    bindings: { fixed: CLEARED_TICKET },
    ...overrides,
  });

  it("repairs the members of a loop of every kind", async () => {
    const subject = setup();
    denyTickets(subject);
    const result = await only(
      subject,
      loop([agent("a"), group(), script({ bindings: { s: CLEARED_TICKET } })], {
        decisions: [decision({ model: { connectionId: "x", model: "y" } })],
      }),
    );
    if (result.type !== "loop") throw new Error("Expected a loop");
    expect(result.bindings.fixed).toEqual({ kind: "literal", value: null });
    expect(result.steps.map((member) => member.type)).toEqual([
      "agent",
      "group",
      "script",
    ]);
    expect(result.decisions?.[0]?.model).toBeUndefined();
  });

  it("keeps a loop without decisions", async () => {
    const result = await only(setup(), loop([agent("a")], { bindings: {} }));
    expect(result).toMatchObject({ decisions: undefined });
  });

  it("repairs the members, loops, parameters and decisions of a group", async () => {
    const subject = setup();
    denyTickets(subject);
    const result = await only(
      subject,
      group({
        loops: [loop([agent("inner")])],
        decisions: [decision()],
      }),
    );
    if (result.type !== "group") throw new Error("Expected a group");
    expect(result.parameters.map((entry) => entry.defaultValue)).toEqual([
      null,
      null,
    ]);
    expect(result.bindings.fixed).toEqual({ kind: "literal", value: null });
    expect(result.loops).toHaveLength(1);
    expect(result.decisions).toHaveLength(1);
  });

  it("keeps a group without loops and without decisions", async () => {
    const result = await only(setup(), group());
    expect(result).not.toHaveProperty("loops");
    expect(result).toMatchObject({ decisions: undefined });
  });
});
