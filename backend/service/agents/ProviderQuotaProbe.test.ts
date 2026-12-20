import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError } from "@/backend/logging/Logger";

import { ProviderQuotaProbe } from "./ProviderQuotaProbe";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function connection(id: string): AgentConnectionRecord {
  return JSON.parse(JSON.stringify({ id }));
}

function probeWith(
  query: (
    connection: AgentConnectionRecord,
    signal: AbortSignal,
  ) => Promise<void>,
  clock?: () => Date,
): ProviderQuotaProbe {
  return new ProviderQuotaProbe({ query, component: "test", clock });
}

describe("ProviderQuotaProbe outcomes", () => {
  it("reads a connection with a timeout signal", async () => {
    const query = vi.fn().mockResolvedValue(undefined);

    const outcome = await probeWith(query).refresh(connection("a"));

    expect(outcome).toEqual({ status: "read" });
    expect(query.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  });

  it("maps a running session to busy", async () => {
    const probe = probeWith(() =>
      Promise.reject(new AgentError("check_in_progress")),
    );

    expect(await probe.refresh(connection("a"))).toEqual({ status: "busy" });
  });

  it("maps missing sign-ins to signed_out", async () => {
    const probe = probeWith(() =>
      Promise.reject(new AgentError("cli_not_logged_in")),
    );

    expect(await probe.refresh(connection("a"))).toEqual({
      status: "signed_out",
    });
  });

  it("keeps the code of another agent failure and logs it", async () => {
    const probe = probeWith(() =>
      Promise.reject(new AgentError("cli_check_failed")),
    );

    expect(await probe.refresh(connection("a"))).toEqual({
      status: "failed",
      errorCode: "cli_check_failed",
    });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("maps a foreign error to cli_check_failed", async () => {
    const probe = probeWith(() => Promise.reject(new Error("boom")));

    expect(await probe.refresh(connection("a"))).toEqual({
      status: "failed",
      errorCode: "cli_check_failed",
    });
  });
});

describe("ProviderQuotaProbe sharing", () => {
  it("shares a running query and a recent result", async () => {
    let now = 1_000;
    const query = vi.fn().mockResolvedValue(undefined);
    const probe = probeWith(query, () => new Date(now));
    const first = probe.refresh(connection("a"));
    const second = probe.refresh(connection("a"));

    await Promise.all([first, second]);
    now += 5_000;
    await probe.refresh(connection("a"));
    expect(query).toHaveBeenCalledTimes(1);

    now += 10_000;
    await probe.refresh(connection("a"));
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("asks again after a busy answer and reports missed readings", async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new AgentError("check_in_progress"))
      .mockResolvedValue(undefined);
    const probe = probeWith(query);

    expect(probe.latestMissedReading("a")).toBeNull();
    await probe.refresh(connection("a"));
    expect(probe.latestMissedReading("a")).toEqual({ status: "busy" });
    await probe.refresh(connection("a"));
    expect(probe.latestMissedReading("a")).toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("reports a failed reading as missed", async () => {
    const probe = probeWith(() => Promise.reject(new Error("boom")));

    await probe.refresh(connection("a"));

    expect(probe.latestMissedReading("a")).toEqual({
      status: "failed",
      errorCode: "cli_check_failed",
    });
  });
});

describe("ProviderQuotaProbe parallelism", () => {
  it("runs at most three queries at once", async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const query = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
    });
    const probe = probeWith(query);
    const all = ["a", "b", "c", "d"].map((id) => probe.refresh(connection(id)));

    await vi.waitFor(() => expect(releases).toHaveLength(3));
    expect(query).toHaveBeenCalledTimes(3);
    releases[0]?.();
    await vi.waitFor(() => expect(releases).toHaveLength(4));
    releases.forEach((release) => release());
    await Promise.all(all);

    expect(peak).toBe(3);
  });

  it("queries anew after the running query and drops the recent answer", async () => {
    const gate = deferred<void>();
    const query = vi
      .fn()
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValue(undefined);
    const probe = probeWith(query);
    const first = probe.refresh(connection("a"));
    const anew = probe.refreshAnew(connection("a"));
    gate.resolve();
    await first;
    expect(await anew).toEqual({ status: "read" });
    expect(query).toHaveBeenCalledTimes(2);
  });
});
