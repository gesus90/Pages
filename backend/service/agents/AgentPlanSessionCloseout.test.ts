import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocalControlCommandError } from "@/backend/agents/local/LocalControlFailure";
import { AcpCleanupUnconfirmedError } from "@/backend/error/AcpCleanupUnconfirmedError";
import { AgentError } from "@/backend/error/AgentErrors";
import { logEvent } from "@/backend/logging/Logger";

import {
  closePlanSession,
  finishStartedPlanSession,
  planSessionCloseoutFailure,
} from "./AgentPlanSessionCloseout";
import { hasEndedLeaseProcesses } from "./resources/AcpLeaseProcesses";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));
vi.mock("./resources/AcpLeaseProcesses", () => ({
  hasEndedLeaseProcesses: vi.fn(),
}));

const closed = {
  isConfirmed: true,
  exit: { code: 0, signal: null },
  endedAt: "t",
  leftovers: 0,
};

function sessionFailing(error: unknown): PlanSession {
  return double({ close: vi.fn(async () => Promise.reject(error)) });
}

function recordOf(overrides: object = {}): AgentPlanSessionRecord {
  return double({
    instanceId: "i",
    namespace: "ns",
    exit: { code: 0, signal: null },
    acceptance: { verdict: "accepted" },
    effective: {},
    ...overrides,
  });
}

beforeEach(() => {
  vi.mocked(hasEndedLeaseProcesses).mockReset();
  vi.mocked(logEvent).mockReset();
});

describe("closePlanSession", () => {
  it("returns a native closeout", async () => {
    const session = double({ close: vi.fn(async () => closed) });
    expect(await closePlanSession(session, null)).toEqual({
      closed,
      hasRecovered: false,
    });
  });

  it.each([
    [new Error("plain")],
    [new AgentError("plan_closeout_failed")],
    [new AgentError("plan_local_owner_unverified")],
  ])("rethrows an unreconcilable error", async (error) => {
    const record = recordOf({ acceptance: { verdict: "rejected" } });
    await expect(closePlanSession(sessionFailing(error), record)).rejects.toBe(
      error,
    );
  });

  it("recovers a control failure with proven end", async () => {
    vi.mocked(hasEndedLeaseProcesses).mockResolvedValue(true);
    const result = await closePlanSession(
      sessionFailing(new LocalControlCommandError("stale_attachment")),
      recordOf(),
    );
    expect(result.hasRecovered).toBe(true);
    expect(result.closed).toMatchObject({
      leftovers: 0,
      isConfirmed: true,
      containment: "pid_namespace",
      exit: { code: 0, signal: null },
    });
    expect(vi.mocked(logEvent).mock.calls[0][0].metadata).toMatchObject({
      reason: "stale_attachment",
      isConfirmed: true,
    });
  });

  it("recovers accepted work with lost owner proof", async () => {
    vi.mocked(hasEndedLeaseProcesses).mockResolvedValue(true);
    const result = await closePlanSession(
      sessionFailing(new AgentError("plan_local_owner_unverified")),
      recordOf({ exit: undefined, effective: { execution: "yolo" } }),
    );
    expect(result.closed).toMatchObject({ exit: null });
    expect(result.closed).not.toHaveProperty("containment");
  });

  it("throws when the end is not proven", async () => {
    vi.mocked(hasEndedLeaseProcesses).mockRejectedValue(new Error("x"));
    await expect(
      closePlanSession(
        sessionFailing(new LocalControlCommandError("stale_attachment")),
        recordOf(),
      ),
    ).rejects.toBeInstanceOf(AcpCleanupUnconfirmedError);
  });

  it("throws without a record", async () => {
    await expect(
      closePlanSession(
        sessionFailing(new LocalControlCommandError("stale_attachment")),
        null,
      ),
    ).rejects.toBeInstanceOf(AcpCleanupUnconfirmedError);
  });
});

describe("planSessionCloseoutFailure", () => {
  const turn = double({
    failure: null,
    errorCode: null,
    permissionDenials: 0,
  });

  it("keeps the turn verdict after a recovered close", () => {
    expect(
      planSessionCloseoutFailure(
        turn,
        { closed: closed, hasRecovered: true },
        new AbortController().signal,
      ),
    ).toBeNull();
  });

  it("judges a timeout by the closeout", () => {
    const controller = new AbortController();
    controller.abort(new DOMException("t", "TimeoutError"));
    expect(
      planSessionCloseoutFailure(
        turn,
        { closed: closed, hasRecovered: true },
        controller.signal,
      ),
    ).toBe("timeout");
  });
});

describe("finishStartedPlanSession", () => {
  it("returns the finish result", async () => {
    const session = double({ close: vi.fn() });
    expect(await finishStartedPlanSession(session, async () => ({}))).toEqual(
      {},
    );
  });

  it("closes the session and rethrows", async () => {
    const error = new Error("boom");
    const close = vi.fn(async () => Promise.reject(new Error("again")));
    await expect(
      finishStartedPlanSession(double({ close }), async () =>
        Promise.reject(error),
      ),
    ).rejects.toBe(error);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
