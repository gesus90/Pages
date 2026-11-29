import { setTimeout as wait } from "node:timers/promises";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRecoveryExecutionRepository } from "@/backend/database/repositories/agent/AgentPlanRecoveryExecutionRepository";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import {
  logCaughtError,
  logEvent,
  withLogContext,
} from "@/backend/logging/Logger";
import { emptyAgentPlan } from "@/definition/AgentPlan";
import { PLAN_BLOCKER_RETRIES } from "@/definition/AgentPlanRetry";

import {
  AgentPlanAutoResume,
  automaticResumeDecision,
} from "./AgentPlanAutoResume";
import { AgentPlanRecoveryActions } from "./AgentPlanRecoveryActions";
import { planResume, resumeOption } from "./AgentPlanRecoveryPlanning";
import {
  loopRun,
  runOf,
  savedPlan,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./AgentPlanRecoveryTestFixture";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type {
  AgentPlanRun,
  AgentPlanStepResult,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanRecoveryResult } from "@/definition/AgentPlanRecovery";
import type { AgentPlanRunEngine } from "../AgentPlanRunEngine";
import type { RecoveryFacts, ResumePlan } from "./AgentPlanRecoveryPlanning";
import type { AgentPlanRecoveryService } from "./AgentPlanRecoveryService";

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(async () => undefined),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
  withLogContext: vi.fn((context: unknown, work: () => void) => {
    work();
  }),
}));
vi.mock("./AgentPlanRecoveryPlanning", () => ({
  planResume: vi.fn(),
  resumeOption: vi.fn(),
}));

const INTERRUPTED = "plan_interrupted";

function viewOf(revision: number): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "executor",
    projectId: "project",
    revision,
    canEdit: true,
    projectName: "Project",
    github: null,
  };
}

function factsOf(
  steps: readonly AgentPlanStepResult[] = [],
  overrides: Partial<AgentPlanRun> = {},
): RecoveryFacts {
  return {
    run: runOf({ id: "run-1", steps, ...overrides }),
    plan: viewOf(1),
    latest: null,
    isReserved: false,
    checkpoints: [],
    executions: [],
    agentStepIds: [],
    groupIds: [],
  };
}

function resumePlanOf(overrides: Partial<ResumePlan> = {}): ResumePlan {
  return {
    reused: [],
    retriedStepIds: [],
    unverifiedStepIds: [],
    resumeSessions: {},
    canResumeNatively: false,
    ...overrides,
  };
}

function allow(plan: ResumePlan): void {
  vi.mocked(planResume).mockReturnValue(plan);
  vi.mocked(resumeOption).mockReturnValue({ available: true, reason: null });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("automaticResumeDecision refusals", () => {
  it("leaves another failure of the run to a person", () => {
    const failed = stepResult({ status: "failed", error: "plan_step_failed" });

    expect(automaticResumeDecision(factsOf([failed]), 1)).toBe("failure_class");
  });

  it("leaves a plan that changed since the start to a person", () => {
    const facts = { ...factsOf(), plan: viewOf(2) };

    expect(automaticResumeDecision(facts, 1)).toBe("plan_changed");
  });

  it("names the reason a resume would refuse", () => {
    vi.mocked(planResume).mockReturnValue(resumePlanOf());
    vi.mocked(resumeOption).mockReturnValue({
      available: false,
      reason: "already_continued",
    });

    expect(automaticResumeDecision(factsOf(), 1)).toBe("already_continued");
  });

  it("names a generic reason when the refusal has none", () => {
    vi.mocked(planResume).mockReturnValue(resumePlanOf());
    vi.mocked(resumeOption).mockReturnValue({ available: false, reason: null });

    expect(automaticResumeDecision(factsOf(), 1)).toBe("action_unavailable");
  });

  it("stops where a script was started", () => {
    allow(resumePlanOf({ retriedStepIds: ["script"] }));
    const script = stepResult({ id: "script", script: scriptRun() });

    expect(automaticResumeDecision(factsOf([script]), 1)).toBe(
      "script_started",
    );
  });

  it("stops where a loop owns the retried node", () => {
    allow(resumePlanOf({ retriedStepIds: ["loop"] }));
    const facts = factsOf([stepResult({ id: "loop" })], {
      loops: [loopRun({ id: "loop" })],
    });

    expect(automaticResumeDecision(facts, 1)).toBe("loop_session");
  });

  it("stops where an agent already ran tools in a session it cannot resume", () => {
    allow(resumePlanOf({ retriedStepIds: ["agent"] }));
    const agent = stepResult({
      id: "agent",
      session: sessionRecord({ effects: { tools: "observed", calls: 2 } }),
    });

    expect(automaticResumeDecision(factsOf([agent]), 1)).toBe("effect_unknown");
  });
});

describe("automaticResumeDecision commands", () => {
  it("continues the native session of every retried node", () => {
    allow(
      resumePlanOf({
        retriedStepIds: ["a", "b"],
        resumeSessions: { a: "1", group: "2" },
      }),
    );
    const a = stepResult({ id: "a", session: sessionRecord() });
    const b = stepResult({
      id: "b",
      groupId: "group",
      session: sessionRecord(),
    });
    const facts = factsOf([a, b], { loops: [loopRun({ id: "other" })] });

    expect(automaticResumeDecision(facts, 2)).toEqual({
      action: "resume",
      mode: "native_resume",
      revision: 1,
      reviewedStepIds: ["a", "b"],
      idempotencyKey: "automatic-resume:run-1:2",
    });
  });

  it("opens a new session where no tool ran", () => {
    allow(resumePlanOf({ retriedStepIds: ["agent"] }));
    const agent = stepResult({ id: "agent", session: sessionRecord() });

    expect(automaticResumeDecision(factsOf([agent]), 1)).toMatchObject({
      mode: "new_session",
      reviewedStepIds: ["agent"],
    });
  });

  it("opens a new session when nothing is retried", () => {
    allow(resumePlanOf());

    expect(automaticResumeDecision(factsOf(), 1)).toMatchObject({
      mode: "new_session",
      reviewedStepIds: [],
    });
  });
});

interface Probe {
  readonly service: AgentPlanAutoResume;
  readonly pending: ReturnType<
    typeof vi.fn<AgentPlanRunRepository["pendingAutomaticResumes"]>
  >;
  readonly find: ReturnType<typeof vi.fn<AgentPlanRunRepository["find"]>>;
  readonly update: ReturnType<typeof vi.fn<AgentPlanRunRepository["update"]>>;
  readonly automaticResume: ReturnType<
    typeof vi.fn<AgentPlanRecoveryService["automaticResume"]>
  >;
  readonly isShuttingDown: ReturnType<
    typeof vi.fn<AgentPlanRunEngine["isShuttingDown"]>
  >;
  readonly actions: AgentPlanRecoveryActions;
}

function recoveryActions(facts: RecoveryFacts): AgentPlanRecoveryActions {
  const unavailable = async (): Promise<never> => {
    throw new Error("Outside this test's execution boundary");
  };
  const transaction: DatabaseTransaction = {
    execute: unavailable,
    query: async () => [],
  };
  const database = {
    query: transaction.query,
    transaction: async <Result>(
      work: (connection: DatabaseTransaction) => Promise<Result>,
    ): Promise<Result> => work(transaction),
  };
  const actions = new AgentPlanRecoveryActions({
    runs: { run: unavailable },
    access: { require: unavailable },
    preparation: { prepare: unavailable },
    engine: { startRecovered: unavailable },
    workspaceLocks: { release: unavailable },
    planRuns: {
      latest: unavailable,
      hasReservation: unavailable,
      release: unavailable,
    },
    executions: new AgentPlanRecoveryExecutionRepository(database),
    checkpoints: { list: unavailable, append: unavailable },
  });
  vi.spyOn(actions, "facts").mockResolvedValue({
    facts,
    snapshot: { plan: savedPlan(), steps: [] },
  });
  return actions;
}

function probe(): Probe {
  const pending = vi.fn<AgentPlanRunRepository["pendingAutomaticResumes"]>();
  const find = vi.fn<AgentPlanRunRepository["find"]>();
  const update = vi.fn<AgentPlanRunRepository["update"]>();
  const automaticResume = vi.fn<AgentPlanRecoveryService["automaticResume"]>();
  const isShuttingDown = vi.fn<AgentPlanRunEngine["isShuttingDown"]>();
  isShuttingDown.mockReturnValue(false);
  const service = new AgentPlanAutoResume({
    runs: { pendingAutomaticResumes: pending, find, update },
    recovery: { automaticResume },
    engine: { isShuttingDown },
  });
  return {
    service,
    pending,
    find,
    update,
    automaticResume,
    isShuttingDown,
    actions: recoveryActions(factsOf()),
  };
}

function interrupted(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return runOf({
    id: "run-1",
    recovery: { state: "interrupted", requiresReconciliation: true },
    steps: [stepResult({ id: "failed", status: "failed", error: INTERRUPTED })],
    ...overrides,
  });
}

const STARTED: AgentPlanRecoveryResult = {
  commandId: "command",
  revision: 2,
  outcome: "started",
};

describe("AgentPlanAutoResume start", () => {
  it("logs and survives a failing search for pending runs", async () => {
    const { service, pending } = probe();
    const failure = new Error("database down");
    pending.mockRejectedValue(failure);

    await expect(service.start()).resolves.toBeUndefined();

    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanAutoResume", failure);
  });

  it("does nothing without pending runs", async () => {
    const { service, pending, automaticResume } = probe();
    pending.mockResolvedValue([]);

    await service.start();

    expect(automaticResume).not.toHaveBeenCalled();
  });
});

describe("AgentPlanAutoResume continuation", () => {
  it("waits, decides on the current facts and records the start", async () => {
    const { service, pending, find, update, automaticResume, actions } =
      probe();
    const run = interrupted();
    pending.mockResolvedValue([run]);
    find.mockResolvedValue(run);
    allow(resumePlanOf());
    automaticResume.mockImplementation(async (decide) => {
      expect(await decide(actions)).toMatchObject({
        idempotencyKey: "automatic-resume:run-1:1",
      });
      return STARTED;
    });

    await service.start();

    expect(wait).toHaveBeenCalledWith(10_000, undefined, { ref: false });
    expect(automaticResume).toHaveBeenCalledWith(expect.any(Function), {
      userId: "executor",
      runId: "run-1",
      automaticAttempt: 1,
    });
    expect(update).toHaveBeenCalledWith({
      ...run,
      recovery: { ...run.recovery, automaticResume: { state: "started" } },
    });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
        metadata: { state: "started", reason: null, attempts: 1 },
      }),
    );
  });

  it("records why the run did not continue and names the attempts on its failed nodes", async () => {
    const { service, pending, find, update, automaticResume } = probe();
    const failed = stepResult({
      id: "failed",
      status: "failed",
      error: INTERRUPTED,
    });
    const terminal = stepResult({
      id: "terminal",
      status: "failed",
      error: "unclassified",
    });
    const done = stepResult({ id: "done", status: "succeeded" });
    const run = interrupted({
      origin: {
        kind: "resume",
        runId: "earlier",
        mode: "new_session",
        checkpointVersion: null,
        reusedStepIds: [],
        retriedStepIds: [],
        reviewedStepIds: [],
        automaticAttempt: 1,
        requestedAt: "2026-01-01T00:00:00.000Z",
      },
      steps: [failed, terminal, done],
    });
    pending.mockResolvedValue([run]);
    find.mockResolvedValue(run);
    automaticResume.mockResolvedValue("plan_changed");

    await service.start();

    expect(wait).toHaveBeenCalledWith(60_000, undefined, { ref: false });
    const [stored] = update.mock.calls[0] ?? [];
    expect(stored?.recovery?.automaticResume).toEqual({
      state: "stopped",
      reason: "plan_changed",
    });
    expect(stored?.steps[0]?.failureStop).toMatchObject({
      failureClass: "infrastructure",
      attempts: 2,
      totalAttempts: 2,
    });
    expect(stored?.steps[1]?.failureStop).toMatchObject({
      failureClass: "open",
      attempts: 1,
      totalAttempts: 1,
    });
    expect(stored?.steps[2]).toBe(done);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        metadata: { state: "stopped", reason: "plan_changed", attempts: 2 },
      }),
    );
  });
});

describe("AgentPlanAutoResume stopping", () => {
  it("stops without any attempt once the budget is used up", async () => {
    const { service, pending, find, update, automaticResume } = probe();
    const budget = PLAN_BLOCKER_RETRIES.infrastructure;
    const run = interrupted({
      origin: {
        kind: "resume",
        runId: "earlier",
        mode: null,
        checkpointVersion: null,
        reusedStepIds: [],
        retriedStepIds: [],
        reviewedStepIds: [],
        automaticAttempt: budget,
        requestedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    pending.mockResolvedValue([run]);
    find.mockResolvedValue(run);

    await service.start();

    expect(automaticResume).not.toHaveBeenCalled();
    expect(update.mock.calls[0]?.[0].recovery?.automaticResume).toEqual({
      state: "stopped",
      reason: "exhausted",
    });
    expect(update.mock.calls[0]?.[0].steps[0]?.failureStop).toMatchObject({
      attempts: budget + 1,
    });
  });

  it("leaves the run pending when the server is stopping during the wait", async () => {
    const { service, pending, find, update, automaticResume, isShuttingDown } =
      probe();
    pending.mockResolvedValue([interrupted()]);
    isShuttingDown.mockReturnValue(true);

    await service.start();

    expect(automaticResume).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("does not write an outcome the run has no record for", async () => {
    const { service, pending, find, update, automaticResume } = probe();
    pending.mockResolvedValue([interrupted(), interrupted({ id: "run-2" })]);
    automaticResume.mockResolvedValue(STARTED);
    find.mockResolvedValueOnce(null);
    find.mockResolvedValueOnce(runOf({ id: "run-2" }));

    await service.start();

    expect(update).not.toHaveBeenCalled();
    expect(withLogContext).not.toHaveBeenCalled();
  });
});

describe("AgentPlanAutoResume failure", () => {
  async function failWith(error: unknown): Promise<Probe> {
    const subject = probe();
    const run = interrupted();
    subject.pending.mockResolvedValue([run]);
    subject.find.mockResolvedValue(run);
    subject.automaticResume.mockRejectedValue(error);
    await subject.service.start();
    return subject;
  }

  function recordedReason(subject: Probe): string | undefined {
    return subject.update.mock.calls[0]?.[0].recovery?.automaticResume?.reason;
  }

  it("records the code of a recovery error", async () => {
    const failure = new AgentPlanRecoveryError("cleanup_unconfirmed");

    const subject = await failWith(failure);

    expect(recordedReason(subject)).toBe("cleanup_unconfirmed");
    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanAutoResume", failure);
  });

  it("records the code of an agent error", async () => {
    const subject = await failWith(new AgentError("plan_access_denied"));

    expect(recordedReason(subject)).toBe("plan_access_denied");
  });

  it("records a generic code for any other error", async () => {
    const subject = await failWith(new Error("unexpected"));

    expect(recordedReason(subject)).toBe("plan_step_failed");
  });

  it("only logs when the outcome cannot be recorded either", async () => {
    const subject = probe();
    const recordFailure = new Error("write failed");
    subject.pending.mockResolvedValue([interrupted()]);
    subject.find.mockRejectedValue(recordFailure);
    subject.automaticResume.mockRejectedValue(new Error("unexpected"));

    await subject.service.start();

    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanAutoResume",
      recordFailure,
    );
  });

  it("stays silent about a failure caused by the shutdown", async () => {
    const subject = probe();
    subject.pending.mockResolvedValue([interrupted()]);
    subject.automaticResume.mockImplementation(async () => {
      subject.isShuttingDown.mockReturnValue(true);
      throw new Error("engine stopped");
    });

    await subject.service.start();

    expect(logCaughtError).not.toHaveBeenCalled();
    expect(subject.update).not.toHaveBeenCalled();
  });
});
