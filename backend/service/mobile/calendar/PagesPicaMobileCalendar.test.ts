import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { CalendarError } from "@/backend/error/CalendarError";

import {
  isPicaMobileCalendarEvent,
  PagesPicaMobileCalendar,
} from "./PagesPicaMobileCalendar";

import type { PagesEvent } from "@/backend/service/events/PagesEventPublisher";
import type { PicaMobileCalendarServices } from "./PagesPicaMobileCalendar";

const logCaughtError = vi.hoisted(() => vi.fn());
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "u1", sessionToken: "token" };
const user = {
  id: "u1",
  isActive: true,
  mustChangePassword: false,
};

const entry = {
  id: "e1",
  seriesId: null,
  occurrenceStart: null,
  title: "T",
  description: "",
  start: "2026-01-01",
  end: "2026-01-02",
  allDay: true,
  calendar: { kind: "own" },
  invitees: [],
  responses: [],
  myResponse: null,
  recurrence: null,
  source: "pages",
  createdBy: null,
  editable: true,
  details: { eventId: "e1", link: null, createdByMe: true },
};

function event(type: string, id = "x"): PagesEvent {
  return stub<PagesEvent>({ type, id });
}

interface Setup {
  readonly provider: PagesPicaMobileCalendar;
  readonly calendar: Record<string, ReturnType<typeof vi.fn>>;
  readonly notice: Mock<
    (user: unknown, event: PagesEvent) => Promise<object | null>
  >;
  readonly subscribe: ReturnType<typeof vi.fn>;
  readonly auth: ReturnType<typeof vi.fn>;
}

function setup(): Setup {
  const calendar = {
    readRange: vi.fn(async () => ({
      from: "a",
      to: "b",
      timeZone: "UTC",
      entries: [entry],
    })),
    create: vi.fn(async () => entry),
    update: vi.fn(async () => entry),
    delete: vi.fn(async () => undefined),
    respond: vi.fn(async () => entry),
    searchInvitees: vi.fn(async () => [
      { kind: "user", id: "i", name: "N", extra: 1 },
    ]),
    targets: vi.fn(async () => [{ projectId: "p", name: "P", extra: 1 }]),
    isAffected: vi.fn(async () => true),
  };
  const notice = vi.fn<
    (user: unknown, event: PagesEvent) => Promise<object | null>
  >(async () => ({}));
  const subscribe = vi.fn<
    (listener: (event: PagesEvent) => void) => () => void
  >(() => vi.fn());
  const auth = vi.fn(async () => user);
  const services = stub<PicaMobileCalendarServices>({
    authService: { getAuthenticatedUser: auth },
    calendarService: calendar,
    liveChangeAudience: { notice },
    pagesEventPublisher: { subscribe },
  });
  return {
    provider: new PagesPicaMobileCalendar(async () => services),
    calendar,
    notice,
    subscribe,
    auth,
  };
}

const fields = {
  title: "T",
  description: "",
  start: "2026-01-01",
  end: "2026-01-02",
  allDay: true,
  calendarProjectId: null,
  invitees: [],
  recurrence: null,
};

describe("isPicaMobileCalendarEvent", () => {
  it("accepts calendar, ticket and milestone events only", () => {
    expect(isPicaMobileCalendarEvent(event("calendar.changed"))).toBe(true);
    expect(isPicaMobileCalendarEvent(event("ticket.updated"))).toBe(true);
    expect(isPicaMobileCalendarEvent(event("milestone.created"))).toBe(true);
    expect(isPicaMobileCalendarEvent(event("wiki.changed"))).toBe(false);
  });
});

describe("PagesPicaMobileCalendar.answer", () => {
  it("ends the session for a missing account", async () => {
    const s = setup();
    s.auth.mockResolvedValue(null);
    await expect(
      s.provider.answer(session, { type: "calendar_targets", payload: {} }),
    ).resolves.toEqual({ kind: "sessionEnded" });
  });

  it("answers a range with reduced entries", async () => {
    const s = setup();
    const outcome = await s.provider.answer(session, {
      type: "calendar_range",
      payload: { from: "a", to: "b" },
    });
    expect(outcome).toMatchObject({
      kind: "answer",
      answer: { type: "calendar", payload: { timeZone: "UTC" } },
    });
    expect(JSON.stringify(outcome)).not.toContain("details");
  });

  it("creates an event when the id is null", async () => {
    const s = setup();
    const outcome = await s.provider.answer(session, {
      type: "calendar_event_save",
      payload: { ...fields, id: null },
    });
    expect(s.calendar.create).toHaveBeenCalledWith(user, fields);
    expect(outcome).toMatchObject({
      answer: { type: "calendar_event" },
    });
  });

  it("updates an event with its scope, defaulting to this", async () => {
    const s = setup();
    await s.provider.answer(session, {
      type: "calendar_event_save",
      payload: { ...fields, id: "e1", scope: "all" },
    });
    await s.provider.answer(session, {
      type: "calendar_event_save",
      payload: { ...fields, id: "e1" },
    });
    expect(s.calendar.update).toHaveBeenNthCalledWith(
      1,
      user,
      { id: "e1", scope: "all" },
      fields,
    );
    expect(s.calendar.update).toHaveBeenNthCalledWith(
      2,
      user,
      { id: "e1", scope: "this" },
      fields,
    );
  });
});

describe("PagesPicaMobileCalendar.answer requests", () => {
  it("deletes, responds, searches and lists targets", async () => {
    const s = setup();
    await expect(
      s.provider.answer(session, {
        type: "calendar_event_delete",
        payload: { id: "e1", scope: "all" },
      }),
    ).resolves.toEqual({
      kind: "answer",
      answer: { type: "calendar_event_deleted", payload: { id: "e1" } },
    });
    await s.provider.answer(session, {
      type: "calendar_event_respond",
      payload: { id: "e1", response: "accepted" },
    });
    expect(s.calendar.respond).toHaveBeenCalledWith(user, "e1", "accepted");
    await expect(
      s.provider.answer(session, {
        type: "calendar_invitees",
        payload: { query: "q" },
      }),
    ).resolves.toEqual({
      kind: "answer",
      answer: {
        type: "calendar_invitee_options",
        payload: { options: [{ kind: "user", id: "i", name: "N" }] },
      },
    });
    await expect(
      s.provider.answer(session, { type: "calendar_targets", payload: {} }),
    ).resolves.toEqual({
      kind: "answer",
      answer: {
        type: "calendar_target_options",
        payload: { targets: [{ projectId: "p", name: "P" }] },
      },
    });
  });

  it("maps calendar refusals to protocol codes", async () => {
    const s = setup();
    const request = { type: "calendar_targets", payload: {} } as const;
    const codes: [CalendarError, string][] = [
      [new CalendarError("forbidden", "f"), "forbidden"],
      [new CalendarError("not_found", "n"), "not_found"],
      [new CalendarError("conflict", "c"), "invalid_request"],
    ];
    for (const [error, code] of codes) {
      s.calendar.targets?.mockRejectedValueOnce(error);
      await expect(s.provider.answer(session, request)).resolves.toEqual({
        kind: "refused",
        code,
        message: error.message,
      });
    }
  });

  it("rethrows other errors", async () => {
    const s = setup();
    s.calendar.targets?.mockRejectedValueOnce(new Error("db"));
    await expect(
      s.provider.answer(session, { type: "calendar_targets", payload: {} }),
    ).rejects.toThrow("db");
  });
});

describe("PagesPicaMobileCalendar.follow", () => {
  it("forwards only calendar-relevant events and releases", async () => {
    const s = setup();
    const listener = vi.fn();
    const stop = s.provider.follow(listener);
    await vi.waitFor(() => expect(s.subscribe).toHaveBeenCalled());
    const subscribed = s.subscribe.mock.calls[0]?.[0] as (
      event: PagesEvent,
    ) => void;
    subscribed(event("ticket.updated"));
    subscribed(event("wiki.changed"));
    expect(listener).toHaveBeenCalledTimes(1);
    const release = s.subscribe.mock.results[0]?.value as ReturnType<
      typeof vi.fn
    >;
    stop();
    stop();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not subscribe when stopped before the services resolved", async () => {
    const s = setup();
    const stop = s.provider.follow(vi.fn());
    stop();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.subscribe).not.toHaveBeenCalled();
  });

  it("logs when the services cannot be resolved", async () => {
    const failure = new Error("down");
    const provider = new PagesPicaMobileCalendar(async () => {
      throw failure;
    });
    provider.follow(vi.fn());
    await vi.waitFor(() =>
      expect(logCaughtError).toHaveBeenCalledWith(
        "PagesPicaMobileCalendar",
        failure,
      ),
    );
  });
});

describe("PagesPicaMobileCalendar.visibleChanges", () => {
  it("ends the session for a missing account", async () => {
    const s = setup();
    s.auth.mockResolvedValue(null);
    await expect(s.provider.visibleChanges(session, [])).resolves.toEqual({
      kind: "sessionEnded",
    });
  });

  it("names the visible entries once", async () => {
    const s = setup();
    s.notice.mockImplementation(async (...args) =>
      args[1].id === "hidden" ? null : {},
    );
    const outcome = await s.provider.visibleChanges(session, [
      event("calendar.changed", "c"),
      event("ticket.updated", "t"),
      event("ticket.updated", "t"),
      event("milestone.updated", "m"),
      event("milestone.updated", "hidden"),
    ]);
    expect(outcome).toEqual({
      kind: "changes",
      ids: ["c", "due:t", "milestone:m"],
    });
    expect(s.calendar.isAffected).toHaveBeenCalledWith(user, "c");
  });

  it("leaves out an undecidable change and logs it", async () => {
    const s = setup();
    s.calendar.isAffected?.mockRejectedValueOnce(new Error("x"));
    await expect(
      s.provider.visibleChanges(session, [event("calendar.changed", "c")]),
    ).resolves.toEqual({ kind: "changes", ids: [] });
    expect(logCaughtError).toHaveBeenCalled();
  });
});
