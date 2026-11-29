import { expect, it, vi } from "vitest";

import { McpCalendarContext } from "./McpCalendarContext";

import type { User } from "@/definition/User";
import type { McpCalendarService } from "./McpCalendarContext";

/** Stands in for a value whose other members the test never reaches. */
function double<Target>(value: unknown): Target {
  return value as Target;
}

const actor: User = {
  id: "actor",
  username: "actor",
  displayName: "Actor",
  role: "admin",
  isActive: true,
  mustChangePassword: false,
};

function createContext(
  recurrence: unknown,
  isReadOnly = false,
): { context: McpCalendarContext; readEvent: ReturnType<typeof vi.fn> } {
  const readEvent = vi.fn(async () => ({ recurrence }));
  const context = new McpCalendarContext({
    actor,
    isReadOnly,
    calendar: double<McpCalendarService>({ readEvent }),
  });
  return { context, readEvent };
}

it("keeps what it is opened with", () => {
  const { context } = createContext(null);

  expect(context.actor).toBe(actor);
  expect(context.isReadOnly).toBe(false);
});

it("lets a writer pass and stops a reader", () => {
  expect(() => createContext(null).context.requireWriter()).not.toThrow();
  expect(() => createContext(null, true).context.requireWriter()).toThrowError(
    expect.objectContaining({ code: "forbidden" }),
  );
});

it("takes the scope of the request without reading the event", async () => {
  const { context, readEvent } = createContext(null);

  expect(
    await context.target("e1", {
      expectedRevision: 2,
      scope: "this",
      occurrenceStart: "2026-01-01T10:00:00Z",
    }),
  ).toEqual({
    id: "e1",
    expectedRevision: 2,
    occurrenceStart: "2026-01-01T10:00:00Z",
    scope: "this",
  });
  expect(readEvent).not.toHaveBeenCalled();
});

it("counts a single event without a scope as all", async () => {
  const { context } = createContext(null);

  expect(await context.target("e1", { expectedRevision: 1 })).toEqual({
    id: "e1",
    expectedRevision: 1,
    occurrenceStart: null,
    scope: "all",
  });
});

it("demands a scope for a series", async () => {
  const { context } = createContext({ frequency: "daily" });

  await expect(
    context.target("e1", { expectedRevision: 1 }),
  ).rejects.toMatchObject({ code: "invalid_request" });
});
