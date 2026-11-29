import { expect, it } from "vitest";

import {
  isTicketArchiveOperation,
  PicaArchiveConfirmation,
} from "./PicaArchiveConfirmation";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { ChatActionRequest } from "./ChatToolExecutor";

const context: RuntimeExecutionContext = {
  userId: "u1",
  sessionId: "s1",
  runId: "r1",
  signal: new AbortController().signal,
  authorize: async () => undefined,
};

function actionOf(
  operation: string,
  parameters: Record<string, unknown>,
): ChatActionRequest {
  return { operation, parameters };
}

const PREVIEW = { ok: true, result: { confirmationRequired: true } };

function confirmedOf(
  action: ChatActionRequest,
  extra: object = {},
): ChatActionRequest {
  return actionOf(action.operation, {
    ...action.parameters,
    confirmed: true,
    ...extra,
  });
}

it("recognizes the archive operations", () => {
  expect(isTicketArchiveOperation("ticket.archive")).toBe(true);
  expect(isTicketArchiveOperation("ticket.archiveSelection")).toBe(true);
  expect(isTicketArchiveOperation("ticket.restore")).toBe(false);
});

it("does not hold anything that is no open archive preview", () => {
  const archive = new PicaArchiveConfirmation();
  const action = actionOf("ticket.archive", { ticketId: "t" });

  expect(
    archive.holdPreview(actionOf("ticket.restore", {}), context, PREVIEW),
  ).toBeNull();
  expect(archive.holdPreview(confirmedOf(action), context, PREVIEW)).toBeNull();
  expect(
    archive.holdPreview(action, context, { ok: false, result: PREVIEW.result }),
  ).toBeNull();
  expect(
    archive.holdPreview(action, context, { ok: true, result: "text" }),
  ).toBeNull();
  expect(
    archive.holdPreview(action, context, { ok: true, result: null }),
  ).toBeNull();
  expect(
    archive.holdPreview(action, context, { ok: true, result: {} }),
  ).toBeNull();
  expect(
    archive.holdPreview(action, context, {
      ok: true,
      result: { confirmationRequired: false },
    }),
  ).toBeNull();
});

it("holds a ticket preview and asks once for the confirmed call", () => {
  const archive = new PicaArchiveConfirmation();
  const action = actionOf("ticket.archive", { ticketId: "t" });

  const held = archive.holdPreview(action, context, PREVIEW);
  expect(held).toMatchObject({
    ok: false,
    error: "CONFIRMATION_REQUIRED",
    result: {
      tool: "ticket.archive",
      parameters: { ticketId: "t", confirmed: true, children: "include" },
    },
  });
  expect(archive.holdPreview(action, context, PREVIEW)).toMatchObject({
    error: "CONFIRMATION_REQUIRED",
  });

  const confirmed = confirmedOf(action, { children: "include" });
  const settle = archive.claimQuestion(confirmed, context);
  expect(archive.claimQuestion(confirmed, context)).toBeNull();
  expect(archive.holdPreview(action, context, PREVIEW)).toEqual({
    ok: false,
    error: "CONFIRMATION_ALREADY_ASKED",
  });
  expect(settle?.(true)).toBe(true);
  expect(archive.guardExecution(confirmed, context)).toBeNull();
  expect(archive.guardExecution(confirmed, context)).toMatchObject({
    error: "CONFIRMATION_CLOSED",
  });
});

it("keeps the given children choice and the selection token", () => {
  const archive = new PicaArchiveConfirmation();
  const keep = actionOf("ticket.archive", { ticketId: "t", children: "keep" });
  const selection = actionOf("ticket.archiveSelection", { ticketIds: ["a"] });

  expect(archive.holdPreview(keep, context, PREVIEW)).toMatchObject({
    result: { parameters: { children: "keep" } },
  });
  expect(
    archive.holdPreview(selection, context, {
      ok: true,
      result: { confirmationRequired: true, selectionToken: "tok" },
    }),
  ).toMatchObject({
    result: { parameters: { selectionToken: "tok", confirmed: true } },
  });
});

it("closes a refused question and refuses an unasked execution", () => {
  const archive = new PicaArchiveConfirmation();
  const action = actionOf("ticket.archive", { ticketId: "t" });
  archive.holdPreview(action, context, PREVIEW);
  const confirmed = confirmedOf(action, { children: "include" });

  expect(archive.guardExecution(confirmed, context)).toMatchObject({
    error: "CONFIRMATION_REQUIRED",
  });
  const settle = archive.claimQuestion(confirmed, context);
  expect(settle?.(false)).toBe(false);
  expect(archive.guardExecution(confirmed, context)).toMatchObject({
    error: "CONFIRMATION_CLOSED",
  });
});
