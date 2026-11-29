import { describe, expect, it, vi } from "vitest";

import {
  planStackNodeInput,
  planStackScriptInput,
  planStackStepInput,
  planStackTicketId,
} from "./AgentPlanStackInputs";

import type { PlanStackInputContext } from "./AgentPlanStackInputs";
import type { AgentPlan, AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanScriptSnapshot } from "../AgentPlanScriptPreparation";
import type { AgentPlanStepSnapshot } from "../AgentPlanSnapshot";

const ENTRIES = [
  { id: "task", type: "task", taskId: "t1" },
  { id: "known", type: "task", taskId: "t0" },
  {
    id: "text",
    type: "parameter",
    name: "p",
    format: "text",
    value: { type: "text", text: "hello" },
  },
  {
    id: "num",
    type: "parameter",
    name: "p",
    format: "number",
    value: { type: "number", number: 7 },
  },
  { id: "asset", type: "asset", file: { assetId: "as1" } },
];

const PLAN = {
  projectId: "project",
  nodes: [
    { id: "stack", type: "stack", name: "S", x: 0, y: 0, entries: ENTRIES },
    { id: "agent", type: "agent" },
  ],
  edges: [],
} as unknown as AgentPlan;

function runAt(entryId: string | null): Pick<AgentPlanRun, "stacks"> {
  return {
    stacks: [
      {
        id: "stack",
        name: "S",
        total: ENTRIES.length,
        deliveries: entryId ? [{ entryId }] : [],
        emptyTriggers: 0,
        last: entryId ? "entry" : "empty",
      },
    ],
  } as unknown as never;
}

function binding(stackId = "stack"): never {
  return { kind: "stack", stackId, output: "content" } as unknown as never;
}

function context(
  entryId: string | null,
  readTask = vi.fn().mockResolvedValue({ markdown: "body" }),
): PlanStackInputContext {
  return { plan: PLAN, run: runAt(entryId), readTask };
}

function step(
  bindings: Record<string, unknown>,
  parameterType = "text",
): AgentPlanStepSnapshot {
  return {
    step: { bindings },
    template: { parameters: [{ name: "in", type: parameterType }] },
    taskIds: ["t0"],
    prepared: {
      parameters: {
        values: { keep: { type: "text", text: "k" } },
        assetInputs: [{ parameter: "in" }, { parameter: "other" }],
      },
    },
  } as unknown as never;
}

function script(bindings: Record<string, unknown>): AgentPlanScriptSnapshot {
  return {
    step: { bindings },
    inputs: { old: "o" },
    taskIds: ["t0"],
  } as unknown as never;
}

describe("planStackTicketId", () => {
  it("returns the ticket of a task entry", () => {
    expect(planStackTicketId(binding(), context("task"))).toBe("t1");
  });

  it("refuses a non-ticket entry, a missing stack and an unused stack", () => {
    expect(() => planStackTicketId(binding(), context("text"))).toThrow(
      expect.objectContaining({ code: "plan_binding_invalid" }),
    );
    expect(() => planStackTicketId(binding("agent"), context("task"))).toThrow(
      expect.objectContaining({ code: "plan_binding_invalid" }),
    );
    expect(() => planStackTicketId(binding("none"), context("task"))).toThrow(
      expect.objectContaining({ code: "plan_binding_invalid" }),
    );
    expect(() => planStackTicketId(binding(), context(null))).toThrow(
      expect.objectContaining({ code: "plan_stack_content_missing" }),
    );
  });
});

describe("planStackStepInput", () => {
  it("returns the node unchanged without a content stack binding", async () => {
    const plain = step({
      a: { kind: "stack", stackId: "stack", output: "count" },
      b: { kind: "other" },
    });

    await expect(planStackStepInput(plain, context("task"))).resolves.toBe(
      plain,
    );
  });

  it("hands a ticket as text and adds it to the node tickets", async () => {
    const readTask = vi.fn().mockResolvedValue({ markdown: "body" });

    const result = await planStackStepInput(
      step({ in: binding() }),
      context("task", readTask),
    );

    expect(readTask).toHaveBeenCalledWith("t1");
    expect(result.taskIds).toStrictEqual(["t0", "t1"]);
    expect(result.prepared.parameters.values).toStrictEqual({
      keep: { type: "text", text: "k" },
      in: { type: "text", text: "body" },
    });
    expect(result.prepared.parameters.assetInputs).toStrictEqual([
      { parameter: "other" },
    ]);
  });

  it("hands a ticket reference to a ticket input without reading it", async () => {
    const readTask = vi.fn();

    const result = await planStackStepInput(
      step({ in: binding() }, "ticket"),
      context("known", readTask),
    );

    expect(readTask).not.toHaveBeenCalled();
    expect(result.taskIds).toStrictEqual(["t0"]);
    expect(result.prepared.parameters.values.in).toStrictEqual({
      type: "ticket",
      ticketId: "t0",
    });
  });

  it("hands a value entry as is, without asset inputs when none exist", async () => {
    const bare = step({ in: binding() });
    const prepared = bare.prepared as unknown as {
      parameters: { assetInputs?: unknown };
    };
    delete prepared.parameters.assetInputs;

    const result = await planStackStepInput(bare, context("num"));

    expect(result.prepared.parameters.values.in).toStrictEqual({
      type: "number",
      number: 7,
    });
    expect(result.prepared.parameters).not.toHaveProperty("assetInputs");
  });

  it("hands a file to an asset input and refuses it elsewhere", async () => {
    const result = await planStackStepInput(
      step({ in: binding() }, "asset"),
      context("asset"),
    );

    expect(result.prepared.parameters.values.in).toStrictEqual({
      type: "asset",
      assetId: "as1",
    });
    await expect(
      planStackStepInput(step({ in: binding() }), context("asset")),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });

  it("handles an undeclared parameter as text", async () => {
    const undeclared = step({ missing: binding() });

    const result = await planStackStepInput(undeclared, context("task"));

    expect(result.prepared.parameters.values.missing).toStrictEqual({
      type: "text",
      text: "body",
    });
  });
});

describe("planStackScriptInput", () => {
  it("returns the script unchanged without a content stack binding", async () => {
    const plain = script({});

    await expect(planStackScriptInput(plain, context("task"))).resolves.toBe(
      plain,
    );
  });

  it("hands tickets, text and numbers as text inputs", async () => {
    const ticket = await planStackScriptInput(
      script({ a: binding() }),
      context("task"),
    );
    const known = await planStackScriptInput(
      script({ a: binding() }),
      context("known"),
    );
    const text = await planStackScriptInput(
      script({ a: binding() }),
      context("text"),
    );
    const number = await planStackScriptInput(
      script({ a: binding() }),
      context("num"),
    );

    expect(ticket.inputs).toStrictEqual({ old: "o", a: "body" });
    expect(ticket.taskIds).toStrictEqual(["t0", "t1"]);
    expect(known.taskIds).toStrictEqual(["t0"]);
    expect(text.inputs.a).toBe("hello");
    expect(number.inputs.a).toBe("7");
  });

  it("refuses a file entry", async () => {
    await expect(
      planStackScriptInput(script({ a: binding() }), context("asset")),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });

  it("refuses a value that is neither text nor number", async () => {
    const odd = {
      ...PLAN,
      nodes: [
        {
          id: "stack",
          type: "stack",
          entries: [
            {
              id: "odd",
              type: "parameter",
              value: { type: "ticket", ticketId: "x" },
            },
          ],
        },
      ],
    } as unknown as AgentPlan;

    await expect(
      planStackScriptInput(script({ a: binding() }), {
        plan: odd,
        run: runAt("odd"),
        readTask: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });
});

describe("planStackNodeInput", () => {
  const node = (): Parameters<typeof planStackNodeInput>[0] => ({
    run: { ...runAt("task"), userId: "user" } as unknown as AgentPlanRun,
    snapshot: { plan: PLAN },
    step: step({ in: binding() }),
  });

  it("reads tickets with the rights of the run's user", async () => {
    const snapshot = vi.fn().mockResolvedValue({ markdown: "body" });

    const result = await planStackNodeInput(node(), { snapshot });

    expect(snapshot).toHaveBeenCalledWith("user", "project", "t1");
    expect(result.prepared.parameters.values.in).toStrictEqual({
      type: "text",
      text: "body",
    });
  });

  it("fails the start when no ticket read exists", async () => {
    await expect(planStackNodeInput(node(), {})).rejects.toMatchObject({
      code: "plan_binding_invalid",
    });
  });
});
