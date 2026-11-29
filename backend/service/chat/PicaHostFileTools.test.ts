import { expect, it, vi } from "vitest";

import { registerPicaHostFileTools } from "./PicaHostFileTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaHostFileAttach } from "./PicaHostFileTools";
import type { Mock } from "vitest";

interface RegisteredTool {
  readonly id: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

function setup(options: {
  isAdmitted?: boolean;
  attach?: PicaHostFileAttach;
}): {
  run: (id: string, input: unknown) => Promise<unknown>;
  attach: Mock<PicaHostFileAttach>;
  throwIfAborted: ReturnType<typeof vi.fn>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  const attach = vi.fn(
    options.attach ?? (async () => ({ ok: true, attachmentId: "a1" })),
  );
  const throwIfAborted = vi.fn();
  const context = {
    signal: { throwIfAborted },
  } as unknown as RuntimeExecutionContext;
  registerPicaHostFileTools(registry, {
    attach,
    admit: async () => options.isAdmitted ?? true,
  });
  const run = (id: string, input: unknown): Promise<unknown> => {
    const tool = tools.get(id);
    if (!tool) throw new Error(`Missing tool: ${id}`);
    return tool.execute(input, context);
  };
  return { run, attach, throwIfAborted };
}

it("attaches a file to a ticket and a wiki page", async () => {
  const { run, attach, throwIfAborted } = setup({});

  await expect(
    run("tickets_attach_file", { ticketId: "T-1", path: "a.png" }),
  ).resolves.toEqual({
    ok: true,
    result: '{"ok":true,"attachmentId":"a1"}',
    error: null,
  });
  await run("wiki_page_attach_file", { pageId: "p1", path: "b.png" });

  expect(attach).toHaveBeenNthCalledWith(
    1,
    { kind: "ticket", ticketId: "T-1" },
    "a.png",
  );
  expect(attach).toHaveBeenNthCalledWith(
    2,
    { kind: "wikiPage", pageId: "p1" },
    "b.png",
  );
  expect(throwIfAborted).toHaveBeenCalledTimes(2);
});

it("stops when the budget of the turn is gone", async () => {
  const { run, attach } = setup({ isAdmitted: false });

  await expect(
    run("tickets_attach_file", { ticketId: "T-1", path: "a" }),
  ).resolves.toEqual({ ok: false, result: null, error: "STEP_LIMIT" });
  expect(attach).not.toHaveBeenCalled();
});

it("reports the code of a refusal, or a generic failure", async () => {
  const refused = setup({
    attach: async () => ({ ok: false, error: "OUTSIDE" }),
  });
  const failed = setup({ attach: async () => ({ ok: false }) });

  await expect(
    refused.run("tickets_attach_file", { ticketId: "T", path: "a" }),
  ).resolves.toMatchObject({ ok: false, error: "OUTSIDE" });
  await expect(
    failed.run("tickets_attach_file", { ticketId: "T", path: "a" }),
  ).resolves.toMatchObject({ ok: false, error: "FAILED" });
});
