import { describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import {
  acquireAcpRequest,
  acpCanAdmit,
  admitAcpWaiting,
  deferAcpRequest,
  markAcpStorageFailed,
} from "./AcpResourceAdmission";
import {
  acpOptions,
  acpRecord,
  waitingRequest,
} from "./AcpAdmissionGroupTestFixture";

import type {
  AcpAcquisitionContext,
  AcpAdmissionController,
} from "./AcpResourceAdmission";
import type { AcpResourceRecord } from "@/definition/AcpResource";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function controllerOf(
  overrides: Partial<AcpAdmissionController> = {},
): AcpAdmissionController {
  return {
    isReady: () => true,
    isClosing: () => false,
    problem: () => null,
    options: () => acpOptions({ memoryAwareScheduling: false }),
    availableMemory: () => null,
    active: new Map<string, AcpResourceRecord>(),
    waiting: [],
    memory: () => Promise.resolve(null),
    refreshOptions: vi.fn(() => Promise.resolve()),
    recheckBlockingLeases: vi.fn(() => Promise.resolve()),
    reclaimIdle: vi.fn(() => true),
    isPaused: () => false,
    cap: () => 1,
    probeMemory: vi.fn(() => Promise.resolve()),
    reserve: vi.fn(() => Promise.resolve(true)),
    defer: vi.fn(),
    storageFailed: vi.fn(),
    ...overrides,
  };
}

describe("acpCanAdmit", () => {
  it("requires readiness, no shutdown, no problem and spare capacity", () => {
    expect(acpCanAdmit(controllerOf())).toBe(true);
    expect(acpCanAdmit(controllerOf({ isReady: () => false }))).toBe(false);
    expect(acpCanAdmit(controllerOf({ isClosing: () => true }))).toBe(false);
    expect(acpCanAdmit(controllerOf({ problem: () => "storage" }))).toBe(false);
    expect(acpCanAdmit(controllerOf({ cap: () => 0 }))).toBe(false);
  });
});

describe("admitAcpWaiting", () => {
  it("admits the first request", async () => {
    const controller = controllerOf();
    const request = waitingRequest("a");
    controller.waiting.push(request);
    await admitAcpWaiting(controller);
    expect(request.resolve).toHaveBeenCalledOnce();
    expect(controller.active.get("a")?.lifecycle).toBe("reserved");
  });

  it("returns for an empty queue", async () => {
    const controller = controllerOf();
    await admitAcpWaiting(controller);
    expect(controller.probeMemory).not.toHaveBeenCalled();
  });

  it("reclaims an idle session when full, and tolerates its absence", async () => {
    const full = controllerOf({ cap: () => 0 });
    full.waiting.push(waitingRequest("a"));
    await admitAcpWaiting(full);
    expect(full.reclaimIdle).toHaveBeenCalledOnce();
    const noReclaim = controllerOf({ cap: () => 0, reclaimIdle: undefined });
    noReclaim.waiting.push(waitingRequest("a"));
    await expect(admitAcpWaiting(noReclaim)).resolves.toBeUndefined();
    const paused = controllerOf({ cap: () => 0, isPaused: () => true });
    paused.waiting.push(waitingRequest("a"));
    await admitAcpWaiting(paused);
    expect(paused.reclaimIdle).not.toHaveBeenCalled();
    const notReady = controllerOf({ isReady: () => false });
    notReady.waiting.push(waitingRequest("a"));
    await admitAcpWaiting(notReady);
    expect(notReady.reclaimIdle).not.toHaveBeenCalled();
    const roomy = controllerOf({ problem: () => "storage" });
    roomy.waiting.push(waitingRequest("a"));
    await admitAcpWaiting(roomy);
    expect(roomy.reclaimIdle).not.toHaveBeenCalled();
  });

  it("stops when admission closes during the probe", async () => {
    let open = true;
    const controller = controllerOf({
      isClosing: () => !open,
      probeMemory: vi.fn(() => {
        open = false;
        return Promise.resolve();
      }),
    });
    controller.waiting.push(waitingRequest("a"));
    await admitAcpWaiting(controller);
    expect(controller.reserve).not.toHaveBeenCalled();
  });

  it("stops when memory is too low", async () => {
    const controller = controllerOf({
      options: () => acpOptions(),
      availableMemory: () => 10,
    });
    controller.waiting.push(waitingRequest("a"));
    await admitAcpWaiting(controller);
    expect(controller.reserve).not.toHaveBeenCalled();
  });
});

describe("admitAcpWaiting memory and deferral", () => {
  it("skips aborted and departed requests", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const controller = controllerOf();
    const first = waitingRequest("a", aborted.signal);
    const second = waitingRequest("b");
    controller.waiting.push(first, second);
    let probes = 0;
    controller.probeMemory = vi.fn(() => {
      probes += 1;
      if (probes === 1) controller.waiting.splice(0, 1);
      return Promise.resolve();
    });
    await admitAcpWaiting(controller);
    expect(second.resolve).toHaveBeenCalledOnce();
  });

  it("skips a request paused during the probe", async () => {
    let paused = false;
    const controller = controllerOf({ isPaused: () => paused });
    const request = waitingRequest("a");
    controller.waiting.push(request);
    controller.probeMemory = vi.fn(() => {
      paused = true;
      return Promise.resolve();
    });
    await admitAcpWaiting(controller);
    expect(request.resolve).not.toHaveBeenCalled();
  });

  it("defers when the reservation is refused", async () => {
    const controller = controllerOf({
      reserve: vi.fn(() => Promise.resolve(false)),
    });
    const request = waitingRequest("a");
    controller.waiting.push(request);
    await admitAcpWaiting(controller);
    expect(controller.defer).toHaveBeenCalledWith(request);
  });

  it("rejects when persistence fails", async () => {
    const controller = controllerOf({
      reserve: vi.fn(() => Promise.reject(new Error("db"))),
    });
    const request = waitingRequest("a");
    controller.waiting.push(request);
    await admitAcpWaiting(controller);
    expect(controller.storageFailed).toHaveBeenCalledOnce();
    expect(request.reject).toHaveBeenCalledOnce();
  });
});

describe("acquireAcpRequest", () => {
  function contextOf(isClosing = false): AcpAcquisitionContext {
    return {
      isClosing: () => isClosing,
      active: new Map<string, AcpResourceRecord>(),
      waiting: [],
      wake: vi.fn(),
    };
  }
  const owner = waitingRequest("a").owner;

  it("refuses an aborted signal or a closing scheduler", async () => {
    await expect(
      acquireAcpRequest(contextOf(), owner, AbortSignal.abort()),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
    await expect(
      acquireAcpRequest(contextOf(true), owner, new AbortController().signal),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  });

  it("refuses an instance that is active or waiting", async () => {
    const active = contextOf();
    active.active.set("a", acpRecord("a"));
    await expect(
      acquireAcpRequest(active, owner, new AbortController().signal),
    ).rejects.toThrow("ACP instance already reserved");
    const waiting = contextOf();
    waiting.waiting.push(waitingRequest("a"));
    await expect(
      acquireAcpRequest(waiting, owner, new AbortController().signal),
    ).rejects.toThrow("ACP instance already reserved");
  });

  it("enqueues a fresh instance and wakes the scheduler", async () => {
    const context = contextOf();
    const pending = acquireAcpRequest(
      context,
      owner,
      new AbortController().signal,
      1000,
    );
    expect(context.wake).toHaveBeenCalledOnce();
    context.waiting[0]?.resolve();
    await expect(pending).resolves.toBeUndefined();
  });
});

describe("deferAcpRequest", () => {
  it("requeues at the head and watches the abort", () => {
    const active = new Map([["a", acpRecord("a")]]);
    const other = waitingRequest("b");
    const waiting = [other];
    const request = waitingRequest("a");
    deferAcpRequest(active, waiting, request);
    expect(waiting[0]).toBe(request);
    expect(active.size).toBe(0);
  });

  it("rejects an aborted request", () => {
    const active = new Map<string, AcpResourceRecord>();
    const waiting: ReturnType<typeof waitingRequest>[] = [];
    const request = waitingRequest("a", AbortSignal.abort());
    deferAcpRequest(active, waiting, request);
    expect(waiting).toHaveLength(0);
    expect(request.reject).toHaveBeenCalledWith(
      expect.any(AgentPlanCancelledError),
    );
  });
});

describe("markAcpStorageFailed", () => {
  it("marks the problem and keeps the lease as cleanup failed", () => {
    const active = new Map<string, AcpResourceRecord>();
    const markProblem = vi.fn();
    markAcpStorageFailed(active, acpRecord("a"), new Error("x"), markProblem);
    expect(markProblem).toHaveBeenCalledOnce();
    expect(active.get("a")?.state).toBe("cleanup_failed");
  });
});
