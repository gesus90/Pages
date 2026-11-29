import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import {
  AcpAdmissionTimeoutError,
  enqueueAcpRequest,
} from "./AcpAdmissionRequest";
import { acpOwner } from "./AcpAdmissionGroupTestFixture";

import type { WaitingRequest } from "./AcpAdmissionRequest";

describe("enqueueAcpRequest", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("queues, wakes and resolves once admitted", async () => {
    const waiting: WaitingRequest[] = [];
    const wake = vi.fn();
    const controller = new AbortController();
    const pending = enqueueAcpRequest(
      { waiting, wake },
      acpOwner("a"),
      controller.signal,
      1000,
    );
    expect(waiting).toHaveLength(1);
    expect(wake).toHaveBeenCalledOnce();
    waiting[0]?.resolve();
    await expect(pending).resolves.toBeUndefined();
  });

  it("rejects through the request and clears the deadline", async () => {
    const waiting: WaitingRequest[] = [];
    const pending = enqueueAcpRequest(
      { waiting, wake: vi.fn() },
      acpOwner("a"),
      new AbortController().signal,
      1000,
    );
    waiting[0]?.reject(new Error("boom"));
    await expect(pending).rejects.toThrow("boom");
  });

  it("leaves the queue with a cancellation on abort", async () => {
    const waiting: WaitingRequest[] = [];
    const wake = vi.fn();
    const controller = new AbortController();
    const pending = enqueueAcpRequest(
      { waiting, wake },
      acpOwner("a"),
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(AgentPlanCancelledError);
    expect(waiting).toHaveLength(0);
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("cancels at once for an already aborted signal", async () => {
    const waiting: WaitingRequest[] = [];
    const pending = enqueueAcpRequest(
      { waiting, wake: vi.fn() },
      acpOwner("a"),
      AbortSignal.abort(),
    );
    await expect(pending).rejects.toBeInstanceOf(AgentPlanCancelledError);
    expect(waiting).toHaveLength(0);
  });

  it("times out after the deadline", async () => {
    const waiting: WaitingRequest[] = [];
    const pending = enqueueAcpRequest(
      { waiting, wake: vi.fn() },
      acpOwner("a"),
      new AbortController().signal,
      50,
    );
    const assertion = expect(pending).rejects.toBeInstanceOf(
      AcpAdmissionTimeoutError,
    );
    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    expect(waiting).toHaveLength(0);
  });

  it("ignores a leave for a request that is no longer queued", async () => {
    const waiting: WaitingRequest[] = [];
    const wake = vi.fn();
    const pending = enqueueAcpRequest(
      { waiting, wake },
      acpOwner("a"),
      new AbortController().signal,
    );
    const request = waiting.splice(0, 1)[0];
    request?.abort();
    expect(wake).toHaveBeenCalledOnce();
    request?.resolve();
    await pending;
  });

  it("names its timeout error", () => {
    expect(new AcpAdmissionTimeoutError().name).toBe(
      "AcpAdmissionTimeoutError",
    );
  });
});
