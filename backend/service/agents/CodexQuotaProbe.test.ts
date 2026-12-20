import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { CodexQuotaProbe } from "./CodexQuotaProbe";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const connection = {
  id: "c1",
  cliLoggedInAt: "rev-1",
} as unknown as AgentConnectionRecord;

interface Fixture {
  readonly probe: CodexQuotaProbe;
  readonly readCodexUsage: Mock;
  readonly record: Mock;
  readonly replaceReading: Mock;
  readonly reading: { windows: unknown[] };
}

function fixture(clock?: () => Date): Fixture {
  const reading = { windows: [{ kind: "primary" }] };
  const readCodexUsage = vi.fn(async () => reading);
  const record = vi.fn(async () => {});
  const replaceReading = vi.fn(async () => {});
  const probe = new CodexQuotaProbe({
    reader: { readCodexUsage },
    repository: { replaceReading },
    measurements: { record },
    clock,
  } as unknown as never);
  return { probe, readCodexUsage, record, replaceReading, reading };
}

describe("CodexQuotaProbe", () => {
  it("records and stores the reading", async () => {
    const { probe, record, replaceReading, reading } = fixture(
      () => new Date("2026-01-01T00:00:00.000Z"),
    );
    await expect(probe.refresh(connection)).resolves.toEqual({
      status: "read",
    });
    const at = "2026-01-01T00:00:00.000Z";
    expect(record).toHaveBeenCalledWith({
      connectionId: "c1",
      credentialRevision: "rev-1",
      at,
      reading: { provider: "codex_cli", windows: reading.windows },
    });
    expect(replaceReading).toHaveBeenCalledWith("c1", reading, at);
    expect(probe.latestFailure("c1")).toBeNull();
  });

  it("queries anew after a reset credit changed the quota", async () => {
    const { probe, readCodexUsage } = fixture();
    await probe.refresh(connection);
    await expect(probe.refreshAnew(connection)).resolves.toEqual({
      status: "read",
    });
    expect(readCodexUsage).toHaveBeenCalledTimes(2);
  });

  it("reports a failed query using the system clock", async () => {
    const { probe, readCodexUsage } = fixture();
    await probe.refresh(connection);
    readCodexUsage.mockRejectedValueOnce(new Error("x"));
    const other: AgentConnectionRecord = { ...connection, id: "c2" };
    await expect(probe.refresh(other)).resolves.toMatchObject({
      status: "failed",
    });
    expect(probe.latestFailure("c2")).toMatchObject({ status: "failed" });
  });
});
