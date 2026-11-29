import { expect, it, vi } from "vitest";
import { z } from "zod";

import { defineToolkitTool } from "./AgentToolkitContracts";

import type {
  AgentToolkitJob,
  AgentToolkitParameters,
} from "./AgentToolkitContracts";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const schema = z.object({ count: z.coerce.number() }).strict();
const job = doubleOf<AgentToolkitJob>({ agentId: "a1" });
const context = doubleOf<RuntimeExecutionContext>({ runId: "r1" });
const outcome = { ok: true, result: "done", error: null };

it("parses the input again before the handler runs", async () => {
  const execute = vi.fn(async () => outcome);
  const tool = defineToolkitTool({
    id: "demo",
    group: "web",
    isWrite: false,
    description: "Demo",
    inputSchema: schema,
    execute,
  });

  const input: AgentToolkitParameters = { count: "3" };
  await expect(tool.execute(input, job, context)).resolves.toBe(outcome);

  expect(execute).toHaveBeenCalledWith({ count: 3 }, job, context);
  expect(tool).toMatchObject({ id: "demo", group: "web", isWrite: false });
  expect(tool.isConsequential).toBeUndefined();
});

it("passes the typed input to the consequence check", () => {
  const isConsequential = vi.fn((parameters: { count: number }) => {
    return parameters.count > 1;
  });
  const tool = defineToolkitTool({
    id: "demo",
    group: "files",
    isWrite: true,
    description: "Demo",
    inputSchema: schema,
    isConsequential,
    execute: async () => outcome,
  });

  expect(tool.isConsequential?.({ count: "2" })).toBe(true);
  expect(isConsequential).toHaveBeenCalledWith({ count: 2 });
});
