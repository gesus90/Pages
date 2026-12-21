import { expect, it, vi } from "vitest";

import { registerPicaAdminTools } from "./PicaAdminTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaAdminService } from "./PicaAdminService";

interface Registered {
  readonly id: string;
  readonly access: string;
  readonly execute: (
    parameters: Readonly<Record<string, unknown>>,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({ userId: "u1" });

function setup(): {
  registered: Registered[];
  run: ReturnType<typeof vi.fn>;
} {
  const registered: Registered[] = [];
  const registry = doubleOf<RuntimeToolRegistry>({
    register: vi.fn((tool: Registered) => registered.push(tool)),
  });
  const run = vi.fn(async () => ({ ok: true, result: "r", error: null }));
  registerPicaAdminTools(registry, doubleOf<PicaAdminService>({ run }));
  return { registered, run };
}

it("registers every admin tool for administrators", () => {
  const { registered } = setup();

  expect(registered.map((tool) => tool.id)).toEqual([
    "admin_browser_open",
    "admin_browser_action",
    "admin_files_find",
    "admin_files_read",
    "admin_files_edit",
  ]);
  expect(registered.every((tool) => tool.access === "administrator")).toBe(
    true,
  );
});

it("runs the service with the caller context", async () => {
  const { registered, run } = setup();

  await expect(registered[0].execute({ a: 1 }, context)).resolves.toEqual({
    ok: true,
    result: "r",
    error: null,
  });
  expect(run).toHaveBeenCalledWith("admin_browser_open", { a: 1 }, context);
});

it("passes repeated calls to the service", async () => {
  const { registered, run } = setup();
  await registered[0].execute({}, context);
  await registered[0].execute({}, context);
  expect(run).toHaveBeenCalledTimes(2);
});
