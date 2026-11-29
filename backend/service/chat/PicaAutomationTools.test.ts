import { expect, it, vi } from "vitest";

import { registerPicaAutomationTools } from "./PicaAutomationTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";

vi.mock("@/definition/AgentTools/Automations", () => ({
  AUTOMATION_READ_TOOLS: [
    {
      operation: "automation.list",
      tool: { name: "automations_list", inputSchema: { type: "object" } },
    },
  ],
  AUTOMATION_WRITE_TOOLS: [
    {
      operation: "automation.delete",
      tool: {
        name: "automations_delete",
        description: "Delete one.",
        inputSchema: { type: "object" },
      },
    },
  ],
}));

interface RegisteredTool {
  readonly id: string;
  readonly description: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

it("registers the automation tools and dispatches their operations", async () => {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  const outcome = { ok: true, result: null, error: null };
  const execute = vi.fn(async () => outcome);
  const context: RuntimeExecutionContext = {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize: async () => undefined,
  };

  registerPicaAutomationTools(registry, { execute });

  expect([...tools.keys()]).toEqual(["automations_list", "automations_delete"]);
  expect(tools.get("automations_list")?.description).toMatch(
    /^automations_list Pages runs/u,
  );
  expect(tools.get("automations_delete")?.description).toMatch(
    /^Delete one\. Pages runs/u,
  );
  await expect(
    tools.get("automations_list")?.execute({ a: 1 }, context),
  ).resolves.toBe(outcome);
  expect(execute).toHaveBeenCalledWith("automation.list", { a: 1 }, context);
  await expect(
    tools.get("automations_list")?.execute([], context),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});
