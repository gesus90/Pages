import { expect, it, vi } from "vitest";

import { CalendarError } from "@/backend/error/CalendarError";

import {
  isPicaCalendarOperation,
  PICA_CALENDAR_OPERATIONS,
  PICA_CALENDAR_WRITE_OPERATIONS,
  PicaCalendarToolService,
} from "./PicaCalendarToolService";

import type { PicaCalendarToolDependencies } from "./PicaCalendarToolService";

const FROM = "2026-11-16";
const EVENT = {
  title: "T",
  start: "2026-11-16T09:00:00+01:00",
  end: "2026-11-16T10:00:00+01:00",
  allDay: false,
};
const ENTRY = { id: "e1", title: "T", details: { secret: true } };

function setup(
  options: {
    actor?: unknown;
    access?: { access: string } | null;
    hasAgentAccess?: boolean;
  } = {},
): {
  service: PicaCalendarToolService;
  calendar: {
    readRange: ReturnType<typeof vi.fn>;
    searchInvitees: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    respond: ReturnType<typeof vi.fn>;
    previewDelete: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    runOnce: ReturnType<typeof vi.fn>;
  };
  find: ReturnType<typeof vi.fn>;
} {
  const calendar = {
    readRange: vi.fn(async () => ({ timeZone: "UTC", entries: [ENTRY] })),
    searchInvitees: vi.fn(async () => ["x"]),
    create: vi.fn(async () => ENTRY),
    update: vi.fn(async () => ENTRY),
    respond: vi.fn(async () => ENTRY),
    previewDelete: vi.fn(async () => ({ preview: true })),
    delete: vi.fn(async () => ({ eventId: "e1" })),
    runOnce: vi.fn(
      async (
        actor: unknown,
        request: unknown,
        work: () => Promise<unknown>,
      ) => {
        void actor;
        void request;
        return { result: await work() };
      },
    ),
  };
  const find = vi.fn(async () => options.access ?? null);
  const dependencies = {
    users: {
      getById: vi.fn(async () =>
        options.actor === undefined
          ? { id: "u1", isActive: true }
          : options.actor,
      ),
    },
    calendar: async () => calendar,
    ...(options.hasAgentAccess === true
      ? { agentAccess: async () => ({ find }) }
      : {}),
  } as unknown as PicaCalendarToolDependencies;
  return { service: new PicaCalendarToolService(dependencies), calendar, find };
}

it("knows its operations", () => {
  expect(isPicaCalendarOperation("calendar.read")).toBe(true);
  expect(isPicaCalendarOperation("ticket.create")).toBe(false);
  expect(Object.keys(PICA_CALENDAR_OPERATIONS)).toHaveLength(6);
  expect(PICA_CALENDAR_WRITE_OPERATIONS).toHaveLength(4);
});

it("returns null for another operation", async () => {
  await expect(
    setup().service.handle("u1", "ticket.x", {}),
  ).resolves.toBeNull();
});

it("refuses a missing, inactive or password-bound account", async () => {
  for (const actor of [
    null,
    { isActive: false },
    { isActive: true, mustChangePassword: true },
  ])
    await expect(
      setup({ actor }).service.handle("u1", "calendar.read", {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("reads a range without the interface details", async () => {
  const { service, calendar } = setup();

  await expect(
    service.handle("u1", "calendar.read", { from: FROM, to: FROM }),
  ).resolves.toEqual({
    result: { timeZone: "UTC", entries: [{ id: "e1", title: "T" }] },
  });
  expect(calendar.readRange).toHaveBeenCalled();
});

it("searches invitees with a default and a given limit", async () => {
  const { service, calendar } = setup();

  await expect(
    service.handle("u1", "calendar.invitees.search", { query: "a" }),
  ).resolves.toEqual({ result: { invitees: ["x"] } });
  await service.handle("u1", "calendar.invitees.search", {
    query: "a",
    limit: 3,
  });
  expect(calendar.searchInvitees).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    "a",
    20,
  );
  expect(calendar.searchInvitees).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    "a",
    3,
  );
});

it("rejects malformed input with the problems", async () => {
  await expect(
    setup().service.handle("u1", "calendar.read", {}),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

it("creates an event once per operation id and fills the interval", async () => {
  const { service, calendar } = setup();

  await service.handle("u1", "calendar.event.create", {
    ...EVENT,
    operationId: "op",
    recurrence: { frequency: "daily" },
  });
  await service.handle("u1", "calendar.event.create", {
    ...EVENT,
    recurrence: null,
  });

  expect(calendar.runOnce).toHaveBeenCalledTimes(1);
  expect(calendar.create).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    expect.objectContaining({
      recurrence: { frequency: "daily", interval: 1 },
    }),
  );
  expect(calendar.create).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    expect.objectContaining({ recurrence: null }),
  );
});

it("updates an event with and without a recurrence change", async () => {
  const { service, calendar } = setup();
  const target = { id: "e1", scope: "all" };

  await service.handle("u1", "calendar.event.update", {
    ...target,
    title: "N",
  });
  await service.handle("u1", "calendar.event.update", {
    ...target,
    recurrence: { frequency: "weekly", interval: 2 },
  });

  expect(calendar.update).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    { id: "e1", scope: "all", occurrenceStart: undefined },
    { title: "N" },
  );
  expect(calendar.update).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    expect.anything(),
    { recurrence: { frequency: "weekly", interval: 2 } },
  );
});

it("responds to an invitation", async () => {
  const { service, calendar } = setup();

  await expect(
    service.handle("u1", "calendar.event.respond", {
      id: "e1",
      response: "declined",
    }),
  ).resolves.toEqual({ result: { id: "e1", title: "T" } });
  expect(calendar.respond).toHaveBeenCalledWith(
    expect.anything(),
    "e1",
    "declined",
  );
});

it("previews a deletion and deletes only when confirmed", async () => {
  const { service, calendar } = setup();
  const target = { id: "e1", scope: "this" };

  await expect(
    service.handle("u1", "calendar.event.delete", target),
  ).resolves.toEqual({ result: { preview: true } });
  await expect(
    service.handle("u1", "calendar.event.delete", {
      ...target,
      confirmed: true,
    }),
  ).resolves.toEqual({
    result: { deleted: true, eventId: "e1", scope: "this" },
  });
  expect(calendar.delete).toHaveBeenCalledTimes(1);
});

it("lets a read-write agent change events and keeps read-only ones out", async () => {
  const agent = { id: "a1", isActive: true, isAgent: true };
  const respond = { id: "e1", response: "accepted" };

  const writable = setup({
    actor: agent,
    hasAgentAccess: true,
    access: { access: "read_write" },
  });
  await expect(
    writable.service.handle("a1", "calendar.event.respond", respond),
  ).resolves.not.toBeNull();

  for (const access of [{ access: "read_only" }, null])
    await expect(
      setup({
        actor: agent,
        hasAgentAccess: true,
        access,
      }).service.handle("a1", "calendar.event.respond", respond),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

  await expect(
    setup({ actor: agent, hasAgentAccess: true, access: null }).service.handle(
      "a1",
      "calendar.read",
      { from: FROM, to: FROM },
    ),
  ).resolves.not.toBeNull();
  await expect(
    setup({ actor: agent }).service.handle(
      "a1",
      "calendar.event.respond",
      respond,
    ),
  ).resolves.not.toBeNull();
});

it("maps calendar errors to operation errors", async () => {
  const { service, calendar } = setup();
  const cases: [CalendarError, object][] = [
    [
      new CalendarError("invalid_request", "bad"),
      { code: "INVALID_REQUEST", details: { problems: ["bad"] } },
    ],
    [
      new CalendarError("conflict", "c", 4),
      { code: "CONFLICT", details: { currentRevision: 4 } },
    ],
    [new CalendarError("conflict", "c"), { code: "CONFLICT" }],
    [new CalendarError("forbidden", "f"), { code: "FORBIDDEN" }],
    [new CalendarError("not_found", "n"), { code: "NOT_FOUND" }],
    [new CalendarError("too_large", "t"), { code: "PAYLOAD_TOO_LARGE" }],
  ];

  for (const [error, expected] of cases) {
    calendar.respond.mockRejectedValueOnce(error);
    await expect(
      service.handle("u1", "calendar.event.respond", {
        id: "e1",
        response: "accepted",
      }),
    ).rejects.toMatchObject(expected);
  }
});

it("rethrows other errors", async () => {
  const { service, calendar } = setup();
  calendar.readRange.mockRejectedValueOnce(new Error("boom"));

  await expect(
    service.handle("u1", "calendar.read", { from: FROM, to: FROM }),
  ).rejects.toThrow("boom");
});
