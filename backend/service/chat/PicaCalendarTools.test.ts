import { expect, it, vi } from "vitest";

import { registerPicaCalendarTools } from "./PicaCalendarTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";

interface RegisteredTool {
  readonly id: string;
  readonly description: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

it("registers every calendar tool and dispatches its operation", async () => {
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

  registerPicaCalendarTools(registry, { execute });

  expect([...tools.keys()]).toEqual([
    "calendar_read",
    "calendar_invitees_search",
    "calendar_event_create",
    "calendar_event_update",
    "calendar_event_respond",
    "calendar_event_delete",
  ]);
  await expect(
    tools.get("calendar_event_delete")?.execute({ id: "e" }, context),
  ).resolves.toBe(outcome);
  expect(execute).toHaveBeenCalledWith(
    "calendar.event.delete",
    { id: "e" },
    context,
  );
  expect(tools.get("calendar_read")?.description).toContain("calendar");
});
