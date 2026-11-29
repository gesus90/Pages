import { expect, it, vi } from "vitest";

import { registerPicaPlanTools } from "./PicaPlanTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaToolOutcome } from "./PicaToolSchemas";

function toolOf(
  name: string,
  description?: string,
): {
  operation: string;
  tool: { name: string; inputSchema: { type: string }; description?: string };
} {
  return {
    operation: `plan.${name}`,
    tool: {
      name,
      inputSchema: { type: "object" },
      ...(description === undefined ? {} : { description }),
    },
  };
}

vi.mock("@/definition/AgentTools/Plans", () => ({
  PLAN_READ_TOOLS: [toolOf("plans_list")],
  PLAN_WRITE_TOOLS: [toolOf("plans_create", "Create.")],
}));
vi.mock("@/definition/AgentTools/PlanResources", () => ({
  PLAN_RESOURCE_READ_TOOLS: [],
  PLAN_DIAGNOSIS_READ_TOOLS: [],
  PLAN_RESOURCE_WRITE_TOOLS: [],
}));

interface RegisteredTool {
  readonly id: string;
  readonly description: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<PicaToolOutcome>;
}

function setup(outcome: PicaToolOutcome): {
  run: (name: string, input: unknown) => Promise<PicaToolOutcome>;
  execute: ReturnType<typeof vi.fn>;
  tools: Map<string, RegisteredTool>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  const execute = vi.fn(async () => outcome);
  registerPicaPlanTools(registry, { execute });
  const context: RuntimeExecutionContext = {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize: async () => undefined,
  };
  const run = (name: string, input: unknown): Promise<PicaToolOutcome> => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`Missing tool: ${name}`);
    return tool.execute(input, context);
  };
  return { run, execute, tools };
}

const readName = "plans_list";
const writeName = "plans_create";

it("registers every plan tool and always dispatches reads", async () => {
  const failure = { ok: false, result: null, error: "BAD" };
  const { run, execute, tools } = setup(failure);

  expect(tools.get(readName)?.description).toMatch(/^plans_list Pages/u);
  expect(tools.get(writeName)?.description).toMatch(/^Create\. Pages/u);
  await run(readName, {});
  await run(readName, {});

  expect(execute).toHaveBeenCalledTimes(2);
});

it("refuses to repeat a failed write", async () => {
  const failure = { ok: false, result: null, error: "BAD" };
  const { run, execute } = setup(failure);

  await expect(run(writeName, {})).resolves.toBe(failure);
  await expect(run(writeName, {})).resolves.toEqual({
    ok: false,
    result: null,
    error: "RETRY_REFUSED",
  });
  expect(execute).toHaveBeenCalledTimes(1);
});

it("lets a write fail for the step limit and repeat", async () => {
  const limit = { ok: false, result: null, error: "STEP_LIMIT" };
  const { run, execute } = setup(limit);

  await run(writeName, {});
  await run(writeName, {});

  expect(execute).toHaveBeenCalledTimes(2);
});

it("does not hold a successful write against a repeat", async () => {
  const success = { ok: true, result: null, error: null };
  const { run, execute } = setup(success);

  await run(writeName, {});
  await run(writeName, {});

  expect(execute).toHaveBeenCalledTimes(2);
});
