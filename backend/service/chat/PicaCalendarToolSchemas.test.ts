import { expect, it } from "vitest";

import { PICA_CALENDAR_SCHEMAS } from "./PicaCalendarToolSchemas";

const EVENT = {
  title: "Weekly",
  start: "2026-11-16T09:00:00+01:00",
  end: "2026-11-16T10:00:00+01:00",
  allDay: false,
};

it("accepts the inputs of every calendar tool", () => {
  const schemas = PICA_CALENDAR_SCHEMAS;

  expect(
    schemas.calendar_read.safeParse({ from: "2026-11-16", to: "2026-11-17" })
      .success,
  ).toBe(true);
  expect(
    schemas.calendar_invitees_search.safeParse({ query: " team ", limit: 5 })
      .success,
  ).toBe(true);
  expect(
    schemas.calendar_event_create.safeParse({
      ...EVENT,
      description: "d",
      calendarProjectId: null,
      invitees: [{ kind: "group", id: "g1" }],
      recurrence: {
        frequency: "weekly",
        interval: 1,
        weekdays: ["mo"],
        until: null,
        count: null,
      },
    }).success,
  ).toBe(true);
  expect(
    schemas.calendar_event_update.safeParse({
      id: "e1",
      scope: "this",
      occurrenceStart: null,
      title: "New",
    }).success,
  ).toBe(true);
  expect(
    schemas.calendar_event_respond.safeParse({
      id: "e1",
      response: "accepted",
    }).success,
  ).toBe(true);
  expect(
    schemas.calendar_event_delete.safeParse({
      id: "e1",
      scope: "all",
      confirmed: true,
    }).success,
  ).toBe(true);
});

it("rejects unknown fields and invalid values", () => {
  const schemas = PICA_CALENDAR_SCHEMAS;

  expect(
    schemas.calendar_event_create.safeParse({ ...EVENT, extra: 1 }).success,
  ).toBe(false);
  expect(
    schemas.calendar_event_create.safeParse({ ...EVENT, title: " " }).success,
  ).toBe(false);
  expect(
    schemas.calendar_invitees_search.safeParse({ query: "" }).success,
  ).toBe(false);
});
