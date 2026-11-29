import { expect, it, vi } from "vitest";

import { PICA_TOOL_OUTCOME } from "../PicaToolSchemas";
import { registerPicaOperatorTools } from "./PicaOperatorTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaToolOutcome } from "../PicaToolSchemas";
import type { PicaOperatorEntry } from "./PicaOperatorCatalog";

interface Registered {
  readonly id: string;
  readonly access: string;
  readonly description: string;
  readonly outputSchema: unknown;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<PicaToolOutcome>;
}

const catalog = vi.hoisted(() => ({ entries: [] as unknown[] }));

vi.mock("./PicaOperatorCatalog", () => ({
  picaOperatorEntries: vi.fn(() => catalog.entries),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function entryOf(
  name: string,
  isWrite: boolean,
  description?: string,
): PicaOperatorEntry {
  return {
    operation: doubleOf<PicaOperatorEntry["operation"]>(name),
    isWrite,
    tool: {
      name,
      ...(description === undefined ? {} : { description }),
      inputSchema: { type: "object", properties: {} },
    },
  };
}

const context = doubleOf<RuntimeExecutionContext>({ userId: "u1" });
const failure: PicaToolOutcome = { ok: false, result: null, error: "BOOM" };
const success: PicaToolOutcome = { ok: true, result: "x", error: null };

function setup(outcome: PicaToolOutcome): {
  registered: Registered[];
  run: ReturnType<typeof vi.fn>;
} {
  catalog.entries = [
    entryOf("write_tool", true, "Changes things"),
    entryOf("read_tool", false, "ADMIN ONLY: reads"),
    entryOf("bare_tool", false),
  ];
  const registered: Registered[] = [];
  const registry = doubleOf<RuntimeToolRegistry>({
    register: vi.fn((tool: Registered) => registered.push(tool)),
  });
  const run = vi.fn(async () => outcome);
  registerPicaOperatorTools(registry, { native: new Set(), run });
  return { registered, run };
}

it("registers administrator tools with prefixed or original descriptions", () => {
  const { registered } = setup(success);

  expect(registered.map((tool) => tool.id)).toEqual([
    "write_tool",
    "read_tool",
    "bare_tool",
  ]);
  expect(registered.every((tool) => tool.access === "administrator")).toBe(
    true,
  );
  expect(registered[0].outputSchema).toBe(PICA_TOOL_OUTCOME);
  expect(registered[0].description).toMatch(
    /^ADMIN ONLY: Pages checks .* Changes things$/u,
  );
  expect(registered[1].description).toBe("ADMIN ONLY: reads");
  expect(registered[2].description).toMatch(/ bare_tool$/u);
});

it("refuses an unchanged retry of a failed write", async () => {
  const { registered, run } = setup(failure);

  await expect(registered[0].execute({ a: 1 }, context)).resolves.toBe(failure);
  await expect(registered[0].execute({ a: 1 }, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "RETRY_REFUSED",
  });
  await expect(registered[0].execute({ a: 2 }, context)).resolves.toBe(failure);
  expect(run).toHaveBeenCalledTimes(2);
});

it("does not remember a step limit", async () => {
  const limit: PicaToolOutcome = {
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  };
  const { registered, run } = setup(limit);

  await registered[0].execute({}, context);
  await registered[0].execute({}, context);

  expect(run).toHaveBeenCalledTimes(2);
});

it("does not remember a failed read", async () => {
  const { registered, run } = setup(failure);

  await registered[1].execute({}, context);
  await registered[1].execute({}, context);

  expect(run).toHaveBeenCalledTimes(2);
});

it("returns a successful write and rejects non-record input", async () => {
  const { registered } = setup(success);

  await expect(registered[0].execute({}, context)).resolves.toBe(success);
  await expect(registered[0].execute({}, context)).resolves.toBe(success);
  await expect(registered[0].execute([], context)).rejects.toThrow();
});
