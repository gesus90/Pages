import { expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import {
  AGENT_HISTORY_READ_TOOL,
  AGENT_HISTORY_SEARCH_TOOL,
  registerAgentChatHistoryTools,
} from "./AgentChatHistoryTools";

import type { AgentChatHistoryParts } from "./AgentChatHistoryTools";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { AgentChatHistory } from "@/definition/AgentChatHistory";

interface Registered {
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<unknown>;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({
  signal: new AbortController().signal,
});

interface Fixture {
  readonly history: { readonly search: Mock; readonly read: Mock };
  readonly tool: (id: string) => Registered;
}

function setup(options: {
  readonly isAdmitted?: boolean;
  readonly hits?: readonly unknown[];
  readonly excerpt?: unknown;
}): Fixture {
  const tools = new Map<string, Registered>();
  const registry = doubleOf<RuntimeToolRegistry>({
    register: (definition: Registered & { id: string }) =>
      tools.set(definition.id, definition),
  });
  const history = {
    search: vi.fn(async () => options.hits ?? []),
    read: vi.fn(async () => options.excerpt ?? null),
  };
  const parts: AgentChatHistoryParts = {
    history: doubleOf<AgentChatHistory>(history),
    admit: vi.fn(async () => options.isAdmitted ?? true),
  };
  registerAgentChatHistoryTools(registry, parts);
  const tool = (id: string): Registered => {
    const found = tools.get(id);
    if (!found) throw new Error(`missing ${id}`);
    return found;
  };
  return { history, tool };
}

it("searches and returns the hits without a hint", async () => {
  const { history, tool } = setup({ hits: [{ messageId: "m1" }] });
  const outcome = await tool(AGENT_HISTORY_SEARCH_TOOL).execute(
    { query: "x" },
    context,
  );
  expect(history.search).toHaveBeenCalledWith({ query: "x" });
  expect(outcome).toEqual({
    ok: true,
    result: JSON.stringify({ hits: [{ messageId: "m1" }] }),
    error: null,
  });
});

it("adds a hint when nothing matches", async () => {
  const { tool } = setup({});
  const outcome = (await tool(AGENT_HISTORY_SEARCH_TOOL).execute(
    { query: "x" },
    context,
  )) as { result: string };
  expect(outcome.result).toContain("hint");
});

it("refuses a search and a read beyond the step budget", async () => {
  const { history, tool } = setup({ isAdmitted: false });
  const expected = { ok: false, result: null, error: "STEP_LIMIT" };
  await expect(
    tool(AGENT_HISTORY_SEARCH_TOOL).execute({}, context),
  ).resolves.toEqual(expected);
  await expect(
    tool(AGENT_HISTORY_READ_TOOL).execute({}, context),
  ).resolves.toEqual(expected);
  expect(history.search).not.toHaveBeenCalled();
});

it("reads an excerpt or reports NOT_FOUND", async () => {
  const found = setup({ excerpt: { messages: [] } });
  await expect(
    found.tool(AGENT_HISTORY_READ_TOOL).execute({ messageId: "m" }, context),
  ).resolves.toEqual({
    ok: true,
    result: JSON.stringify({ messages: [] }),
    error: null,
  });
  const missing = setup({});
  await expect(
    missing.tool(AGENT_HISTORY_READ_TOOL).execute({ messageId: "m" }, context),
  ).resolves.toEqual({ ok: false, result: null, error: "NOT_FOUND" });
});
