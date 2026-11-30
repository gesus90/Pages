import { beforeEach, describe, expect, it, vi } from "vitest";

import { savePlanSession } from "./AgentPlanSessionPersistence";

import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { ActivePlanRun } from "./AgentPlanRunState";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

const writes = {
  run: vi.fn((task: () => Promise<void>) => task()),
};

function sessionOf(extra: object = {}): AgentPlanSessionRecord {
  return {
    closeout: "pending",
    resultCode: 5,
    instanceId: "new-instance",
    attemptId: "new-attempt",
    ...extra,
  } as unknown as AgentPlanSessionRecord;
}

function activeOf(view: object): ActivePlanRun {
  const controller = { abort: vi.fn() };
  return {
    view: { stopRequested: false, ...view },
    snapshot: { plan: { nodes: [], edges: [] }, steps: [] },
    controllers: new Map([["c", controller]]),
    hasPersistenceFailure: false,
  } as unknown as ActivePlanRun;
}

function stored(
  active: ActivePlanRun,
): AgentPlanSessionRecord | null | undefined {
  return active.view.steps.find((step) => step.id === "s")?.session;
}

const update = vi.fn();
const store: object = { update };
const dependencies = {
  writes: writes as never,
  runs: store as never,
};

beforeEach(() => {
  update.mockReset();
  update.mockResolvedValue(undefined);
});

describe("savePlanSession", () => {
  it("ignores a run that is no longer active", async () => {
    const active = activeOf({ status: "succeeded", steps: [{ id: "s" }] });
    await savePlanSession(active, "s", sessionOf(), dependencies);
    expect(update).not.toHaveBeenCalled();
  });

  it("stores the session of a running step", async () => {
    const active = activeOf({
      status: "running",
      steps: [{ id: "s", status: "running" }],
    });
    await savePlanSession(active, "s", sessionOf(), dependencies);
    expect(stored(active)?.attemptId).toBe("new-attempt");
    expect(update).toHaveBeenCalledWith(active.view);
  });

  it("keeps the frozen work of a succeeded step", async () => {
    const existing = {
      instanceId: "i",
      runner: "r",
      mode: "m",
      attemptId: "a",
      sessionId: "sid",
      requested: {},
      definition: {},
      contract: {},
      acceptance: { verdict: "accepted" },
      dispatchedPromptDigest: "d",
    };
    const active = activeOf({
      status: "running",
      steps: [{ id: "s", status: "succeeded", session: existing }],
    });
    await savePlanSession(
      active,
      "s",
      sessionOf({ closeout: "confirmed" }),
      dependencies,
    );
    expect(stored(active)).toMatchObject({ attemptId: "a", resultCode: 0 });
  });

  it("keeps the result code unless the closeout is confirmed", async () => {
    const existing = { instanceId: "i", acceptance: { verdict: "rejected" } };
    const active = activeOf({
      status: "running",
      steps: [{ id: "s", status: "succeeded", session: existing }],
    });
    await savePlanSession(active, "s", sessionOf(), dependencies);
    expect(stored(active)?.resultCode).toBe(5);
    const bare = activeOf({
      status: "running",
      steps: [{ id: "s", status: "succeeded", session: { instanceId: "i" } }],
    });
    await savePlanSession(bare, "s", sessionOf(), dependencies);
    expect(stored(bare)?.resultCode).toBe(5);
  });

  it("stores a first session of a succeeded step as it is", async () => {
    const active = activeOf({
      status: "running",
      steps: [{ id: "s", status: "succeeded" }],
    });
    await savePlanSession(active, "s", sessionOf(), dependencies);
    expect(stored(active)?.instanceId).toBe("new-instance");
  });
});

describe("savePlanSession of a stopped run", () => {
  describe("with a session", () => {
    const stopped = (session?: object): ActivePlanRun =>
      activeOf({
        status: "cancelled",
        stopRequested: true,
        steps: [{ id: "s", session }],
      });

    it.each([
      ["without a record", undefined, { closeout: "confirmed" }],
      [
        "of another instance",
        { instanceId: "other", attemptId: "new-attempt" },
        { closeout: "confirmed" },
      ],
      [
        "of another attempt",
        { instanceId: "new-instance", attemptId: "other" },
        { closeout: "confirmed" },
      ],
      [
        "with an open closeout",
        { instanceId: "new-instance", attemptId: "new-attempt" },
        { closeout: "pending" },
      ],
    ])("ignores a session %s", async (...[, existing, next]) => {
      const active = stopped(existing);
      await savePlanSession(active, "s", sessionOf(next), dependencies);
      expect(update).not.toHaveBeenCalled();
    });

    it("keeps a confirmed closeout", async () => {
      const existing = {
        instanceId: "new-instance",
        attemptId: "new-attempt",
        closeout: "confirmed",
      };
      const active = stopped(existing);
      await savePlanSession(
        active,
        "s",
        sessionOf({ closeout: "failed" }),
        dependencies,
      );
      expect(stored(active)).toBe(existing);
    });

    it("accepts the cleanup evidence of the stopped attempt", async () => {
      const existing = {
        instanceId: "new-instance",
        attemptId: "new-attempt",
        closeout: "pending",
      };
      const active = stopped(existing);
      await savePlanSession(
        active,
        "s",
        sessionOf({ closeout: "failed", exit: 9, endedAt: "t" }),
        dependencies,
      );
      expect(stored(active)).toMatchObject({
        closeout: "failed",
        exit: 9,
        endedAt: "t",
      });
    });
  });
});

describe("savePlanSession failure", () => {
  it("restores the view and stops dispatch when the write fails", async () => {
    update.mockRejectedValue(new Error("db"));
    const active = activeOf({
      status: "running",
      steps: [{ id: "s", status: "running" }],
    });
    const before = active.view;
    await savePlanSession(active, "s", sessionOf(), dependencies);
    expect(active.view).toBe(before);
    expect(active.hasPersistenceFailure).toBe(true);
    expect([...active.controllers.values()][0].abort).toHaveBeenCalled();
  });
});
