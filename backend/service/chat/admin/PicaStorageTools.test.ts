import { expect, it, vi } from "vitest";

import { registerPicaStorageTools } from "./PicaStorageTools";

import type { PicaStorageToolParts } from "./PicaStorageTools";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaToolOutcome } from "../PicaToolSchemas";

type Execute = (
  input: unknown,
  context: RuntimeExecutionContext,
) => Promise<PicaToolOutcome>;

interface Registration {
  readonly id: string;
  readonly access: string;
  readonly description: string;
  readonly execute: Execute;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({ userId: "u1" });
const turn = { message: "hi", confirmation: null };

function setup(
  runStorage: (call: unknown) => Promise<PicaToolOutcome>,
  spend: () => boolean = () => true,
): Map<string, Registration> {
  const registrations = new Map<string, Registration>();
  const registry = doubleOf<RuntimeToolRegistry>({
    register: (registration: Registration) => {
      registrations.set(registration.id, registration);
    },
  });
  const parts: PicaStorageToolParts = {
    service: doubleOf<PicaStorageToolParts["service"]>({ runStorage }),
    turn: async () => turn,
    spend,
  };
  registerPicaStorageTools(registry, parts);
  return registrations;
}

function toolOf(
  registrations: Map<string, Registration>,
  id: string,
): Registration {
  const tool = registrations.get(id);
  if (!tool) throw new Error(`missing ${id}`);
  return tool;
}

it("registers every tool for every person with the storage note", () => {
  const registrations = setup(vi.fn());

  expect(registrations.size).toBe(17);
  expect(toolOf(registrations, "storage_list").access).toBe("user");
  expect(toolOf(registrations, "storage_list").description).toContain(
    "No tokens or secret links",
  );
});

it("runs a tool with parsed parameters and the human turn", async () => {
  const runStorage = vi.fn(async () => ({
    ok: true,
    result: "{}",
    error: null,
  }));
  const tool = toolOf(setup(runStorage), "storage_list");

  await expect(tool.execute({ ref: "root" }, context)).resolves.toEqual({
    ok: true,
    result: "{}",
    error: null,
  });
  expect(runStorage).toHaveBeenCalledWith({
    tool: "storage_list",
    parameters: { ref: "root" },
    context,
    turn,
  });
});

it("stops when the turn budget is used up", async () => {
  const runStorage = vi.fn();
  const tool = toolOf(
    setup(runStorage, () => false),
    "storage_list",
  );

  await expect(tool.execute({}, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  });
  expect(runStorage).not.toHaveBeenCalled();
});

it("explains a refused administrator right", async () => {
  const runStorage = vi.fn(async () => ({
    ok: false,
    result: null,
    error: "ADMIN_REQUIRED",
  }));
  const tool = toolOf(setup(runStorage), "storage_list");

  const outcome = await tool.execute({}, context);

  expect(outcome.error).toBe("ADMIN_REQUIRED");
  expect(outcome.result).toContain("hint");
});

it("refuses an unchanged retry of a failed write only", async () => {
  const runStorage = vi.fn(async () => ({
    ok: false,
    result: null,
    error: "FAILED",
  }));
  const registrations = setup(runStorage);
  const trash = toolOf(registrations, "storage_trash");
  const list = toolOf(registrations, "storage_list");

  await trash.execute({ ref: "a" }, context);
  await expect(trash.execute({ ref: "a" }, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "RETRY_REFUSED",
  });
  await list.execute({}, context);
  await list.execute({}, context);

  expect(runStorage).toHaveBeenCalledTimes(3);
});

it("does not count a requested confirmation or a success as failure", async () => {
  const runStorage = vi
    .fn<() => Promise<PicaToolOutcome>>()
    .mockResolvedValueOnce({
      ok: false,
      result: null,
      error: "CONFIRMATION_REQUIRED",
    })
    .mockResolvedValueOnce({ ok: true, result: "{}", error: null })
    .mockResolvedValueOnce({ ok: true, result: "{}", error: null });
  const trash = toolOf(setup(runStorage), "storage_trash");

  await trash.execute({ ref: "a" }, context);
  await trash.execute({ ref: "a" }, context);
  await trash.execute({ ref: "a" }, context);

  expect(runStorage).toHaveBeenCalledTimes(3);
});
