import { expect, it, vi } from "vitest";

import { registerPicaRepositoryTools } from "./PicaRepositoryTools";

import { RepositoryReadError } from "@/definition/RepositoryRead";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { Mock } from "vitest";

interface RegisteredTool {
  readonly id: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

function setup(isBudgetLeft = true): {
  call: (id: string) => Promise<unknown>;
  run: Mock<() => Promise<object>>;
  tools: Map<string, RegisteredTool>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  const run = vi.fn(async (): Promise<object> => ({ commits: [] }));
  registerPicaRepositoryTools(registry, {
    service: { run },
    spend: () => isBudgetLeft,
  });
  const context = {
    userId: "u1",
    authorize: vi.fn(async () => undefined),
  } as unknown as RuntimeExecutionContext;
  const call = (id: string): Promise<unknown> => {
    const tool = tools.get(id);
    if (!tool) throw new Error(`Missing tool: ${id}`);
    return tool.execute({ a: 1 }, context);
  };
  return { call, run, tools };
}

it("registers the four repository tools", () => {
  expect([...setup().tools.keys()]).toEqual([
    "repository_log",
    "repository_diff",
    "repository_show",
    "repository_file",
  ]);
});

it("returns the serialized result of the service", async () => {
  const { call, run } = setup();

  await expect(call("repository_log")).resolves.toEqual({
    ok: true,
    error: null,
    result: '{"commits":[]}',
  });
  expect(run).toHaveBeenCalledWith("u1", "repository_log", { a: 1 });
});

it("refuses when the budget is spent", async () => {
  await expect(setup(false).call("repository_log")).resolves.toEqual({
    ok: false,
    error: "STEP_LIMIT",
    result: null,
  });
});

it("refuses an oversized result", async () => {
  const { call, run } = setup();
  run.mockResolvedValueOnce({ content: "x".repeat(1_048_577) });

  await expect(call("repository_file")).resolves.toMatchObject({
    error: "TOO_LARGE",
  });
});

it("maps service failures to stable codes", async () => {
  const { call, run } = setup();
  run.mockRejectedValueOnce(new RepositoryReadError("NOT_CONNECTED"));
  run.mockRejectedValueOnce(new Error("network"));

  await expect(call("repository_diff")).resolves.toMatchObject({
    error: "NOT_CONNECTED",
  });
  await expect(call("repository_diff")).resolves.toMatchObject({
    error: "PROVIDER_UNAVAILABLE",
  });
});
