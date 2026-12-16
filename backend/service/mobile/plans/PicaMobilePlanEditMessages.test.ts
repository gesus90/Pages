import { describe, expect, it } from "vitest";

import {
  encodePicaMobilePlanEdit,
  isPicaMobilePlanEditMessage,
  parsePicaMobilePlanEditPayload,
} from "./PicaMobilePlanEditMessages";

import type { PicaMobilePlanEditAnswer } from "@/definition/PicaMobilePlanEdit";

describe("isPicaMobilePlanEditMessage", () => {
  it("tells the requests of the plan editing from others", () => {
    for (const type of [
      "plan_edit_get",
      "plan_ticket_search",
      "plan_stack_save",
      "plan_start",
    ])
      expect(isPicaMobilePlanEditMessage({ type })).toBe(true);
    expect(isPicaMobilePlanEditMessage({ type: "plan_get" })).toBe(false);
  });
});

describe("parsePicaMobilePlanEditPayload", () => {
  it("leaves other types to their own reader", () => {
    expect(parsePicaMobilePlanEditPayload("plan_get", "r", {})).toBeNull();
  });

  it("reads a valid request", () => {
    expect(
      parsePicaMobilePlanEditPayload("plan_edit_get", "r", { planId: "p" }),
    ).toEqual({
      ok: true,
      message: {
        type: "plan_edit_get",
        payload: { planId: "p" },
        requestId: "r",
      },
    });
  });

  it("refuses an unknown field as an invalid message", () => {
    expect(
      parsePicaMobilePlanEditPayload("plan_edit_get", "r", {
        planId: "p",
        extra: 1,
      }),
    ).toEqual({
      ok: false,
      rejection: {
        code: "invalid_message",
        message: 'The payload of "plan_edit_get" is invalid.',
        requestId: "r",
      },
    });
  });
});

describe("encodePicaMobilePlanEdit", () => {
  it("wraps the answer in the envelope of the request", () => {
    const answer = {
      type: "plan_started",
      payload: {
        planId: "p",
        runId: "run",
        status: "running",
        planRevision: 1,
      },
    } satisfies PicaMobilePlanEditAnswer;

    expect(JSON.parse(encodePicaMobilePlanEdit("r", answer))).toEqual({
      version: 1,
      requestId: "r",
      ...answer,
    });
  });
});
