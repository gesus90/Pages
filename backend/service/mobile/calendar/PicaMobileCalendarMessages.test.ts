import { describe, expect, it } from "vitest";

import {
  encodePicaMobileCalendar,
  isPicaMobileCalendarMessage,
  isPicaMobileCalendarType,
  parsePicaMobileCalendarPayload,
  toPicaMobileCalendarEntry,
} from "./PicaMobileCalendarMessages";

import type { CalendarViewEntry } from "@/definition/Calendar";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

describe("PicaMobileCalendarMessages", () => {
  it("recognizes the six calendar request types", () => {
    expect(isPicaMobileCalendarType("calendar_range")).toBe(true);
    expect(isPicaMobileCalendarType("plans_sync")).toBe(false);
    expect(isPicaMobileCalendarMessage({ type: "calendar_targets" })).toBe(
      true,
    );
    expect(isPicaMobileCalendarMessage({ type: "ping" })).toBe(false);
  });

  it("parses a valid payload and attaches the request identifier", () => {
    const result = parsePicaMobileCalendarPayload("calendar_range", "r1", {
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(result).toEqual({
      ok: true,
      message: {
        type: "calendar_range",
        payload: { from: "2026-01-01", to: "2026-01-31" },
        requestId: "r1",
      },
    });
  });

  it("refuses an invalid payload with invalid_request", () => {
    expect(
      parsePicaMobileCalendarPayload("calendar_range", "r2", { from: 1 }),
    ).toEqual({
      ok: false,
      rejection: {
        code: "invalid_request",
        message: 'The payload of "calendar_range" is invalid.',
        requestId: "r2",
      },
    });
  });

  it("returns null for a foreign type", () => {
    expect(parsePicaMobileCalendarPayload("plans_sync", "r3", {})).toBeNull();
  });

  it("reduces an entry to the contract fields", () => {
    const entry = stub<CalendarViewEntry>({
      id: "e",
      seriesId: null,
      occurrenceStart: null,
      title: "T",
      description: "D",
      start: "a",
      end: "b",
      allDay: false,
      calendar: { kind: "own" },
      invitees: [],
      responses: [],
      myResponse: null,
      recurrence: null,
      source: "pages",
      createdBy: null,
      editable: true,
      details: { eventId: "e", link: null, createdByMe: true },
    });
    const reduced = toPicaMobileCalendarEntry(entry);
    expect(reduced).not.toHaveProperty("details");
    expect(reduced.id).toBe("e");
    expect(reduced.editable).toBe(true);
  });

  it("encodes a frame with the protocol version", () => {
    const frame = JSON.parse(
      encodePicaMobileCalendar(null, {
        type: "calendar_changed",
        payload: { ids: ["a"] },
      }),
    ) as Record<string, unknown>;
    expect(frame).toMatchObject({
      requestId: null,
      type: "calendar_changed",
      payload: { ids: ["a"] },
    });
    expect(frame.version).toBeDefined();
  });
});
