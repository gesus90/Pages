import { expect, it } from "vitest";

import { McpCalendarRequest } from "./McpCalendarRequest";

const operationId = "123e4567-e89b-42d3-a456-426614174000";
const start = "2026-03-01T10:00:00Z";
const end = "2026-03-01T11:00:00Z";

function invalid(action: () => unknown): void {
  expect(action).toThrowError(
    expect.objectContaining({ code: "invalid_request" }),
  );
}

it("reads a range with and without a calendar filter", () => {
  expect(
    McpCalendarRequest.range(new URLSearchParams({ from: start, to: end })),
  ).toEqual({ from: start, to: end });
  expect(
    McpCalendarRequest.range(
      new URLSearchParams({ from: start, to: end, kinds: "personal, due,due" }),
    ),
  ).toEqual({ from: start, to: end, kinds: ["personal", "due"] });
});

it("rejects a bad range, an unknown kind and a repeated parameter", () => {
  invalid(() => McpCalendarRequest.range(new URLSearchParams({ from: start })));
  invalid(() =>
    McpCalendarRequest.range(
      new URLSearchParams({ from: start, to: end, kinds: "personal,," }),
    ),
  );
  invalid(() =>
    McpCalendarRequest.range(
      new URLSearchParams(`from=${start}&from=${start}&to=${end}`),
    ),
  );
});

it("reads the invitee search with defaults", () => {
  expect(McpCalendarRequest.invitees(new URLSearchParams())).toEqual({
    text: "",
    limit: 20,
  });
  expect(
    McpCalendarRequest.invitees(new URLSearchParams("text=al&limit=50")),
  ).toEqual({ text: "al", limit: 50 });
  invalid(() => McpCalendarRequest.invitees(new URLSearchParams("limit=51")));
  invalid(() => McpCalendarRequest.invitees(new URLSearchParams("limit=x")));
});

it("splits the operation ID from the fields of a new event", () => {
  const request = McpCalendarRequest.create({
    operationId,
    title: " Meeting ",
    start,
    end,
    allDay: false,
  });

  expect(request.operationId).toBe(operationId);
  expect(request.fields).toMatchObject({ title: "Meeting", description: "" });
  invalid(() => McpCalendarRequest.create({ title: "x", start, end }));
});

it("splits an update into target and patch", () => {
  expect(
    McpCalendarRequest.update({
      operationId,
      expectedRevision: 3,
      scope: "following",
      occurrenceStart: start,
      title: "New",
    }),
  ).toEqual({
    operationId,
    target: {
      expectedRevision: 3,
      scope: "following",
      occurrenceStart: start,
    },
    patch: { title: "New" },
  });
});

it("rejects an update without a named field", () => {
  invalid(() =>
    McpCalendarRequest.update({ operationId, expectedRevision: 1 }),
  );
  invalid(() =>
    McpCalendarRequest.update({
      operationId,
      expectedRevision: -1,
      title: "x",
    }),
  );
});

it("reads a response", () => {
  expect(
    McpCalendarRequest.respond({ operationId, response: "accepted" }),
  ).toEqual({ operationId, response: "accepted" });
  invalid(() => McpCalendarRequest.respond({ operationId, response: "open" }));
});

it("reads a deletion with and without a confirmation", () => {
  expect(
    McpCalendarRequest.delete({ operationId, expectedRevision: 1 }),
  ).toEqual({
    operationId,
    target: {
      expectedRevision: 1,
      scope: undefined,
      occurrenceStart: undefined,
    },
    isConfirmed: false,
  });
  expect(
    McpCalendarRequest.delete({
      operationId,
      expectedRevision: 1,
      confirmed: true,
    }).isConfirmed,
  ).toBe(true);
  invalid(() => McpCalendarRequest.delete({ operationId }));
});

it("reads the event ID of a path", () => {
  expect(McpCalendarRequest.eventId(" e1 ")).toBe("e1");
  for (const value of [undefined, "  ", "x".repeat(301)])
    expect(() => McpCalendarRequest.eventId(value)).toThrowError(
      expect.objectContaining({ code: "not_found" }),
    );
});

it("accepts only an empty query", () => {
  expect(McpCalendarRequest.empty(new URLSearchParams())).toBeUndefined();
  invalid(() => McpCalendarRequest.empty(new URLSearchParams("a=1")));
});
