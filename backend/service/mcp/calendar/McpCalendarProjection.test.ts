import { expect, it } from "vitest";

import { McpCalendarReadService } from "./McpCalendarReadService";
import { eventAnswerOf, listEntryOf } from "./McpCalendarProjection";

import type {
  CalendarEventView,
  CalendarViewEntry,
} from "@/definition/Calendar";
import type { McpCalendarContext } from "./McpCalendarContext";

/** Stands in for a value whose other members the test never reaches. */
function double<Target>(value: unknown): Target {
  return value as Target;
}

const entry = double<CalendarViewEntry>({
  id: "e1@1",
  seriesId: "e1",
  occurrenceStart: "2026-03-01T10:00:00Z",
  title: "Title",
  description: "hidden",
  start: "2026-03-01T10:00:00Z",
  end: "2026-03-01T11:00:00Z",
  allDay: false,
  calendar: { kind: "project", projectId: "p1", name: "Proj", extra: 1 },
  invitees: [],
  responses: [],
  myResponse: "accepted",
  recurrence: null,
  source: { kind: "ticket", ticketKey: "T-1", extra: 1 },
  createdBy: null,
  editable: true,
  details: { eventId: null, link: "x", createdByMe: false },
});

const view: CalendarEventView = {
  id: "e1",
  title: "Title",
  description: "Desc",
  start: "2026-03-01T10:00:00Z",
  end: "2026-03-01T11:00:00Z",
  allDay: false,
  timeZone: "Europe/Berlin",
  calendar: { kind: "personal", projectId: null, name: "Mine" },
  recurrence: null,
  invitees: [],
  responses: [],
  myResponse: null,
  createdBy: { id: "u1", name: "Alice" },
  exceptions: [],
  permissions: { canEdit: true, canDelete: false, canRespond: true },
  revision: 5,
};

it("projects a list entry without the details", () => {
  expect(listEntryOf(entry, false)).toEqual({
    id: "e1@1",
    eventId: null,
    occurrenceStart: "2026-03-01T10:00:00Z",
    title: "Title",
    start: "2026-03-01T10:00:00Z",
    end: "2026-03-01T11:00:00Z",
    allDay: false,
    calendar: { kind: "project", projectId: "p1", name: "Proj" },
    source: { kind: "ticket", ticketKey: "T-1" },
    myResponse: "accepted",
    editable: true,
  });
});

it("makes nothing editable for a reader", () => {
  expect(listEntryOf(entry, true).editable).toBe(false);
});

it("projects a stored event with its permissions", () => {
  const answer = eventAnswerOf(view, false);

  expect(answer.timeZone).toBe("Europe/Berlin");
  expect(answer.event).toMatchObject({
    id: "e1",
    eventId: "e1",
    occurrenceStart: null,
    source: { kind: "event", ticketKey: null },
    editable: true,
    permissions: { canEdit: true, canDelete: false, canRespond: true },
    revision: 5,
    description: "Desc",
  });
});

it("takes every permission from a reader", () => {
  const answer = eventAnswerOf(view, true);

  expect(answer.event.editable).toBe(false);
  expect(answer.event.permissions).toEqual({
    canEdit: false,
    canDelete: false,
    canRespond: false,
  });
});

function createContext(
  calendar: Record<string, unknown>,
  isReadOnly = false,
): McpCalendarContext {
  return double<McpCalendarContext>({
    actor: { id: "actor" },
    isReadOnly,
    calendar,
  });
}

it("reads the options through the service", async () => {
  const options = { timeZone: "UTC" };
  const context = createContext({ options: async () => options });

  expect(await new McpCalendarReadService().options(context)).toBe(options);
});

it("searches invitees and projects them", async () => {
  const searchInvitees = async (): Promise<unknown[]> => [
    { kind: "person", id: "u1", name: "Alice", extra: 1 },
  ];

  expect(
    await new McpCalendarReadService().invitees(
      createContext({ searchInvitees }),
      { text: "a", limit: 5 },
    ),
  ).toEqual({ invitees: [{ kind: "person", id: "u1", name: "Alice" }] });
});

it("lists a range with and without a filter", async () => {
  const calls: unknown[] = [];
  const readRange = async (...args: unknown[]): Promise<unknown> => {
    calls.push(args.slice(1));
    return { from: "a", to: "b", timeZone: "UTC", entries: [entry] };
  };
  const service = new McpCalendarReadService();
  const context = createContext({ readRange }, true);

  const answer = await service.list(context, { from: "a", to: "b" });
  await service.list(context, { from: "a", to: "b", kinds: ["due"] });

  expect(answer.entries[0]?.editable).toBe(false);
  expect(calls).toEqual([
    [{ from: "a", to: "b" }, {}],
    [{ from: "a", to: "b" }, { kinds: ["due"] }],
  ]);
});

it("refuses a range with too many entries", async () => {
  const entries = Array.from({ length: 2001 }, () => entry);
  const context = createContext({
    readRange: async () => ({ from: "a", to: "b", timeZone: "UTC", entries }),
  });

  await expect(
    new McpCalendarReadService().list(context, { from: "a", to: "b" }),
  ).rejects.toMatchObject({ code: "too_large" });
});

it("reads one event", async () => {
  const context = createContext({ readEvent: async () => view });

  expect(
    (await new McpCalendarReadService().read(context, "e1")).event.id,
  ).toBe("e1");
});
