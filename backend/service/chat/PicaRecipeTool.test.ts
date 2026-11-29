import { expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { observePicaToolUse, registerPicaRecipeTool } from "./PicaRecipeTool";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type {
  RuntimeToolCall,
  RuntimeToolRegistry,
} from "@/backend/agents/runtime/RuntimeToolRegistry";
import type {
  AgentRecipeStepRunner,
  AgentRecipeTools,
} from "@/definition/AgentDreaming";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

interface RegisteredTool {
  readonly id: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<{ ok: boolean; result: string; error: string | null }>;
}

function callOf(overrides: Partial<RuntimeToolCall>): RuntimeToolCall {
  return {
    id: "tool",
    input: { a: 1 },
    invocation: { isValid: false, output: null },
    ...overrides,
  };
}

function observed(): {
  notify: (call: RuntimeToolCall) => void;
  note: ReturnType<typeof vi.fn>;
} {
  let observer: (call: RuntimeToolCall) => void = () => undefined;
  const registry = {
    observe: (listener: typeof observer) => {
      observer = listener;
    },
  } as unknown as RuntimeToolRegistry;
  const note = vi.fn();
  observePicaToolUse(registry, { note });
  return { notify: (call: RuntimeToolCall) => observer(call), note };
}

it("notes a successful call", () => {
  const { notify, note } = observed();

  notify(
    callOf({
      invocation: {
        isValid: true,
        output: { ok: true, result: "done", error: null },
      },
    }),
  );

  expect(note).toHaveBeenCalledWith({
    tool: "tool",
    input: '{"a":1}',
    output: "done",
    isOk: true,
    error: null,
  });
});

it("notes invalid input, a failed call and an unreadable output", () => {
  const { notify, note } = observed();

  notify(callOf({ input: undefined }));
  notify(
    callOf({
      invocation: {
        isValid: true,
        output: { ok: false, result: null, error: "NOPE" },
      },
    }),
  );
  notify(callOf({ invocation: { isValid: true, output: "garbage" } }));

  expect(note).toHaveBeenNthCalledWith(1, {
    tool: "tool",
    input: "",
    output: "",
    isOk: false,
    error: "INVALID_INPUT",
  });
  expect(note).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ isOk: false, error: "NOPE" }),
  );
  expect(note).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ isOk: false, error: null }),
  );
});

it("shortens long text and survives a failing record", () => {
  const { notify, note } = observed();
  notify(
    callOf({
      input: "x".repeat(400),
      invocation: {
        isValid: true,
        output: { ok: true, result: "y".repeat(300), error: null },
      },
    }),
  );
  const noted = note.mock.calls[0]?.[0] as { input: string; output: string };
  expect(Array.from(noted.input)).toHaveLength(301);
  expect(noted.output.endsWith("…")).toBe(true);

  note.mockImplementationOnce(() => {
    throw new Error("record");
  });
  notify(callOf({}));
  expect(logCaughtError).toHaveBeenCalledWith(
    "PicaRecipeTool",
    expect.any(Error),
  );
});

function setup(options: { isBudgetLeft?: boolean } = {}): {
  execute: () => ReturnType<RegisteredTool["execute"]>;
  registry: {
    register: ReturnType<typeof vi.fn>;
    invoke: ReturnType<typeof vi.fn>;
    accessOf: ReturnType<typeof vi.fn>;
  };
  run: ReturnType<typeof vi.fn>;
  controller: AbortController;
  stepRunner: () => Promise<AgentRecipeStepRunner>;
  authorize: ReturnType<typeof vi.fn>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
    invoke: vi.fn(),
    accessOf: vi.fn(),
  };
  let runner: AgentRecipeStepRunner | null = null;
  const run = vi.fn(async (input: unknown, steps: AgentRecipeStepRunner) => {
    void input;
    runner = steps;
    return { isOk: true, result: { done: true }, error: null };
  });
  const authorize = vi.fn(async () => undefined);
  registerPicaRecipeTool(
    registry as unknown as RuntimeToolRegistry,
    { authorize, recipes: { run } as unknown as AgentRecipeTools },
    () => options.isBudgetLeft ?? true,
  );
  const controller = new AbortController();
  const context: RuntimeExecutionContext = {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: controller.signal,
    authorize: async () => undefined,
  };
  const execute = (): ReturnType<RegisteredTool["execute"]> => {
    const tool = tools.get("rezept");
    if (!tool) throw new Error("Missing recipe tool");
    return tool.execute({ name: "r" }, context);
  };
  const stepRunner = async (): Promise<AgentRecipeStepRunner> => {
    await execute();
    if (!runner) throw new Error("Recipe step runner was not created");
    return runner;
  };
  return { execute, registry, run, controller, stepRunner, authorize };
}

it("runs a recipe and reports its answer", async () => {
  const { execute, authorize } = setup();

  await expect(execute()).resolves.toEqual({
    ok: true,
    result: '{"done":true}',
    error: null,
  });
  expect(authorize).toHaveBeenCalled();
});

it("stops at the step limit and for an aborted job", async () => {
  await expect(setup({ isBudgetLeft: false }).execute()).resolves.toEqual({
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  });

  const aborted = setup();
  aborted.controller.abort();
  await expect(aborted.execute()).rejects.toBeDefined();
});

it("offers tools by access and kind", async () => {
  const { registry, stepRunner } = setup();
  const runner = await stepRunner();

  registry.accessOf.mockReturnValueOnce(null);
  expect(runner.offers("missing")).toBe("unknown");
  registry.accessOf.mockReturnValueOnce("user");
  expect(runner.offers("rezept")).toBe("unknown");
  registry.accessOf.mockReturnValueOnce("administrator");
  expect(runner.offers("admin_tool")).toBe("confirmation");
  registry.accessOf.mockReturnValueOnce("user");
  expect(runner.offers("tickets_delete")).toBe("confirmation");
  registry.accessOf.mockReturnValueOnce("user");
  expect(runner.offers("tickets_read")).toBe("ok");
});

it("maps the invocation of a step", async () => {
  const { registry, stepRunner } = setup();
  const runner = await stepRunner();
  const input = {};
  const answer = (output: unknown): void => {
    registry.invoke.mockResolvedValueOnce({ isValid: true, output });
  };

  registry.invoke.mockResolvedValueOnce(null);
  await expect(runner.call("t", input)).resolves.toEqual({
    isOk: false,
    error: "TOOL_UNAVAILABLE",
    result: null,
  });
  registry.invoke.mockResolvedValueOnce({ isValid: false, output: null });
  await expect(runner.call("t", input)).resolves.toMatchObject({
    error: "INVALID_INPUT",
  });
  answer("garbage");
  await expect(runner.call("t", input)).resolves.toMatchObject({
    error: "FAILED",
  });
  answer({ ok: true, result: null, error: null });
  await expect(runner.call("t", input)).resolves.toEqual({
    isOk: true,
    result: "",
  });
  answer({ ok: true, result: "r", error: null });
  await expect(runner.call("t", input)).resolves.toEqual({
    isOk: true,
    result: "r",
  });
  answer({ ok: false, result: "r", error: "E" });
  await expect(runner.call("t", input)).resolves.toEqual({
    isOk: false,
    error: "E",
    result: "r",
  });
  answer({ ok: false, result: null, error: null });
  await expect(runner.call("t", input)).resolves.toMatchObject({
    error: "FAILED",
  });
});

it("turns a failing step into a failed answer unless the job stopped", async () => {
  const { registry, stepRunner, controller } = setup();
  const runner = await stepRunner();

  registry.invoke.mockRejectedValueOnce(new Error("step"));
  await expect(runner.call("t", {})).resolves.toEqual({
    isOk: false,
    error: "FAILED",
    result: null,
  });

  controller.abort();
  registry.invoke.mockRejectedValueOnce(new Error("stopped"));
  await expect(runner.call("t", {})).rejects.toThrow("stopped");
});
