import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import { planControl } from "./AgentPlanControl";
import { AgentPlanEndedRuns } from "./AgentPlanEndedRuns";

import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanRunJournal } from "./AgentPlanJournal";

function fixtures(): {
  source: AgentPlanRun;
  target: AgentPlanRun;
  plan: AgentPlanView;
} {
  const source: AgentPlanRun = {
    id: randomUUID(),
    planId: randomUUID(),
    planName: "Fixture",
    planRevision: 1,
    userId: "executor",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "failed",
    stopRequested: false,
    steps: [],
  };
  const target: AgentPlanRun = {
    ...source,
    id: randomUUID(),
    status: "running",
    origin: {
      kind: "resume",
      runId: source.id,
      mode: "new_session",
      checkpointVersion: null,
      reusedStepIds: [],
      retriedStepIds: [],
      reviewedStepIds: [],
      requestedAt: source.startedAt,
    },
  };
  const plan: AgentPlanView = {
    ...emptyAgentPlan(),
    id: source.planId,
    name: "Fixture",
    ownerId: source.userId,
    projectId: randomUUID(),
    revision: 1,
    canEdit: true,
    projectName: "Fixture",
    github: null,
  };
  return { source, target, plan };
}

it("reuses the linked run after response loss and acknowledges the new command without dispatch", async () => {
  const { source, target, plan } = fixtures();
  const resumeEnded = vi.fn(async () => {
    throw new Error("Must not dispatch again");
  });
  const acknowledge = vi.fn(async (run: AgentPlanRun) => run);
  const readRun = vi.fn(async () => target);
  const service = new AgentPlanEndedRuns({
    advisor: {
      current: {
        resumeEnded,
        resumeAvailability: async () => ({ available: true, reason: null }),
        stopRun: async () => {},
      },
    },
    engine: { isActive: () => false },
    findRun: async () => target,
    readRun,
    acknowledge,
    control: async () =>
      planControl(plan, target, {
        userId: source.userId,
        hasReservation: false,
      }),
  });
  const journal: AgentPlanRunJournal = async () => {};
  expect(await service.resume(source.userId, source, plan, journal)).toEqual(
    target,
  );
  expect(acknowledge).toHaveBeenCalledWith(target, journal);
  expect(readRun).toHaveBeenCalledWith(source.userId, target.id);
  expect(resumeEnded).not.toHaveBeenCalled();
});

it("keeps the operation journal in the initial continuation's admission transaction", async () => {
  const { source, target, plan } = fixtures();
  const resumeEnded = vi.fn(async () => ({
    commandId: randomUUID(),
    revision: 1,
    outcome: "started" as const,
    runId: target.id,
  }));
  const service = new AgentPlanEndedRuns({
    advisor: {
      current: {
        resumeEnded,
        resumeAvailability: async () => ({ available: true, reason: null }),
        stopRun: async () => {},
      },
    },
    engine: { isActive: () => false },
    findRun: async () => source,
    readRun: async () => target,
    acknowledge: async (run) => run,
    control: async () => ({
      ...planControl(plan, source, {
        userId: source.userId,
        hasReservation: false,
      }),
      canResume: true,
    }),
  });
  const journal: AgentPlanRunJournal = async () => {};
  await service.resume(source.userId, source, plan, journal);
  expect(resumeEnded).toHaveBeenCalledWith(
    source.userId,
    source.id,
    plan.revision,
    journal,
  );
});

it("does not reuse or control an unrelated newer run", async () => {
  const { source, target, plan } = fixtures();
  const unrelated = { ...target, origin: undefined };
  const resumeEnded = vi.fn(async () => {
    throw new Error("Must not dispatch");
  });
  const acknowledge = vi.fn(async (run: AgentPlanRun) => run);
  const service = new AgentPlanEndedRuns({
    advisor: {
      current: {
        resumeEnded,
        resumeAvailability: async () => ({ available: true, reason: null }),
        stopRun: async () => {},
      },
    },
    engine: { isActive: () => false },
    findRun: async () => unrelated,
    readRun: async () => unrelated,
    acknowledge,
    control: async () =>
      planControl(plan, unrelated, {
        userId: source.userId,
        hasReservation: false,
      }),
  });
  await expect(service.resume(source.userId, source, plan)).rejects.toThrow();
  expect(acknowledge).not.toHaveBeenCalled();
  expect(resumeEnded).not.toHaveBeenCalled();
});

type Ports = ConstructorParameters<typeof AgentPlanEndedRuns>[0];
type Advisor = NonNullable<NonNullable<Ports["advisor"]>["current"]>;

function advisorFixture(overrides: Partial<Advisor> = {}): Advisor {
  return {
    resumeEnded: async () => ({
      commandId: randomUUID(),
      revision: 1,
      outcome: "started" as const,
    }),
    resumeAvailability: async () => ({ available: true, reason: null }),
    stopRun: async () => {},
    ...overrides,
  };
}

function endedRuns(
  { source, plan }: Pick<ReturnType<typeof fixtures>, "source" | "plan">,
  overrides: Partial<Ports> = {},
): AgentPlanEndedRuns {
  return new AgentPlanEndedRuns({
    advisor: { current: advisorFixture() },
    engine: { isActive: () => false },
    findRun: async () => null,
    readRun: async () => source,
    acknowledge: async (run) => run,
    control: async () => ({
      ...planControl(plan, source, {
        userId: source.userId,
        hasReservation: false,
      }),
      canResume: true,
    }),
    ...overrides,
  });
}

describe("resume refusals", () => {
  it.each([
    { name: "no advisor slot", advisor: undefined },
    { name: "an empty advisor slot", advisor: { current: null } },
  ])("cannot continue with $name", async ({ advisor }) => {
    const fix = fixtures();
    const { source, plan } = fix;
    await expect(
      endedRuns(fix, { advisor }).resume(source.userId, source, plan),
    ).rejects.toMatchObject({ code: "plan_run_unavailable" });
  });

  it("refuses when the control names no run", async () => {
    const fix = fixtures();
    const { source, plan } = fix;
    const service = endedRuns(fix, {
      control: async () => planControl(plan, null, CONTEXT),
    });
    await expect(
      service.resume(source.userId, source, plan),
    ).rejects.toBeInstanceOf(Error);
  });

  it("refuses when the run cannot be continued now", async () => {
    const fix = fixtures();
    const { source, plan } = fix;
    const service = endedRuns(fix, {
      control: async () => ({
        ...planControl(plan, source, CONTEXT),
        canResume: false,
      }),
    });
    await expect(
      service.resume(source.userId, source, plan),
    ).rejects.toBeInstanceOf(Error);
  });

  it("refuses a newer run that cannot be found", async () => {
    const fix = fixtures();
    const { source, target, plan } = fix;
    const service = endedRuns(fix, {
      control: async () => planControl(plan, target, CONTEXT),
    });
    await expect(
      service.resume(source.userId, source, plan),
    ).rejects.toBeInstanceOf(Error);
  });

  it("fails when the advisor starts no run", async () => {
    const fix = fixtures();
    const { source, plan } = fix;
    await expect(
      endedRuns(fix).resume(source.userId, source, plan),
    ).rejects.toMatchObject({ code: "plan_run_unavailable" });
  });

  it("reads the run the advisor started", async () => {
    const fix = fixtures();
    const { source, target, plan } = fix;
    const readRun = vi.fn(async () => target);
    const service = endedRuns(fix, {
      readRun,
      advisor: {
        current: advisorFixture({
          resumeEnded: async () => ({
            commandId: randomUUID(),
            revision: 1,
            outcome: "started" as const,
            runId: target.id,
          }),
        }),
      },
    });
    expect(await service.resume(source.userId, source, plan)).toBe(target);
    expect(readRun).toHaveBeenCalledWith(source.userId, target.id);
  });
});

const CONTEXT = { userId: "executor", hasReservation: false };

describe("settleEnded", () => {
  it.each([
    { name: "a failed run", status: "failed" as const, settled: true },
    {
      name: "an open closeout",
      status: "work_done_closeout_open" as const,
      settled: true,
    },
    { name: "a running run", status: "running" as const, settled: false },
  ])("handles $name", async ({ status, settled }) => {
    const fix = fixtures();
    const { source } = fix;
    const stopRun = vi.fn(async () => {});
    const service = endedRuns(fix, {
      advisor: { current: advisorFixture({ stopRun }) },
    });
    const journal: AgentPlanRunJournal = async () => {};
    expect(
      await service.settleEnded(source.userId, { ...source, status }, journal),
    ).toBe(settled);
    expect(stopRun).toHaveBeenCalledTimes(settled ? 1 : 0);
  });

  it("settles nothing without an advisor", async () => {
    const fix = fixtures();
    const { source } = fix;
    expect(
      await endedRuns(fix, { advisor: undefined }).settleEnded(
        source.userId,
        source,
      ),
    ).toBe(false);
  });
});

describe("forceStuck", () => {
  it("does nothing without an advisor", async () => {
    const fix = fixtures();
    const { source } = fix;
    const isActive = vi.fn(() => false);
    await endedRuns(fix, {
      advisor: undefined,
      engine: { isActive },
    }).forceStuck(source.userId, { ...source, status: "stopping" });
    expect(isActive).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a run that still stops",
      status: "stopping" as const,
      active: true,
      forced: true,
    },
    {
      name: "a run no engine drives",
      status: "running" as const,
      active: false,
      forced: true,
    },
    {
      name: "a run an engine drives",
      status: "running" as const,
      active: true,
      forced: false,
    },
  ])("handles $name", async ({ status, active, forced }) => {
    const fix = fixtures();
    const { source } = fix;
    const stopRun = vi.fn(async () => {});
    await endedRuns(fix, {
      advisor: { current: advisorFixture({ stopRun }) },
      engine: { isActive: () => active },
    }).forceStuck(source.userId, { ...source, status });
    expect(stopRun).toHaveBeenCalledTimes(forced ? 1 : 0);
  });
});

describe("endOpenRun", () => {
  it("stops the run and returns once it is no longer active", async () => {
    const fix = fixtures();
    const { source } = fix;
    const stop = vi.fn(async () => undefined);
    const stopRun = vi.fn(async () => {});
    const sleep = vi.fn(async () => {});
    const findRun = vi
      .fn<(id: string) => Promise<AgentPlanRun | null>>()
      .mockResolvedValueOnce({ ...source, status: "stopping" })
      .mockResolvedValueOnce({ ...source, status: "cancelled" });
    await endedRuns(fix, {
      advisor: { current: advisorFixture({ stopRun }) },
      findRun,
      sleep,
    }).endOpenRun(source.userId, source.id, stop);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopRun).toHaveBeenCalledWith(source.userId, source.id);
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it("returns when the run is gone, also without an advisor", async () => {
    const fix = fixtures();
    const { source } = fix;
    await endedRuns(fix, {
      advisor: undefined,
      findRun: async () => null,
    }).endOpenRun(source.userId, source.id, async () => undefined);
  });

  it("waits with real timers when no sleep is given", async () => {
    vi.useFakeTimers();
    try {
      const fix = fixtures();
      const { source } = fix;
      const findRun = vi
        .fn<(id: string) => Promise<AgentPlanRun | null>>()
        .mockResolvedValueOnce({ ...source, status: "running" })
        .mockResolvedValueOnce(null);
      const ending = endedRuns(fix, { findRun }).endOpenRun(
        source.userId,
        source.id,
        async () => undefined,
      );
      await vi.advanceTimersByTimeAsync(500);
      await ending;
      expect(findRun).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails when the run does not close in time", async () => {
    const fix = fixtures();
    const { source } = fix;
    const findRun = vi.fn(async () => ({
      ...source,
      status: "running" as const,
    }));
    await expect(
      endedRuns(fix, { findRun, sleep: async () => {} }).endOpenRun(
        source.userId,
        source.id,
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "plan_running" });
    expect(findRun).toHaveBeenCalledTimes(40);
  });
});
