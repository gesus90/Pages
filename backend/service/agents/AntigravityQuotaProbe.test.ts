import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AntigravityQuotaProbe } from "./AntigravityQuotaProbe";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const connection = {
  id: "c1",
  cliLoggedInAt: "rev-1",
} as unknown as AgentConnectionRecord;

interface Fixture {
  readonly probe: AntigravityQuotaProbe;
  readonly readAntigravityUsage: Mock;
  readonly record: Mock;
  readonly replaceReading: Mock;
}

function fixture(clock?: () => Date): Fixture {
  const readAntigravityUsage = vi.fn(async () => [{ name: "g", windows: [] }]);
  const record = vi.fn(async () => {});
  const replaceReading = vi.fn(async () => {});
  const probe = new AntigravityQuotaProbe({
    reader: { readAntigravityUsage },
    repository: { replaceReading },
    measurements: { record },
    clock,
  });
  return { probe, readAntigravityUsage, record, replaceReading };
}

describe("AntigravityQuotaProbe", () => {
  it("reads, records and stores the groups", async () => {
    const { probe, record, replaceReading } = fixture(
      () => new Date("2026-01-01T00:00:00.000Z"),
    );
    await expect(probe.refresh(connection)).resolves.toEqual({
      status: "read",
    });
    expect(record).toHaveBeenCalledWith({
      connectionId: "c1",
      credentialRevision: "rev-1",
      at: "2026-01-01T00:00:00.000Z",
      reading: {
        provider: "antigravity",
        groups: [{ name: "g", windows: [] }],
      },
    });
    expect(replaceReading).toHaveBeenCalledWith(
      "c1",
      [{ name: "g", windows: [] }],
      "2026-01-01T00:00:00.000Z",
    );
    expect(probe.latestMissedReading("c1")).toBeNull();
  });

  it("uses the system clock by default and reports a failure", async () => {
    const { probe, readAntigravityUsage } = fixture();
    readAntigravityUsage.mockRejectedValueOnce(new Error("x"));
    await expect(probe.refresh(connection)).resolves.toEqual({
      status: "failed",
      errorCode: "cli_check_failed",
    });
    expect(probe.latestMissedReading("c1")).toEqual({
      status: "failed",
      errorCode: "cli_check_failed",
    });
  });

  it("reads with the system clock", async () => {
    const { probe, replaceReading } = fixture();
    await probe.refresh(connection);
    expect(replaceReading).toHaveBeenCalledTimes(1);
  });
});
