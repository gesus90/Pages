import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stoppedPlanRun, stopPlanRun } from "./AgentPlanStop";
import { controlPlanProcesses } from "./AgentPlanProcessControl";
import { forgetPlanPauseGate } from "./AgentPlanPauseGate";
import { settleUnstartedScript } from "./AgentPlanScriptOwner";

import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanProcessControl", () => ({
  controlPlanProcesses: vi.fn(() => Promise.resolve()),
}));
vi.mock("./AgentPlanPauseGate", () => ({ forgetPlanPauseGate: vi.fn() }));
vi.mock("./AgentPlanScriptOwner", () => ({
  settleUnstartedScript: vi.fn((script: unknown) => Promise.resolve(script)),
}));

type Overrides = Record<string, unknown>;

function step(id: string, status: string, overrides: Overrides = {}): object {
  return { id, status, isBlocked: true, cancellation: "none", ...overrides };
}

function runOf(overrides: Overrides = {}): AgentPlanRun {
  return {
    id: "run",
    status: "running",
    steps: [],
    ...overrides,
  } as unknown as AgentPlanRun;
}

describe("stoppedPlanRun", () => {
  it("cancels unfinished steps and keeps finished ones", () => {
    const done = step("done", "succeeded");
    const stopped = stoppedPlanRun(
      runOf({
        steps: [
          step("running", "running"),
          step("started", "waiting", { session: { startedAt: "t" } }),
          step("process", "paused", { script: { processId: 4 } }),
          step("idle", "waiting"),
          done,
        ],
      }),
    );
    expect(stopped.status).toBe("cancelled");
    expect(stopped.stopRequested).toBe(true);
    expect(
      stopped.steps.map((entry) => [entry.status, entry.cancellation]),
    ).toEqual([
      ["cancelled", "requested"],
      ["cancelled", "requested"],
      ["cancelled", "requested"],
      ["cancelled", "not_started"],
      ["succeeded", "none"],
    ]);
    expect(stopped.steps[4]).toBe(done);
    expect(stopped.loops).toBeUndefined();
  });

  it("cancels unfinished loops and iterations", () => {
    const stopped = stoppedPlanRun(
      runOf({
        loops: [
          {
            status: "running",
            iterations: [
              { status: "waiting", nodes: [step("a", "running")] },
              { status: "succeeded", nodes: [] },
            ],
          },
          { status: "succeeded", iterations: [] },
        ],
      }),
    );
    expect(stopped.loops?.map((loop) => loop.status)).toEqual([
      "cancelled",
      "succeeded",
    ]);
    expect(stopped.loops?.[0].iterations.map((entry) => entry.status)).toEqual([
      "cancelled",
      "succeeded",
    ]);
    expect(stopped.loops?.[0].iterations[0].nodes[0].status).toBe("cancelled");
  });
});

interface Fixture {
  readonly context: Record<string, unknown>;
  readonly runs: {
    find: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  readonly steps: { closeGroups: ReturnType<typeof vi.fn> };
  readonly active: Map<string, unknown>;
}

function fixture(overrides: Overrides = {}): Fixture {
  const runs = { find: vi.fn(), update: vi.fn() };
  const steps = { closeGroups: vi.fn(() => Promise.resolve()) };
  const active = new Map<string, unknown>();
  const context = {
    runs,
    steps,
    active,
    writes: { run: (work: () => Promise<void>) => work() },
    ...overrides,
  };
  return { context, runs, steps, active };
}

function stop(fixtureOf: Fixture, journal?: object): Promise<void> {
  return stopPlanRun("run", fixtureOf.context as never, journal as never);
}

function owner(overrides: Overrides = {}): Record<string, unknown> {
  return {
    view: runOf(),
    controllers: new Map([["c", new AbortController()]]),
    executions: new Set<Promise<unknown>>(),
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

afterEach(() => vi.useRealTimers());

describe("stopPlanRun", () => {
  it("does nothing for an unknown run", async () => {
    const fixtureOf = fixture();
    fixtureOf.runs.find.mockResolvedValue(null);
    await stop(fixtureOf);
    expect(fixtureOf.runs.update).not.toHaveBeenCalled();
  });

  it("refuses a run that already ended otherwise", async () => {
    const fixtureOf = fixture();
    fixtureOf.runs.find.mockResolvedValue(runOf({ status: "succeeded" }));
    await expect(stop(fixtureOf)).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });
});

describe("stopping an ended plan run", () => {
  it.each(["failed", "work_done_closeout_open"] as const)(
    "delivers a stop for an ended %s run to its original runner",
    async (status) => {
      const requestStop = vi
        .fn<() => Promise<void>>()
        .mockResolvedValue(undefined);
      const fixtureOf = fixture({ remoteExecution: { stop: requestStop } });
      const member = step("benchmark", "failed", {
        session: { runnerOwned: true, closeout: "failed" },
      });
      const endedAt = "2026-01-01T00:01:00.000Z";
      fixtureOf.runs.find.mockResolvedValue(
        runOf({
          status,
          endedAt,
          loops: [
            {
              status: "failed",
              cleanup: "failed",
              iterations: [{ status: "failed", nodes: [member] }],
            },
          ],
        }),
      );
      const journal = {};

      await stop(fixtureOf, journal);

      const stopped = {
        id: "run",
        status: "cancelled",
        stopRequested: true,
        endedAt,
      };
      expect(fixtureOf.runs.find).toHaveBeenCalledExactlyOnceWith("run");
      expect(fixtureOf.runs.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining(stopped),
        undefined,
        undefined,
        journal,
      );
      expect(requestStop).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(stopped),
      );
      expect(fixtureOf.runs.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          controlError: "plan_stop_unconfirmed",
          loops: [
            expect.objectContaining({
              cleanup: "failed",
              iterations: [expect.objectContaining({ nodes: [member] })],
            }),
          ],
        }),
      );
    },
  );
});

describe("stopping active and cancelled plan runs", () => {
  it("stops a stored run with confirmed cleanup", async () => {
    const finishPlanRun = vi.fn();
    const fixtureOf = fixture({
      steps: { closeGroups: vi.fn(), finishPlanRun },
      resources: { controlRun: vi.fn(), resumeRun: vi.fn() },
      remoteExecution: { stop: vi.fn() },
    });
    fixtureOf.runs.find.mockResolvedValue(runOf({ status: "cancelled" }));
    const journal = {};
    await stop(fixtureOf, journal);
    expect(fixtureOf.runs.update).toHaveBeenCalledTimes(1);
    expect(fixtureOf.runs.update.mock.calls[0][3]).toBe(journal);
    expect(controlPlanProcesses).toHaveBeenCalledWith(
      expect.anything(),
      "stop",
    );
    expect(finishPlanRun).toHaveBeenCalledWith("run", "cancelled");
    expect(forgetPlanPauseGate).toHaveBeenCalledWith("run");
  });

  it("stops an active run and aborts its controllers", async () => {
    const releaseDefinition = vi.fn().mockResolvedValue(undefined);
    const controller = new AbortController();
    const resumeRun = vi.fn();
    const fixtureOf = fixture({ resources: { resumeRun } });
    const entry = owner({
      releaseDefinition,
      controllers: new Map([["c", controller]]),
      executions: new Set([Promise.resolve()]),
    });
    fixtureOf.active.set("run", entry);
    await stop(fixtureOf);
    expect(controller.signal.aborted).toBe(true);
    expect(fixtureOf.active.has("run")).toBe(false);
    expect((entry.view as AgentPlanRun).status).toBe("cancelled");
    expect(releaseDefinition).toHaveBeenCalled();
    expect(resumeRun).toHaveBeenCalledWith("run");
    expect(fixtureOf.runs.find).not.toHaveBeenCalled();
  });

  it("logs a failing definition release", async () => {
    const fixtureOf = fixture();
    fixtureOf.active.set(
      "run",
      owner({ releaseDefinition: vi.fn().mockRejectedValue(new Error("x")) }),
    );
    await expect(stop(fixtureOf)).resolves.toBeUndefined();
  });
});

describe("stopPlanRun cleanup", () => {
  it("records unconfirmed cleanup", async () => {
    const fixtureOf = fixture();
    fixtureOf.steps.closeGroups.mockRejectedValue(new Error("failed"));
    fixtureOf.active.set("run", owner());
    await stop(fixtureOf);
    expect(fixtureOf.runs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ controlError: "plan_stop_unconfirmed" }),
    );
  });

  it("records a remote cleanup that is still pending", async () => {
    const fixtureOf = fixture();
    fixtureOf.active.set(
      "run",
      owner({
        view: runOf({
          steps: [
            step("remote", "running", {
              session: { runnerOwned: true, closeout: "pending" },
            }),
          ],
        }),
      }),
    );
    await stop(fixtureOf);
    expect(fixtureOf.runs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ controlError: "plan_stop_unconfirmed" }),
    );
  });

  it("gives up waiting for executions after the deadline", async () => {
    vi.useFakeTimers();
    const fixtureOf = fixture();
    fixtureOf.active.set(
      "run",
      owner({ executions: new Set([new Promise<void>(() => undefined)]) }),
    );
    const stopping = stop(fixtureOf);
    await vi.advanceTimersByTimeAsync(7000);
    await stopping;
    expect(fixtureOf.runs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ controlError: "plan_stop_unconfirmed" }),
    );
    expect(settleUnstartedScript).not.toHaveBeenCalled();
  });
});

describe("settling unstarted scripts", () => {
  const script = { processId: null };

  async function stopWith(steps: object[], loops?: object[]): Promise<Fixture> {
    const fixtureOf = fixture();
    fixtureOf.active.set(
      "run",
      owner({ view: runOf({ steps, ...(loops ? { loops } : {}) }) }),
    );
    await stop(fixtureOf);
    return fixtureOf;
  }

  it("leaves steps without a local script alone", async () => {
    const fixtureOf = await stopWith([
      step("none", "succeeded"),
      step("remote", "succeeded", {
        script,
        remote: { closeout: "confirmed" },
      }),
      step("target", "succeeded", {
        script,
        execution: { target: { kind: "remote" } },
        remote: { closeout: "confirmed" },
      }),
      step("same", "succeeded", { script }),
    ]);
    expect(settleUnstartedScript).toHaveBeenCalledTimes(1);
    expect(fixtureOf.runs.update).toHaveBeenCalledTimes(2);
  });

  it("saves a settled script of a step and of a loop member", async () => {
    const settled = { processId: null, settled: true };
    vi.mocked(settleUnstartedScript).mockResolvedValue(settled as never);
    const fixtureOf = await stopWith(
      [step("a", "succeeded", { script })],
      [
        {
          status: "succeeded",
          iterations: [
            {
              status: "succeeded",
              nodes: [step("b", "succeeded", { script })],
            },
          ],
        },
      ],
    );
    expect(fixtureOf.runs.update).toHaveBeenCalledTimes(2);
    const saved = fixtureOf.runs.update.mock.calls[1][0] as AgentPlanRun;
    expect(saved.steps[0].script).toBe(settled);
    expect(saved.loops?.[0].iterations[0].nodes[0].script).toBe(settled);
  });

  it("keeps a step whose script cannot be settled", async () => {
    vi.mocked(settleUnstartedScript).mockRejectedValue(new Error("x"));
    const fixtureOf = await stopWith([step("a", "succeeded", { script })]);
    expect(fixtureOf.runs.update).toHaveBeenCalledTimes(1);
  });
});
