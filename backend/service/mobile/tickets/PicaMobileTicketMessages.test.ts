import { describe, expect, it } from "vitest";

import {
  encodePicaMobileTicket,
  isPicaMobileTicketMessage,
  parsePicaMobileTicketPayload,
} from "./PicaMobileTicketMessages";

describe("PicaMobileTicketMessages", () => {
  it("recognizes only ticket_get", () => {
    expect(isPicaMobileTicketMessage({ type: "ticket_get" })).toBe(true);
    expect(isPicaMobileTicketMessage({ type: "ping" })).toBe(false);
  });

  it("leaves another extension to its own parser", () => {
    expect(parsePicaMobileTicketPayload("ping", "r1", {})).toBeNull();
  });

  it("accepts a ticket key and keeps the request identifier", () => {
    expect(
      parsePicaMobileTicketPayload("ticket_get", "r1", { key: "TICKET-12" }),
    ).toEqual({
      ok: true,
      message: {
        type: "ticket_get",
        payload: { key: "TICKET-12" },
        requestId: "r1",
      },
    });
  });

  it("rejects a missing, empty or overlong key", () => {
    for (const payload of [{}, { key: "" }, { key: "k".repeat(201) }]) {
      expect(parsePicaMobileTicketPayload("ticket_get", "r2", payload)).toEqual(
        {
          ok: false,
          rejection: {
            code: "invalid_message",
            message:
              'The payload of "ticket_get" needs a "key" of 1 to 200 characters.',
            requestId: "r2",
          },
        },
      );
    }
  });

  it("encodes the ticket frame under the request identifier", () => {
    const frame = JSON.parse(
      encodePicaMobileTicket("r3", { access: "gone" }),
    ) as unknown;

    expect(frame).toEqual({
      version: 1,
      type: "ticket",
      requestId: "r3",
      payload: { access: "gone" },
    });
  });
});
