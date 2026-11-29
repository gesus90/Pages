import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { AcpAdmissionPump } from "./AcpAdmissionPump";
import { acpRecord, waitingRequest } from "./AcpAdmissionGroupTestFixture";

import type { AcpAdmissionHost } from "./AcpAdmissionPump";
import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { WaitingRequest } from "./AcpAdmissionRequest";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<void>) =>
    work(),
}));

function hostOf(overrides: Partial<AcpAdmissionHost> = {}): AcpAdmissionHost {
  const active = new Map<string, AcpResourceRecord>();
  return {
    active,
    waiting: [],
    isClosing: () => false,
    isReady: () => true,
    canAdmit: () => active.size < 1,
    capacity: () => 1,
    isPaused: () => false,
    refreshOptions: vi.fn(() => Promise.resolve()),
    recheckBlockingLeases: vi.fn(() => Promise.resolve()),
    reclaimIdleSession: vi.fn(),
    probeMemory: vi.fn(() => Promise.resolve()),
    memoryBlocksAdmission: () => false,
    reserve: vi.fn(() => Promise.resolve(true)),
    storageFailed: vi.fn(),
    markStorageProblem: vi.fn(),
    publishWaiting: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe("AcpAdmissionPump", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("admits the first waiting request and publishes", async () => {
    const host = hostOf();
    const request = waitingRequest("a");
    host.waiting.push(request, waitingRequest("b"));
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(request.resolve).toHaveBeenCalledOnce();
    expect(host.active.get("a")?.state).toBe("starting");
    expect(host.publishWaiting).toHaveBeenCalledOnce();
    pump.cancelTimer();
  });

  it("does nothing when the scheduler closes", () => {
    const host = hostOf({ isClosing: () => true });
    new AcpAdmissionPump(host).wake();
    expect(host.refreshOptions).not.toHaveBeenCalled();
  });

  it("retries after a second when requests remain", async () => {
    const host = hostOf({ memoryBlocksAdmission: () => true });
    host.waiting.push(waitingRequest("a"));
    new AcpAdmissionPump(host).wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.refreshOptions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.refreshOptions).toHaveBeenCalledTimes(2);
  });

  it("runs another pass at once after a wake during a pass", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = hostOf({
      refreshOptions: vi.fn().mockReturnValueOnce(gate),
      memoryBlocksAdmission: () => true,
    });
    host.waiting.push(waitingRequest("a"));
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    pump.wake();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.refreshOptions).toHaveBeenCalledTimes(2);
    pump.cancelTimer();
  });

  it("marks a storage problem when a pass fails and stops with an empty queue", async () => {
    const host = hostOf({
      refreshOptions: vi.fn(() => Promise.reject(new Error("x"))),
    });
    new AcpAdmissionPump(host).wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.markStorageProblem).toHaveBeenCalledOnce();
    expect(host.publishWaiting).toHaveBeenCalledOnce();
  });

  it("does not retry once closing", async () => {
    let closing = false;
    const host = hostOf({
      isClosing: () => closing,
      refreshOptions: vi.fn(() => {
        closing = true;
        return Promise.resolve();
      }),
    });
    host.waiting.push(waitingRequest("a"));
    new AcpAdmissionPump(host).wake();
    await vi.advanceTimersByTimeAsync(2000);
    expect(host.refreshOptions).toHaveBeenCalledOnce();
  });
});

describe("AcpAdmissionPump reclaiming", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reclaims an idle session only for a full scheduler with an unpaused waiter", async () => {
    const host = hostOf({ canAdmit: () => false });
    host.active.set("x", acpRecord("x"));
    host.waiting.push(waitingRequest("a"));
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.reclaimIdleSession).toHaveBeenCalledOnce();
    pump.cancelTimer();
  });

  it("does not reclaim when paused, not ready or not full", async () => {
    const paused = hostOf({ canAdmit: () => false, isPaused: () => true });
    paused.active.set("x", acpRecord("x"));
    paused.waiting.push(waitingRequest("a"));
    const notReady = hostOf({ canAdmit: () => false, isReady: () => false });
    notReady.active.set("x", acpRecord("x"));
    notReady.waiting.push(waitingRequest("a"));
    const roomy = hostOf({ canAdmit: () => false, capacity: () => 5 });
    roomy.waiting.push(waitingRequest("a"));
    for (const host of [paused, notReady, roomy]) {
      const pump = new AcpAdmissionPump(host);
      pump.wake();
      await vi.advanceTimersByTimeAsync(0);
      pump.cancelTimer();
      expect(host.reclaimIdleSession).not.toHaveBeenCalled();
    }
  });

  it("stops when only paused requests wait", async () => {
    const host = hostOf({ isPaused: () => true });
    host.waiting.push(waitingRequest("a"));
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.probeMemory).not.toHaveBeenCalled();
    pump.cancelTimer();
  });

  it("stops when admission closes during the memory probe", async () => {
    let open = true;
    const host = hostOf({
      canAdmit: () => open,
      probeMemory: vi.fn(() => {
        open = false;
        return Promise.resolve();
      }),
    });
    host.waiting.push(waitingRequest("a"));
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.reserve).not.toHaveBeenCalled();
    pump.cancelTimer();
  });
});

describe("AcpAdmissionPump admission", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips an aborted request and serves the next", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const host = hostOf();
    const first = waitingRequest("a", aborted.signal);
    const second = waitingRequest("b");
    host.waiting.push(first, second);
    const pump = new AcpAdmissionPump(host);
    let probes = 0;
    host.probeMemory = vi.fn(() => {
      probes += 1;
      if (probes === 1) host.waiting.splice(0, 1);
      return Promise.resolve();
    });
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.resolve).not.toHaveBeenCalled();
    expect(second.resolve).toHaveBeenCalledOnce();
  });

  it("skips a request that was paused or left during the probe", async () => {
    let pausedNow = false;
    const host = hostOf({ isPaused: () => pausedNow });
    const request = waitingRequest("a");
    host.waiting.push(request);
    host.probeMemory = vi.fn(() => {
      pausedNow = true;
      return Promise.resolve();
    });
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(request.resolve).not.toHaveBeenCalled();
    pump.cancelTimer();
  });

  it("defers a request whose reservation was refused", async () => {
    const host = hostOf({ reserve: vi.fn(() => Promise.resolve(false)) });
    const request = waitingRequest("a");
    host.waiting.push(request);
    const addSpy = vi.spyOn(request.signal, "addEventListener");
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.waiting).toContain(request);
    expect(host.active.has("a")).toBe(false);
    expect(addSpy).toHaveBeenCalledWith("abort", request.abort, {
      once: true,
    });
    pump.cancelTimer();
  });

  it("rejects a refused reservation whose request was aborted meanwhile", async () => {
    const controller = new AbortController();
    const request: WaitingRequest = waitingRequest("a", controller.signal);
    const host = hostOf({
      reserve: vi.fn(() => {
        controller.abort();
        return Promise.resolve(false);
      }),
    });
    host.waiting.push(request);
    new AcpAdmissionPump(host).wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(request.reject).toHaveBeenCalledWith(
      expect.any(AgentPlanCancelledError),
    );
  });

  it("reports a failed durable reservation", async () => {
    const host = hostOf({
      reserve: vi.fn(() => Promise.reject(new Error("db"))),
    });
    const request = waitingRequest("a");
    host.waiting.push(request);
    const pump = new AcpAdmissionPump(host);
    pump.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.storageFailed).toHaveBeenCalledOnce();
    expect(request.reject).toHaveBeenCalledWith(
      new Error("ACP reservation could not be persisted"),
    );
    pump.cancelTimer();
  });
});
