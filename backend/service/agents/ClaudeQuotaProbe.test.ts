import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { ClaudeQuotaProbe } from "./ClaudeQuotaProbe";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const connection = {
  id: "c1",
  cliLoggedInAt: "rev-1",
} as unknown as AgentConnectionRecord;

interface Fixture {
  readonly probe: ClaudeQuotaProbe;
  readonly readClaudeUsage: Mock;
  readonly record: Mock;
  readonly savePlan: Mock;
  readonly replaceWindows: Mock;
}

function fixture(windows: unknown, clock?: () => Date): Fixture {
  const readClaudeUsage = vi.fn(async () => ({ plan: "max", windows }));
  const record = vi.fn(async () => {});
  const savePlan = vi.fn(async () => {});
  const replaceWindows = vi.fn(async () => {});
  const probe = new ClaudeQuotaProbe({
    reader: { readClaudeUsage },
    repository: { savePlan, replaceWindows },
    measurements: { record },
    clock,
  } as unknown as never);
  return { probe, readClaudeUsage, record, savePlan, replaceWindows };
}

describe("ClaudeQuotaProbe", () => {
  it("stores the plan and the windows", async () => {
    const { probe, record, savePlan, replaceWindows } = fixture(
      [{ kind: "five_hour" }],
      () => new Date("2026-01-01T00:00:00.000Z"),
    );
    await expect(probe.refresh(connection)).resolves.toEqual({
      status: "read",
    });
    const at = "2026-01-01T00:00:00.000Z";
    expect(savePlan).toHaveBeenCalledWith("c1", "max", at);
    expect(record).toHaveBeenCalledWith({
      connectionId: "c1",
      credentialRevision: "rev-1",
      at,
      reading: { provider: "claude_code", windows: [{ kind: "five_hour" }] },
    });
    expect(replaceWindows).toHaveBeenCalledWith(
      "c1",
      [{ kind: "five_hour" }],
      at,
    );
    expect(probe.latestFailure("c1")).toBeNull();
  });

  it("stores only the plan when no windows came back", async () => {
    const { probe, record, savePlan, replaceWindows } = fixture(null);
    await probe.refresh(connection);
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(replaceWindows).not.toHaveBeenCalled();
  });

  it("reports a failed query", async () => {
    const { probe, readClaudeUsage } = fixture(null);
    readClaudeUsage.mockRejectedValueOnce(new Error("x"));
    await expect(probe.refresh(connection)).resolves.toMatchObject({
      status: "failed",
    });
    expect(probe.latestFailure("c1")).toMatchObject({ status: "failed" });
  });
});
