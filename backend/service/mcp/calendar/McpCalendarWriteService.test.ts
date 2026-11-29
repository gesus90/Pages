import { expect, it, vi } from "vitest";

import { McpCalendarContext } from "./McpCalendarContext";
import { McpCalendarLifecycleService } from "./McpCalendarLifecycleService";
import { McpCalendarWriteService } from "./McpCalendarWriteService";

import type {
  CalendarEventFields,
  CalendarViewEntry,
} from "@/definition/Calendar";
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

const view = {
  id: "stored",
  title: "T",
  description: "",
  start: "s",
  end: "e",
  allDay: false,
  timeZone: "UTC",
  calendar: { kind: "personal", projectId: null, name: "Mine" },
  recurrence: null,
  invitees: [],
  responses: [],
  myResponse: null,
  createdBy: { id: "u", name: "U" },
  exceptions: [],
  permissions: { canEdit: true, canDelete: true, canRespond: true },
  revision: 1,
};

function createContext(isReadOnly = false): McpCalendarContext {
  const calendar = {
    runOnce: vi.fn(
      async (
        actorArgument: unknown,
        journal: unknown,
        run: () => Promise<unknown>,
      ) => ({
        kind: "fresh",
        result: await run(),
      }),
    ),
    create: vi.fn(async () => ({ id: "occ", details: { eventId: "stored" } })),
    update: vi.fn(async () => ({ id: "occ", details: { eventId: null } })),
    respond: vi.fn(async () => ({ id: "occ", details: { eventId: null } })),
    readEvent: vi.fn(async () => view),
    previewDelete: vi.fn(async () => ({ confirmationRequired: true })),
    delete: vi.fn(async () => ({ eventId: "stored" })),
  };
  return new McpCalendarContext({
    actor,
    isReadOnly,
    calendar: double<McpCalendarService>(calendar),
  });
}

const operationId = "op";
const target = {
  expectedRevision: 2,
  scope: "this",
  occurrenceStart: "x",
} as const;

it("creates an event and answers the stored one", async () => {
  const context = createContext();
  const fields = double<CalendarEventFields>({ title: "T" });

  const outcome = await new McpCalendarWriteService().create(context, {
    operationId,
    fields,
  });

  expect(outcome).toMatchObject({
    kind: "fresh",
    result: { event: { id: "stored" } },
  });
  expect(context.calendar.readEvent).toHaveBeenCalledWith(actor, "stored");
  expect(context.calendar.runOnce).toHaveBeenCalledWith(
    actor,
    {
      operationId,
      request: { operation: "create_calendar_event", title: "T" },
    },
    expect.any(Function),
  );
});

it("falls back to the entry id when the entry names no stored event", async () => {
  const context = createContext();
  vi.mocked(context.calendar.create).mockResolvedValueOnce(
    double<CalendarViewEntry>({ id: "occ", details: { eventId: null } }),
  );

  await new McpCalendarWriteService().create(context, {
    operationId,
    fields: double<CalendarEventFields>({}),
  });

  expect(context.calendar.readEvent).toHaveBeenCalledWith(actor, "occ");
});

it("updates an event", async () => {
  const context = createContext();

  await new McpCalendarWriteService().update(context, "e1", {
    operationId,
    target,
    patch: { title: "N" },
  });

  expect(context.calendar.update).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({ id: "e1", scope: "this" }),
    { title: "N" },
  );
  expect(context.calendar.readEvent).toHaveBeenCalledWith(actor, "e1");
});

it("responds to an invitation", async () => {
  const context = createContext();

  await new McpCalendarWriteService().respond(context, "e1", {
    operationId,
    response: "accepted",
  });

  expect(context.calendar.respond).toHaveBeenCalledWith(
    actor,
    "e1",
    "accepted",
  );
});

it("refuses every change of a reader before the journal", async () => {
  const context = createContext(true);
  const writes = new McpCalendarWriteService();

  await expect(
    writes.create(context, {
      operationId,
      fields: double<CalendarEventFields>({}),
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    writes.update(context, "e", { operationId, target, patch: {} }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    writes.respond(context, "e", { operationId, response: "declined" }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    new McpCalendarLifecycleService().delete(context, "e", {
      operationId,
      target,
      isConfirmed: true,
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(context.calendar.runOnce).not.toHaveBeenCalled();
});

it("asks before deleting", async () => {
  const context = createContext();

  expect(
    await new McpCalendarLifecycleService().delete(context, "e1", {
      operationId,
      target,
      isConfirmed: false,
    }),
  ).toEqual({ kind: "fresh", result: { confirmationRequired: true } });
  expect(context.calendar.runOnce).not.toHaveBeenCalled();
});

it("deletes once confirmed", async () => {
  const context = createContext();

  expect(
    await new McpCalendarLifecycleService().delete(context, "e1", {
      operationId,
      target,
      isConfirmed: true,
    }),
  ).toEqual({
    kind: "fresh",
    result: { deleted: true, eventId: "stored", scope: "this" },
  });
});
