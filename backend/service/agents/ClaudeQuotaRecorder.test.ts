import { describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { ClaudeQuotaRecorder } from "./ClaudeQuotaRecorder";

import type { ClaudeQuotaSink } from "@/backend/agents/acp/ClaudeAcpQuota";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const AT = "2026-01-01T00:00:00.000Z";

describe("ClaudeQuotaRecorder", () => {
  it("stores windows and plans under the connection", async () => {
    const saveWindow = vi.fn(async () => {});
    const savePlan = vi.fn(async () => {});
    const sink = new ClaudeQuotaRecorder(
      { saveWindow, savePlan },
      () => new Date(AT),
    ).sinkFor("c1");
    const window = { kind: "five_hour" } as unknown as Parameters<
      ClaudeQuotaSink["recordWindow"]
    >[0];
    sink.recordWindow(window);
    sink.recordPlan("max");
    await vi.waitFor(() => expect(savePlan).toHaveBeenCalled());
    expect(saveWindow).toHaveBeenCalledWith("c1", window, AT);
    expect(savePlan).toHaveBeenCalledWith("c1", "max", AT);
  });

  it("logs a failed write and uses the system clock by default", async () => {
    const failure = new Error("db");
    const saveWindow = vi.fn(async () => {
      throw failure;
    });
    const sink = new ClaudeQuotaRecorder({
      saveWindow,
      savePlan: vi.fn(),
    }).sinkFor("c1");
    sink.recordWindow({} as unknown as never);
    await vi.waitFor(() =>
      expect(logCaughtError).toHaveBeenCalledWith(
        "ClaudeQuotaRecorder",
        failure,
      ),
    );
  });
});
