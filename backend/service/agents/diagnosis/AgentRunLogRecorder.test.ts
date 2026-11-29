import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { registerRunLogSink } from "@/backend/logging/RunLogSink";

import {
  AgentRunLogRecorder,
  filterRunLogMessage,
} from "./AgentRunLogRecorder";

import type { RunLogRecord } from "@/backend/logging/RunLogSink";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  withLogContext: (_: unknown, work: () => unknown) => work(),
}));
vi.mock("@/backend/logging/RunLogSink", () => ({
  registerRunLogSink: vi.fn(),
}));
vi.mock("@/backend/logging/LogRedaction", () => ({
  redactLogText: (text: string) => text.replaceAll("SECRET", "[x]"),
}));
vi.mock("@/backend/security/AgentTextSafety", () => ({
  redactCredentials: (text: string) => text,
}));

const record = (message: string): RunLogRecord =>
  ({ message, level: "info" }) as unknown as RunLogRecord;

describe("filterRunLogMessage", () => {
  it("keeps a clean message", () => {
    expect(filterRunLogMessage("hello")).toEqual({
      message: "hello",
      isFiltered: false,
    });
  });

  it("redacts and flags", () => {
    expect(filterRunLogMessage("a SECRET")).toEqual({
      message: "a [x]",
      isFiltered: true,
    });
  });

  it("truncates an oversized message", () => {
    const result = filterRunLogMessage("a".repeat(9000));

    expect(result.isFiltered).toBe(true);
    expect(result.message.endsWith("[TRUNCATED]")).toBe(true);
    expect(Buffer.byteLength(result.message)).toBeLessThanOrEqual(8192);
  });
});

describe("AgentRunLogRecorder", () => {
  const unregister = vi.fn();

  interface Setup {
    readonly recorder: AgentRunLogRecorder;
    readonly logs: { readonly append: Mock; readonly prune: Mock };
    readonly failures: { readonly prune: Mock };
    readonly settings: { readonly read: Mock };
  }

  function create(): Setup {
    const logs = {
      append: vi.fn().mockResolvedValue(undefined),
      prune: vi.fn().mockResolvedValue(undefined),
    };
    const failures = { prune: vi.fn().mockResolvedValue(undefined) };
    const settings = {
      read: vi.fn().mockResolvedValue({ logRetentionDays: 2 }),
    };
    const recorder = new AgentRunLogRecorder({
      logs: logs as never,
      failures,
      settings,
    });
    return { recorder, logs, failures, settings };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-10T00:00:00.000Z"));
    vi.mocked(registerRunLogSink).mockReset().mockReturnValue(unregister);
    unregister.mockReset();
    vi.mocked(logCaughtError).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes accepted lines once and not twice", async () => {
    const { recorder, logs } = create();

    recorder.accept(record("one SECRET"));
    await recorder.flush();
    await recorder.flush();

    expect(logs.append).toHaveBeenCalledOnce();
    expect(logs.append.mock.calls[0]?.[0]).toEqual([
      { level: "info", message: "one [x]", isFiltered: true },
    ]);
  });

  it("drops lines beyond the buffer", async () => {
    const { recorder, logs } = create();

    for (let index = 0; index < 5_001; index += 1) recorder.accept(record("x"));
    await recorder.flush();

    expect(logs.append.mock.calls[0]?.[0]).toHaveLength(5_000);
  });

  it("logs a failed write and keeps going", async () => {
    const { recorder, logs } = create();
    logs.append.mockRejectedValueOnce(new Error("down"));

    recorder.accept(record("a"));
    await recorder.flush();
    recorder.accept(record("b"));
    await recorder.flush();

    expect(logCaughtError).toHaveBeenCalledOnce();
    expect(logs.append).toHaveBeenCalledTimes(2);
  });

  it("prunes lines and failures past the retention time", async () => {
    const { recorder, logs, failures } = create();

    await recorder.prune();

    const cutoff = "2024-01-08T00:00:00.000Z";
    expect(logs.prune).toHaveBeenCalledWith(cutoff);
    expect(failures.prune).toHaveBeenCalledWith(cutoff);
  });

  it("logs a failed prune", async () => {
    const { recorder, settings } = create();
    settings.read.mockRejectedValue(new Error("down"));

    await recorder.prune();

    expect(logCaughtError).toHaveBeenCalledOnce();
  });

  it("starts once, flushes and prunes on timers, and stops", async () => {
    const { recorder, logs } = create();

    recorder.start();
    recorder.start();
    expect(registerRunLogSink).toHaveBeenCalledOnce();
    const sink = vi.mocked(registerRunLogSink).mock.calls[0]?.[0];
    sink?.(record("tick"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(logs.append).toHaveBeenCalledOnce();

    const prunes = logs.prune.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    expect(logs.prune.mock.calls.length).toBeGreaterThan(prunes);

    sink?.(record("last"));
    await recorder.stop();
    expect(unregister).toHaveBeenCalledOnce();
    expect(logs.append).toHaveBeenCalledTimes(2);
  });

  it("stops without having started", async () => {
    const { recorder } = create();

    await expect(recorder.stop()).resolves.toBeUndefined();
  });
});
