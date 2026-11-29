import { expect, it } from "vitest";

import {
  PICA_NATIVE_OPERATIONS,
  READ_TOOLS,
  WRITE_TOOLS,
} from "./PicaToolBindings";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";

const context: RuntimeExecutionContext = {
  userId: "u1",
  sessionId: "s1",
  runId: "r1",
  signal: new AbortController().signal,
  authorize: async () => undefined,
};

it("keeps the account of the conversation for tickets assigned to me", () => {
  const { parameters } = READ_TOOLS.tickets_search;

  expect(parameters?.({ assignedToMe: true, text: "a" }, context)).toEqual({
    text: "a",
    limit: 20,
    assigneeId: "u1",
  });
});

it("never lets the model name an assignee of the search", () => {
  const { parameters } = READ_TOOLS.tickets_search;

  expect(parameters?.({ limit: 5 }, context)).toEqual({ limit: 5 });
  expect(parameters?.({ assignedToMe: false }, context)).toEqual({
    limit: 20,
  });
});

it("creates wiki pages without a new file", () => {
  const { parameters } = WRITE_TOOLS.wiki_page_create;

  expect(parameters?.({ title: "t", icon: "star" }, context)).toEqual({
    title: "t",
    icon: "star",
    assetIds: [],
  });
  expect(parameters?.({ title: "t" }, context)).toEqual({
    title: "t",
    icon: null,
    assetIds: [],
  });
});

it("lists the operations of every native tool", () => {
  expect(PICA_NATIVE_OPERATIONS.has("ticket.archive")).toBe(true);
  expect(PICA_NATIVE_OPERATIONS.has("projects.list")).toBe(true);
  expect(PICA_NATIVE_OPERATIONS.size).toBe(
    Object.keys(READ_TOOLS).length + Object.keys(WRITE_TOOLS).length,
  );
});
