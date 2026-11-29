import { describe, expect, it } from "vitest";

import { settleManagedRunnerLoops } from "./RunnerManagedLoops";

import type { AgentPlanRun } from "@/definition/AgentPlan";

interface NodeOptions {
  readonly id?: string;
  readonly session?: Record<string, unknown>;
  readonly script?: Record<string, unknown>;
}

function node(options: NodeOptions): Record<string, unknown> {
  return { id: options.id ?? "n1", ...options };
}

interface LoopOptions {
  readonly nodes: readonly Record<string, unknown>[];
  readonly sessions?: readonly Record<string, unknown>[];
}

function loop(options: LoopOptions): Record<string, unknown> {
  return {
    id: "loop",
    cleanup: "pending",
    iterations: [{ nodes: options.nodes }],
    sessions: options.sessions ?? [],
  };
}

function runOf(
  loops: readonly Record<string, unknown>[] | undefined,
  extra: Record<string, unknown> = {},
): AgentPlanRun {
  return { status: "failed", loops, ...extra } as unknown as AgentPlanRun;
}

function cleanupOf(run: AgentPlanRun): unknown {
  return run.loops?.[0]?.cleanup;
}

const ownedSession = { runnerOwned: true, instanceId: "i1" };

describe("settleManagedRunnerLoops", () => {
  it("returns an active run unchanged", () => {
    const run = runOf([loop({ nodes: [] })], { status: "running" });

    expect(settleManagedRunnerLoops(run)).toBe(run);
  });

  it("returns a run without loops unchanged", () => {
    const run = runOf(undefined);

    expect(settleManagedRunnerLoops(run)).toBe(run);
  });

  it("keeps a loop without a runner record", () => {
    const run = runOf([loop({ nodes: [node({})] })]);

    expect(settleManagedRunnerLoops(run).loops?.[0]).toBe(run.loops?.[0]);
  });

  it("detects runner records through jobs of sessions and scripts", () => {
    for (const nodes of [
      [node({ session: { runnerJob: {} } })],
      [node({ script: { runnerOwned: true, closeout: "pending" } })],
      [node({ script: { runnerJob: {}, closeout: "pending" } })],
    ]) {
      const settled = settleManagedRunnerLoops(runOf([loop({ nodes })]));

      expect(cleanupOf(settled)).toBe("pending");
    }
  });

  it("confirms cleanup and closes confirmed open sessions", () => {
    const session = { nodeId: "n1", instanceId: "i1", state: "open" };
    const run = runOf([
      loop({
        nodes: [
          node({
            session: { ...ownedSession, closeout: "confirmed" },
            script: { closeout: "confirmed" },
          }),
        ],
        sessions: [session],
      }),
    ]);

    const settled = settleManagedRunnerLoops(run);

    expect(cleanupOf(settled)).toBe("confirmed");
    expect(settled.loops?.[0]?.sessions[0]).toMatchObject({
      state: "closed",
      closeout: "confirmed",
    });
  });

  it("keeps the state of an already closed session", () => {
    const run = runOf([
      loop({
        nodes: [node({ session: { ...ownedSession, closeout: "confirmed" } })],
        sessions: [{ nodeId: "n1", instanceId: "i1", state: "failed" }],
      }),
    ]);

    const settled = settleManagedRunnerLoops(run);

    expect(settled.loops?.[0]?.sessions[0]).toMatchObject({
      state: "failed",
      closeout: "confirmed",
    });
    expect(cleanupOf(settled)).toBe("confirmed");
  });
});

describe("settleManagedRunnerLoops sessions and cleanup", () => {
  it("leaves sessions without a confirmed runner session untouched", () => {
    const sessions = [
      { nodeId: "n1", instanceId: "i1", state: "closed", closeout: "x" },
      { nodeId: "n2", instanceId: "i2", state: "closed", closeout: "x" },
      { nodeId: "n3", instanceId: "i3", state: "closed", closeout: "x" },
    ];
    const run = runOf([
      loop({
        nodes: [
          node({ session: { ...ownedSession, closeout: "pending" } }),
          node({
            id: "n2",
            session: { instanceId: "i2", closeout: "confirmed" },
          }),
          node({ id: "n3", script: { runnerOwned: true } }),
        ],
        sessions,
      }),
    ]);

    const settled = settleManagedRunnerLoops(run);

    expect(settled.loops?.[0]?.sessions).toEqual(sessions);
    expect(cleanupOf(settled)).toBe("pending");
  });

  it("does not confirm while a runner job is unconfirmed", () => {
    const run = runOf(
      [
        loop({
          nodes: [
            node({ session: { ...ownedSession, closeout: "not_needed" } }),
          ],
        }),
      ],
      { runnerJobs: [{ ownerStepId: "loop", closeout: "pending" }] },
    );

    expect(cleanupOf(settleManagedRunnerLoops(run))).toBe("pending");
  });

  it("ignores confirmed jobs and jobs of other owners", () => {
    const run = runOf(
      [
        loop({
          nodes: [
            node({ session: { ...ownedSession, closeout: "not_needed" } }),
          ],
        }),
      ],
      {
        runnerJobs: [
          { ownerStepId: "loop", closeout: "confirmed" },
          { ownerStepId: "other", closeout: "pending" },
        ],
      },
    );

    expect(cleanupOf(settleManagedRunnerLoops(run))).toBe("confirmed");
  });

  it("does not confirm with an unconfirmed script or an open session", () => {
    const pendingScript = runOf([
      loop({
        nodes: [node({ script: { runnerOwned: true, closeout: "pending" } })],
      }),
    ]);
    const openSession = runOf([
      loop({
        nodes: [node({ session: { ...ownedSession, closeout: "not_needed" } })],
        sessions: [{ nodeId: "n9", instanceId: "i9", state: "open" }],
      }),
    ]);

    expect(cleanupOf(settleManagedRunnerLoops(pendingScript))).toBe("pending");
    expect(cleanupOf(settleManagedRunnerLoops(openSession))).toBe("pending");
  });

  it("does not confirm a session whose closeout is still pending", () => {
    const run = runOf([
      loop({
        nodes: [node({ session: { ...ownedSession, closeout: "confirmed" } })],
        sessions: [
          { nodeId: "n1", instanceId: "i1", state: "closed", closeout: "x" },
          {
            nodeId: "n7",
            instanceId: "i7",
            state: "closed",
            closeout: "pending",
          },
        ],
      }),
    ]);

    expect(cleanupOf(settleManagedRunnerLoops(run))).toBe("pending");
  });
});
