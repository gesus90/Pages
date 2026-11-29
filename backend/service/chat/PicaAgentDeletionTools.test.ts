import { expect, it, vi } from "vitest";

import { registerPicaAgentDeletionTools } from "./PicaAgentDeletionTools";

import { AgentDeletionError } from "@/backend/service/employee/AgentDeletionService";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { AgentDeletionService } from "@/backend/service/employee/AgentDeletionService";

interface RegisteredTool {
  readonly id: string;
  readonly inputSchema: { parse: (input: unknown) => unknown };
  readonly execute: (
    input: never,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

const ID = "11111111-1111-4111-8111-111111111111";

function setup(isBudgetLeft = true): {
  run: (id: string, input: unknown) => Promise<unknown>;
  service: {
    preview: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    deleted: ReturnType<typeof vi.fn>;
  };
  authorize: ReturnType<typeof vi.fn>;
  tools: Map<string, RegisteredTool>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  const service = {
    preview: vi.fn(async () => ({ preview: true })),
    delete: vi.fn(async () => ({ deleted: true })),
    restore: vi.fn(async () => ({ restored: true })),
    deleted: vi.fn(async () => ({ list: true })),
  };
  const authorize = vi.fn(async () => undefined);
  const context = {
    userId: "u1",
    authorize,
  } as unknown as RuntimeExecutionContext;
  registerPicaAgentDeletionTools(
    registry,
    service as unknown as AgentDeletionService,
    () => isBudgetLeft,
  );
  const run = (id: string, input: unknown): Promise<unknown> => {
    const tool = tools.get(id);
    if (!tool) throw new Error(`Missing tool: ${id}`);
    return tool.execute(input as never, context);
  };
  return { run, service, authorize, tools };
}

it("registers the four operations", () => {
  const { tools } = setup();

  expect([...tools.keys()]).toEqual([
    "agents_delete_preview",
    "agents_delete",
    "agents_restore",
    "agents_deleted_list",
  ]);
  expect(() =>
    tools.get("agents_delete")?.inputSchema.parse({ agentId: ID }),
  ).toThrow();
});

it("runs every operation through the service", async () => {
  const { run, service, authorize } = setup();

  await expect(run("agents_delete_preview", { agentId: ID })).resolves.toEqual({
    ok: true,
    result: '{"preview":true}',
    error: null,
  });
  await run("agents_delete", { agentId: ID, previewId: "p", operationId: "o" });
  await run("agents_restore", { agentId: ID, operationId: "o" });
  await run("agents_deleted_list", { cursor: "c", limit: 5 });
  await run("agents_deleted_list", {});

  expect(service.preview).toHaveBeenCalledWith("u1", ID);
  expect(service.delete).toHaveBeenCalledWith("u1", ID, "p", "o");
  expect(service.restore).toHaveBeenCalledWith("u1", ID, "o");
  expect(service.deleted).toHaveBeenNthCalledWith(1, "u1", "c", 5);
  expect(service.deleted).toHaveBeenNthCalledWith(2, "u1", null, 50);
  expect(authorize).toHaveBeenCalledTimes(5);
});

it("refuses every operation when the step budget is spent", async () => {
  const { run, service } = setup(false);
  const refusal = { ok: false, result: null, error: "STEP_LIMIT" };

  await expect(run("agents_delete_preview", {})).resolves.toEqual(refusal);
  await expect(run("agents_delete", {})).resolves.toEqual(refusal);
  await expect(run("agents_restore", {})).resolves.toEqual(refusal);
  await expect(run("agents_deleted_list", {})).resolves.toEqual(refusal);
  expect(service.preview).not.toHaveBeenCalled();
});

it("reports a deletion error and rethrows any other", async () => {
  const { run, service } = setup();
  service.preview.mockRejectedValueOnce(
    new AgentDeletionError("forbidden" as never, "reason"),
  );
  service.preview.mockRejectedValueOnce(new Error("boom"));

  await expect(run("agents_delete_preview", {})).resolves.toEqual({
    ok: false,
    result: null,
    error: "forbidden:reason",
  });
  await expect(run("agents_delete_preview", {})).rejects.toThrow("boom");
});
