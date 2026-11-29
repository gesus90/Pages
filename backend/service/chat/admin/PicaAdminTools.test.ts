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

function setup(isSpendable: boolean): {
  registered: Registered[];
  run: ReturnType<typeof vi.fn>;
} {
  const registered: Registered[] = [];
  const registry = doubleOf<RuntimeToolRegistry>({
    register: vi.fn((tool: Registered) => registered.push(tool)),
  });
  const run = vi.fn(async () => ({ ok: true, result: "r", error: null }));
  registerPicaAdminTools(
    registry,
    doubleOf<PicaAdminService>({ run }),
    () => isSpendable,
  );
  return { registered, run };
}

it("registers every admin tool for administrators", () => {
  const { registered } = setup(true);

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

it("runs the service while the turn budget lasts", async () => {
  const { registered, run } = setup(true);

  await expect(registered[0].execute({ a: 1 }, context)).resolves.toEqual({
    ok: true,
    result: "r",
    error: null,
  });
  expect(run).toHaveBeenCalledWith("admin_browser_open", { a: 1 }, context);
});

it("refuses with STEP_LIMIT when the budget is spent", async () => {
  const { registered, run } = setup(false);

  await expect(registered[0].execute({}, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  });
  expect(run).not.toHaveBeenCalled();
});
