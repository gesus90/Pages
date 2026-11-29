import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { parseRunnerMessage } from "./RunnerMessageIntake";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

describe("parseRunnerMessage", () => {
  beforeEach(() => {
    vi.mocked(logEvent).mockClear();
  });

  it("logs each schema issue without the rejected input and rethrows", () => {
    expect(() =>
      parseRunnerMessage("connection", { secret: "hidden" }),
    ).toThrow();
    expect(logEvent).toHaveBeenCalled();
    for (const [entry] of vi.mocked(logEvent).mock.calls) {
      expect(entry.event).toBe("runner.protocol.schema_rejected");
      expect(entry.metadata).toMatchObject({ connectionId: "connection" });
      expect(JSON.stringify(entry)).not.toContain("hidden");
    }
  });

  it("returns a valid message without logging", () => {
    const input = {
      version: 1,
      type: "heartbeat",
      sessionId: randomUUID(),
    };
    expect(parseRunnerMessage("connection", input)).toEqual(input);
    expect(logEvent).not.toHaveBeenCalled();
  });
});
