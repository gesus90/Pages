import { expect, it } from "vitest";

import { DatabaseUnavailableError } from "@/backend/database/executor/DatabaseExecutorErrors";
import { CalendarError } from "@/backend/error/CalendarError";
import { McpDeviceError } from "@/backend/error/McpDeviceError";

import {
  MCP_CALENDAR_RETRY_AFTER_SECONDS,
  McpCalendarError,
  toMcpCalendarError,
} from "./McpCalendarError";

it("derives the status from the code", () => {
  expect(new McpCalendarError("invalid_request").status).toBe(400);
  expect(new McpCalendarError("invalid_token").status).toBe(401);
  expect(new McpCalendarError("forbidden").status).toBe(403);
  expect(new McpCalendarError("not_found").status).toBe(404);
  expect(new McpCalendarError("conflict").status).toBe(409);
  expect(new McpCalendarError("too_large").status).toBe(413);
  expect(new McpCalendarError("rate_limited").status).toBe(429);
  expect(new McpCalendarError("server_unavailable").status).toBe(503);
});

it("builds the body with the revision of a conflict only", () => {
  expect(new McpCalendarError("not_found").toBody()).toEqual({
    error: "not_found",
  });
  expect(
    new McpCalendarError("conflict", { currentRevision: 4 }).toBody(),
  ).toEqual({ error: "conflict", currentRevision: 4 });
});

it("sets Retry-After for limits and unavailable servers", () => {
  expect(new McpCalendarError("forbidden").headers()).toEqual({});
  expect(
    new McpCalendarError("rate_limited", { retryAfterSeconds: 12 }).headers(),
  ).toEqual({ "Retry-After": "12" });
  expect(new McpCalendarError("server_unavailable").headers()).toEqual({
    "Retry-After": String(MCP_CALENDAR_RETRY_AFTER_SECONDS),
  });
});

it("keeps an interface error as it is", () => {
  const error = new McpCalendarError("forbidden");

  expect(toMcpCalendarError(error)).toBe(error);
});

it("translates calendar errors, dropping the message", () => {
  const conflict = toMcpCalendarError(new CalendarError("conflict", "m", 7));
  const missing = toMcpCalendarError(new CalendarError("not_found", "m", 7));

  expect(conflict?.code).toBe("conflict");
  expect(conflict?.currentRevision).toBe(7);
  expect(missing?.code).toBe("not_found");
  expect(missing?.currentRevision).toBeNull();
  expect(conflict?.message).not.toBe("m");
});

it("translates device errors", () => {
  expect(
    toMcpCalendarError(new McpDeviceError("invalid_token", 401))?.code,
  ).toBe("invalid_token");
  const limited = toMcpCalendarError(new McpDeviceError("slow_down", 429, 9));
  expect(limited?.code).toBe("rate_limited");
  expect(limited?.retryAfterSeconds).toBe(9);
  expect(
    toMcpCalendarError(new McpDeviceError("slow_down", 429))?.retryAfterSeconds,
  ).toBeNull();
  expect(toMcpCalendarError(new McpDeviceError("access_denied"))).toBeNull();
});

it("translates database availability failures", () => {
  const error = toMcpCalendarError(new DatabaseUnavailableError());

  expect(error?.code).toBe("server_unavailable");
  expect(error?.retryAfterSeconds).toBe(10);
});

it("leaves other failures internal", () => {
  expect(toMcpCalendarError(new Error("boom"))).toBeNull();
});
