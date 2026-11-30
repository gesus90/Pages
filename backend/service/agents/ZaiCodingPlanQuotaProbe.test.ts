import { describe, expect, it, vi } from "vitest";

import { ZaiCodingPlanQuotaProbe } from "./ZaiCodingPlanQuotaProbe";

import type { ZaiCodingPlanUsage } from "@/backend/agents/providers/ZaiCodingPlanUsageClient";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const NOW = new Date("2026-06-01T00:00:00.000Z");
const USAGE = {
  plan: "pro",
  windows: [],
  unreadableCount: 0,
} as unknown as ZaiCodingPlanUsage;

function connection(
  id: string,
  loggedInAt: string | null,
): AgentConnectionRecord {
  return { id, cliLoggedInAt: loggedInAt } as unknown as AgentConnectionRecord;
}

function build(clock?: () => Date): {
  probe: ZaiCodingPlanQuotaProbe;
  read: ReturnType<typeof vi.fn>;
  record: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(() => Promise.resolve(USAGE));
  const record = vi.fn(() => Promise.resolve());
  const probe = new ZaiCodingPlanQuotaProbe({
    reader: { readZaiCodingPlanKey: () => Promise.resolve("key") },
    client: { read },
    measurements: { record },
    clock,
  });
  return { probe, read, record };
}

describe("ZaiCodingPlanQuotaProbe", () => {
  it("reads, records and keeps the answer for the same key", async () => {
    const { probe, read, record } = build(() => NOW);
    const stored = connection("c1", "t1");

    await expect(probe.refresh(stored)).resolves.toEqual({ status: "read" });

    expect(read).toHaveBeenCalledWith("key", expect.any(AbortSignal));
    expect(record).toHaveBeenCalledWith({
      connectionId: "c1",
      credentialRevision: "t1",
      at: NOW.toISOString(),
      reading: { provider: "zai_coding_plan", windows: [] },
    });
    expect(probe.latest(stored)).toEqual({
      usage: USAGE,
      reportedAt: NOW.toISOString(),
    });
    expect(probe.latest(connection("c1", "t2"))).toBeNull();
    expect(probe.latest(connection("other", "t1"))).toBeNull();
  });

  it("uses the real clock by default", async () => {
    const { probe } = build();
    const stored = connection("c1", null);

    await probe.refresh(stored);

    expect(probe.latest(stored)?.reportedAt).toMatch(/^\d{4}-/);
  });

  it("reports a failed query and keeps it as the latest failure", async () => {
    const { probe, read } = build(() => NOW);
    read.mockRejectedValueOnce(new Error("down"));

    const outcome = await probe.refresh(connection("c1", "t1"));

    expect(outcome.status).toBe("failed");
    expect(probe.latestFailure("c1")).toEqual(outcome);
    expect(probe.latestFailure("unknown")).toBeNull();
  });

  it("drops the oldest reading beyond the keeping limit", async () => {
    let time = NOW.getTime();
    const { probe } = build(() => new Date((time += 60_000)));
    for (let index = 0; index <= 500; index += 1)
      await probe.refresh(connection(`c${String(index)}`, "t"));

    expect(probe.latest(connection("c0", "t"))).toBeNull();
    expect(probe.latest(connection("c1", "t"))).not.toBeNull();
    expect(probe.latest(connection("c500", "t"))).not.toBeNull();
  });

  it("replaces the reading of a connection read again", async () => {
    let time = NOW.getTime();
    const { probe } = build(() => new Date((time += 600_000)));
    const stored = connection("c1", "t");

    await probe.refresh(stored);
    const first = probe.latest(stored)?.reportedAt;
    await probe.refresh(stored);

    expect(probe.latest(stored)?.reportedAt).not.toBe(first);
  });

  it("keeps every reading when no oldest connection can be named", async () => {
    let time = NOW.getTime();
    const { probe } = build(() => new Date((time += 60_000)));
    for (let index = 0; index < 500; index += 1)
      await probe.refresh(connection(`c${String(index)}`, "t"));
    const keys = vi
      .spyOn(Map.prototype, "keys")
      .mockReturnValueOnce(new Map<string, string>().keys());

    await probe.refresh(connection("extra", "t"));
    keys.mockRestore();

    expect(probe.latest(connection("c0", "t"))).not.toBeNull();
    expect(probe.latest(connection("extra", "t"))).not.toBeNull();
  });
});
