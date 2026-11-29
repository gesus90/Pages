import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { interruptedLoopRuns, settledLoopRuns } from "./AgentPlanLoopRecovery";
import {
  loopIteration,
  loopRun,
  loopSession,
  sessionRecord,
  stepResult,
} from "./AgentPlanRecoveryTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { LoopRecoveryActions } from "./AgentPlanLoopRecovery";

const NOW = "2026-03-03T00:00:00.000Z";

function memberWith(closeout: "confirmed" | "failed"): AgentPlanStepResult {
  return stepResult({
    id: "member",
    status: "running",
    session: sessionRecord({ closeout }),
  });
}

function actionsEndingWith(
  closeout: "confirmed" | "failed",
): LoopRecoveryActions {
  return {
    end: vi.fn(async (node: AgentPlanStepResult) =>
      node.session ? { ...node, session: { ...node.session, closeout } } : node,
    ),
    interrupt: vi.fn((node: AgentPlanStepResult) => ({
      ...node,
      status: "failed" as const,
      error: "plan_interrupted",
    })),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("interruptedLoopRuns iterations", () => {
  it("keeps a completed iteration and settles only its nodes", async () => {
    const actions = actionsEndingWith("confirmed");
    const done = loopIteration({ nodes: [memberWith("failed")] });

    const [loop] = await interruptedLoopRuns(
      [loopRun({ iterations: [done] })],
      actions,
    );

    expect(loop?.iterations[0]?.status).toBe("succeeded");
    expect(loop?.iterations[0]?.nodes[0]?.session?.closeout).toBe("confirmed");
    expect(actions.interrupt).not.toHaveBeenCalled();
  });

  it("fails an unfinished iteration as interrupted", async () => {
    const running = loopIteration({
      status: "running",
      nodes: [memberWith("confirmed")],
    });

    const [loop] = await interruptedLoopRuns(
      [loopRun({ status: "running", iterations: [running] })],
      actionsEndingWith("confirmed"),
    );

    expect(loop?.iterations[0]).toMatchObject({
      status: "failed",
      endedAt: NOW,
      error: "plan_interrupted",
    });
    expect(loop?.iterations[0]?.nodes[0]).toMatchObject({
      status: "failed",
      error: "plan_interrupted",
    });
  });

  it("keeps the end, error and cancellation an iteration already has", async () => {
    const cancelled = loopIteration({
      status: "cancelled",
      endedAt: "2026-02-02T00:00:00.000Z",
      error: "plan_cancelled",
    });

    const [loop] = await interruptedLoopRuns(
      [loopRun({ status: "paused", iterations: [cancelled] })],
      actionsEndingWith("confirmed"),
    );

    expect(loop?.iterations[0]).toMatchObject({
      status: "cancelled",
      endedAt: "2026-02-02T00:00:00.000Z",
      error: "plan_cancelled",
    });
  });
});

describe("interruptedLoopRuns loops", () => {
  it("only marks open sessions of an ended loop as lost", async () => {
    const sessions = [
      loopSession({ nodeId: "open", state: "open" }),
      loopSession({ nodeId: "closed", state: "closed" }),
    ];

    const [loop] = await interruptedLoopRuns(
      [loopRun({ cleanup: "pending", sessions })],
      actionsEndingWith("confirmed"),
    );

    expect(loop).toMatchObject({ status: "succeeded", cleanup: "pending" });
    expect(loop?.sessions.map((session) => session.state)).toEqual([
      "lost",
      "closed",
    ]);
  });

  it("lets a waiting loop wait on and confirms the cleanup of its sessions", async () => {
    const [withSessions, without] = await interruptedLoopRuns(
      [
        loopRun({ status: "waiting", sessions: [loopSession()] }),
        loopRun({ id: "bare", status: "waiting", cleanup: "pending" }),
      ],
      actionsEndingWith("confirmed"),
    );

    expect(withSessions).toMatchObject({
      status: "waiting",
      error: null,
      endedAt: null,
      cleanup: "confirmed",
    });
    expect(without).toMatchObject({ status: "waiting", cleanup: "pending" });
  });

  it("fails a running loop as interrupted", async () => {
    const [loop] = await interruptedLoopRuns(
      [loopRun({ status: "running", cleanup: "pending" })],
      actionsEndingWith("confirmed"),
    );

    expect(loop).toMatchObject({
      status: "failed",
      error: "plan_interrupted",
      endedAt: NOW,
      cleanup: "pending",
    });
  });

  it("reports failed cleanup when a node's session failed to close", async () => {
    const running = loopIteration({
      status: "running",
      nodes: [memberWith("confirmed")],
    });

    const [loop] = await interruptedLoopRuns(
      [loopRun({ status: "running", iterations: [running] })],
      actionsEndingWith("failed"),
    );

    expect(loop?.cleanup).toBe("failed");
  });

  it("gives a lost session the closeout of its latest turn", async () => {
    const iterations = [
      loopIteration({ nodes: [memberWith("confirmed")] }),
      loopIteration({
        id: "loop#2",
        number: 2,
        nodes: [stepResult({ id: "member" }), stepResult({ id: "other" })],
      }),
    ];
    const sessions = [
      loopSession({ nodeId: "member", state: "open", closeout: "pending" }),
      loopSession({ nodeId: "unseen", state: "open", closeout: "pending" }),
    ];

    const [loop] = await interruptedLoopRuns(
      [loopRun({ status: "running", iterations, sessions })],
      actionsEndingWith("confirmed"),
    );

    expect(loop?.sessions).toMatchObject([
      { nodeId: "member", state: "lost", closeout: "confirmed" },
      { nodeId: "unseen", state: "lost", closeout: "pending" },
    ]);
  });
});

describe("settledLoopRuns", () => {
  function settle(
    cleanup: "not_needed" | "pending" | "confirmed" | "failed",
    closeout: "confirmed" | "failed",
  ): Promise<ReturnType<typeof loopRun>["cleanup"]> {
    const iteration = loopIteration({ nodes: [memberWith("confirmed")] });
    const loop = loopRun({ cleanup, iterations: [iteration] });
    return settledLoopRuns([loop], actionsEndingWith(closeout).end).then(
      ([settled]) => settled?.cleanup ?? "not_needed",
    );
  }

  it("confirms pending or failed cleanup once every closeout is confirmed", async () => {
    await expect(settle("pending", "confirmed")).resolves.toBe("confirmed");
    await expect(settle("failed", "confirmed")).resolves.toBe("confirmed");
  });

  it("leaves a cleanup that needed no confirmation as it was", async () => {
    await expect(settle("not_needed", "confirmed")).resolves.toBe("not_needed");
    await expect(settle("confirmed", "confirmed")).resolves.toBe("confirmed");
  });

  it("reports failed cleanup when a closeout failed", async () => {
    await expect(settle("pending", "failed")).resolves.toBe("failed");
  });

  it("settles nodes and sessions without changing results", async () => {
    const iteration = loopIteration({
      status: "failed",
      error: "plan_step_failed",
      nodes: [memberWith("confirmed")],
    });
    const session = loopSession({
      nodeId: "member",
      state: "open",
      closeout: "pending",
    });

    const [loop] = await settledLoopRuns(
      [loopRun({ iterations: [iteration], sessions: [session] })],
      actionsEndingWith("confirmed").end,
    );

    expect(loop?.iterations[0]).toMatchObject({
      status: "failed",
      error: "plan_step_failed",
    });
    expect(loop?.sessions[0]).toMatchObject({
      state: "lost",
      closeout: "confirmed",
    });
  });
});
