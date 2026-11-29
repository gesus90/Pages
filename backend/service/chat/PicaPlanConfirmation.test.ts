import { afterEach, expect, it, vi } from "vitest";

import {
  PicaPlanConfirmation,
  picaPlanOperationId,
} from "./PicaPlanConfirmation";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { ChatActionRequest } from "./ChatToolExecutor";

const context: RuntimeExecutionContext = {
  userId: "u1",
  sessionId: "s1",
  runId: "r1",
  signal: new AbortController().signal,
  authorize: async () => undefined,
};

function actionOf(parameters: Record<string, unknown>): ChatActionRequest {
  return {
    operation: "plan.delete",
    parameters,
  };
}

const action = actionOf({ id: "p1" });

afterEach(() => {
  vi.useRealTimers();
});

it("builds the same key for the same parameters in any order", () => {
  const left = actionOf({ b: [{ y: 1, x: 2 }], a: 1 });
  const right = actionOf({ a: 1, b: [{ x: 2, y: 1 }] });

  expect(picaPlanOperationId(left, context)).toBe(
    picaPlanOperationId(right, context),
  );
  expect(picaPlanOperationId(left, context, "other")).not.toBe(
    picaPlanOperationId(left, context),
  );
  expect(picaPlanOperationId(actionOf({ a: null }), context)).toHaveLength(64);
});

it("asks first and accepts an explicit consent of a later turn", () => {
  const confirmation = new PicaPlanConfirmation();
  const asking = { id: "t1", message: "delete it", confirmation: null };
  const answer = { id: "t2", message: "Ja, bitte", confirmation: null };

  expect(confirmation.consume(action, context, asking)).toBe(false);
  expect(confirmation.isHeld(action, context)).toBe(true);
  expect(confirmation.consume(action, context, asking)).toBe(false);
  expect(confirmation.consume(action, context, answer)).toBe(true);
  expect(confirmation.hasApproval(action, context, answer)).toBe(true);
  expect(confirmation.consume(action, context, answer)).toBe(true);
  expect(confirmation.isHeld(action, context)).toBe(false);
});

it("does not take a consent for another step or a vague reply", () => {
  const confirmation = new PicaPlanConfirmation();
  const turn = (
    id: string,
    message: string,
  ): { id: string; message: string; confirmation: null } => ({
    id,
    message,
    confirmation: null,
  });

  confirmation.consume(action, context, turn("t1", "x"));

  expect(
    confirmation.consume(actionOf({ id: "p2" }), context, turn("t2", "ja")),
  ).toBe(false);
  expect(confirmation.consume(action, context, turn("t3", "maybe"))).toBe(
    false,
  );
  expect(confirmation.hasApproval(action, context, turn("t3", "ja"))).toBe(
    false,
  );
});

it("falls back to the run id for a turn without id", () => {
  const confirmation = new PicaPlanConfirmation();
  const turn = { message: "yes", confirmation: null };

  expect(confirmation.consume(action, context, turn)).toBe(false);
  expect(confirmation.hasApproval(action, context, turn)).toBe(false);
});

it("grants only the held step", () => {
  const confirmation = new PicaPlanConfirmation();

  expect(confirmation.grant(action, context)).toBe(false);
  confirmation.consume(action, context, {
    id: "t1",
    message: "",
    confirmation: null,
  });
  expect(confirmation.grant(actionOf({ id: "p2" }), context)).toBe(false);
  expect(confirmation.grant(action, context, "t1")).toBe(true);
  expect(
    confirmation.hasApproval(action, context, {
      id: "t1",
      message: "",
      confirmation: null,
    }),
  ).toBe(true);
  confirmation.consume(action, context, {
    id: "t2",
    message: "",
    confirmation: null,
  });
  expect(confirmation.grant(action, context)).toBe(true);
});

it("forgets an expired hold and approval", () => {
  vi.useFakeTimers();
  const confirmation = new PicaPlanConfirmation();
  const asking = { id: "t1", message: "", confirmation: null };
  const answer = { id: "t2", message: "yes", confirmation: null };

  confirmation.consume(action, context, asking);
  confirmation.consume(action, context, answer);
  vi.advanceTimersByTime(600_001);

  expect(confirmation.isHeld(action, context)).toBe(false);
  expect(confirmation.hasApproval(action, context, answer)).toBe(false);
  expect(confirmation.consume(action, context, asking)).toBe(false);
  expect(confirmation.isHeld(action, context)).toBe(true);
  vi.advanceTimersByTime(600_001);
  expect(confirmation.consume(actionOf({ id: "p9" }), context, asking)).toBe(
    false,
  );
});

it("stops holding new steps beyond the capacity", () => {
  const confirmation = new PicaPlanConfirmation();
  const turn = { id: "t1", message: "", confirmation: null };

  for (let index = 0; index < 1000; index += 1)
    confirmation.consume(action, { ...context, sessionId: `s${index}` }, turn);

  expect(
    confirmation.consume(action, { ...context, sessionId: "extra" }, turn),
  ).toBe(false);
  expect(
    confirmation.isHeld(action, {
      ...context,
      sessionId: "extra",
    }),
  ).toBe(false);
  expect(
    confirmation.consume(action, { ...context, sessionId: "s1" }, turn),
  ).toBe(false);
});
