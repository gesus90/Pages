import { describe, expect, it } from "vitest";

import {
  evaluateForcedRelease,
  forcedReleaseDigest,
  forcedReleaseLogMessage,
  obstacleRefusals,
  storedCloseouts,
} from "./AgentPlanForcedReleaseEvaluation";
import {
  loopIteration,
  loopRun,
  loopSession,
  remoteExecution,
  runOf,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type { ForcedReleaseObstacles } from "@/backend/database/repositories/agent/AgentPlanForcedLockReleaseRepository";
import type {
  ForcedReleaseRunnerFact,
  ForcedReleaseStoredState,
} from "@/definition/AgentPlanForcedRelease";
import type { ForcedReleaseEvaluationInput } from "./AgentPlanForcedReleaseEvaluation";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const NONE: ForcedReleaseObstacles = {
  leases: [],
  owners: [],
  cleanups: [],
  apiCleanups: [],
  commands: [],
};

function factOf(
  overrides: Partial<ForcedReleaseRunnerFact> = {},
): ForcedReleaseRunnerFact {
  return {
    stepId: "step",
    attemptId: "attempt",
    jobId: "job",
    isReachable: true,
    jobStatus: "completed",
    runnerCloseout: "confirmed",
    isStatusClear: true,
    process: "ended",
    scope: "ended",
    ...overrides,
  };
}

function storedOf(
  overrides: Partial<ForcedReleaseStoredState> = {},
): ForcedReleaseStoredState {
  return {
    kind: "runner_job",
    stepId: "step",
    attemptId: "attempt",
    jobId: "job",
    closeout: "unknown",
    ...overrides,
  };
}

function inputOf(
  overrides: Partial<ForcedReleaseEvaluationInput> = {},
): ForcedReleaseEvaluationInput {
  return {
    run: runOf(),
    isEngineActive: false,
    obstacles: NONE,
    localWriter: null,
    stored: [],
    facts: [],
    ...overrides,
  };
}

describe("storedCloseouts", () => {
  it("lists claims, uncovered remote attempts and loops", () => {
    const run = {
      ...runOf({
        steps: [
          stepResult({
            id: "claimed",
            session: sessionRecord({
              runnerOwned: true,
              attemptId: "first",
            }),
          }),
          stepResult({
            id: "session",
            session: sessionRecord({
              runnerOwned: true,
              attemptId: "s",
              closeout: "not_needed",
            }),
          }),
          stepResult({
            id: "script",
            script: scriptRun({
              runnerJob: double({ jobId: "j", attemptId: "c" }),
              closeout: "failed",
            }),
          }),
          stepResult({
            id: "remote",
            execution: remoteExecution(),
            remote: double({ closeout: "pending" }),
          }),
          stepResult({
            id: "owned",
            script: scriptRun({ runnerOwned: true, attemptId: "o" }),
          }),
          stepResult({ id: "local", session: sessionRecord() }),
        ],
        loops: [
          loopRun({
            id: "failed-cleanup",
            cleanup: "failed",
            iterations: [loopIteration()],
          }),
          loopRun({
            id: "failed-session",
            sessions: [loopSession({ closeout: "failed" })],
          }),
          loopRun({ id: "pending-cleanup", cleanup: "pending" }),
          loopRun({
            id: "open",
            sessions: [loopSession({ state: "open" })],
          }),
          loopRun({
            id: "unnamed",
            sessions: [loopSession({ instanceId: null })],
          }),
          loopRun({
            id: "pending-session",
            sessions: [loopSession({ closeout: "pending" })],
          }),
          loopRun({ id: "done", sessions: [loopSession()] }),
        ],
      }),
      runnerJobs: [
        { stepId: "claimed", attemptId: "first", jobId: "job" },
        {
          stepId: "other",
          attemptId: "x",
          recordingAttemptId: "y",
          jobId: "k",
          closeout: "confirmed",
        },
      ] as never,
    };
    expect(
      storedCloseouts(run).map((entry) => [
        entry.kind,
        entry.stepId,
        entry.closeout,
      ]),
    ).toEqual([
      ["runner_job", "claimed", "unknown"],
      ["runner_job", "other", "confirmed"],
      ["remote_attempt", "session", "confirmed"],
      ["remote_attempt", "script", "failed"],
      ["remote_attempt", "remote", "unknown"],
      ["remote_attempt", "owned", "confirmed"],
      ["loop", "failed-cleanup", "failed"],
      ["loop", "failed-session", "failed"],
      ["loop", "pending-cleanup", "unknown"],
      ["loop", "open", "unknown"],
      ["loop", "unnamed", "unknown"],
      ["loop", "pending-session", "unknown"],
      ["loop", "done", "confirmed"],
    ]);
  });
});

describe("storedCloseouts without identifiers", () => {
  it("names no attempt or job when the step records none", () => {
    const step = stepResult({
      session: sessionRecord({ runnerOwned: true }),
    });
    expect(storedCloseouts(runOf({ steps: [step] }))).toEqual([
      {
        kind: "remote_attempt",
        stepId: "step",
        attemptId: null,
        jobId: null,
        closeout: "confirmed",
      },
    ]);
  });
});

describe("obstacleRefusals", () => {
  it("names each obligation and at most ten of one kind", () => {
    const refusals = obstacleRefusals({
      leases: [
        { stepId: null, instanceId: "a" },
        { stepId: "s", instanceId: "b" },
      ],
      owners: [{ stepId: "s", attemptId: "a", instanceId: "i" }],
      cleanups: [{ runId: "r", blocker: "blocked" }],
      apiCleanups: [{ stepId: "s", attemptId: "a" }],
      commands: Array.from({ length: 12 }, () => ({ action: "stop" })),
    });
    expect(refusals.slice(0, 6)).toEqual([
      { code: "lease_open" },
      { code: "lease_open", stepId: "s" },
      { code: "owner_open", stepId: "s", attemptId: "a" },
      { code: "cleanup_open", detail: "blocked" },
      { code: "api_cleanup_open", stepId: "s", attemptId: "a" },
      { code: "command_open", detail: "stop" },
    ]);
    expect(refusals).toHaveLength(15);
  });
});

describe("evaluateForcedRelease blockers", () => {
  it("allows a run without any limit", () => {
    expect(evaluateForcedRelease(inputOf())).toEqual({
      blockers: [],
      regularRefusal: null,
      requiresUnverifiedConfirmation: false,
    });
  });

  it("blocks an active run and a running engine", () => {
    const active = evaluateForcedRelease(
      inputOf({ run: runOf({ status: "running" }), isEngineActive: true }),
    );
    expect(active.blockers).toEqual([{ code: "run_active" }]);
    expect(active.regularRefusal).toEqual({ code: "run_active" });
    const driven = evaluateForcedRelease(inputOf({ isEngineActive: true }));
    expect(driven.blockers).toEqual([{ code: "engine_active" }]);
    expect(driven.regularRefusal).toEqual({ code: "engine_active" });
  });

  it("blocks an open obligation and a local writer", () => {
    const evaluation = evaluateForcedRelease(
      inputOf({
        obstacles: { ...NONE, commands: [{ action: "stop" }] },
        localWriter: { code: "local_writer_alive" },
      }),
    );
    expect(evaluation.blockers.map((entry) => entry.code)).toEqual([
      "command_open",
      "local_writer_alive",
    ]);
    expect(evaluation.regularRefusal?.code).toBe("command_open");
  });

  it.each<readonly [Partial<ForcedReleaseRunnerFact>, string | undefined]>([
    [{ process: "alive" }, "process_alive"],
    [{ scope: "alive" }, "scope_alive"],
    [{ isReachable: false, jobStatus: null }, undefined],
    [{ jobStatus: "running" }, "job_not_ended"],
    [{ jobStatus: null }, "job_status_unclear"],
    [{ isStatusClear: false }, "job_status_unclear"],
    [{}, undefined],
  ])("judges the fact %j", (overrides, code) => {
    const { blockers } = evaluateForcedRelease(
      inputOf({ facts: [factOf(overrides)] }),
    );
    expect(blockers[0]?.code).toBe(code);
  });

  it("leaves out an unknown job identifier", () => {
    const { blockers } = evaluateForcedRelease(
      inputOf({ facts: [factOf({ jobId: null, process: "alive" })] }),
    );
    expect(blockers).toEqual([
      { code: "process_alive", stepId: "step", attemptId: "attempt" },
    ]);
  });
});

describe("evaluateForcedRelease confirmation", () => {
  it("names the open closeout the regular release refuses", () => {
    expect(
      evaluateForcedRelease(inputOf({ stored: [storedOf()] })).regularRefusal,
    ).toEqual({
      code: "closeout_unconfirmed",
      stepId: "step",
      attemptId: "attempt",
      jobId: "job",
      detail: "unknown",
    });
    expect(
      evaluateForcedRelease(
        inputOf({ stored: [storedOf({ attemptId: null, jobId: null })] }),
      ).regularRefusal,
    ).toEqual({
      code: "closeout_unconfirmed",
      stepId: "step",
      detail: "unknown",
    });
  });

  it.each<
    readonly [
      ForcedReleaseStoredState,
      readonly ForcedReleaseRunnerFact[],
      boolean,
    ]
  >([
    [storedOf({ closeout: "confirmed" }), [], false],
    [storedOf(), [factOf()], false],
    [storedOf(), [factOf({ attemptId: "other" })], true],
    [storedOf(), [factOf({ isReachable: false })], true],
    [storedOf(), [factOf({ isStatusClear: false })], true],
    [storedOf(), [factOf({ jobStatus: null })], true],
    [storedOf(), [factOf({ jobStatus: "running" })], true],
    [storedOf({ kind: "loop" }), [], true],
    [storedOf({ kind: "loop" }), [factOf()], false],
    [
      storedOf({ kind: "loop" }),
      [factOf(), factOf({ isReachable: false })],
      true,
    ],
  ])("needs the confirmation for %j with %j: %s", (entry, facts, needed) => {
    expect(
      evaluateForcedRelease(inputOf({ stored: [entry], facts }))
        .requiresUnverifiedConfirmation,
    ).toBe(needed);
  });
});

describe("digest and log line", () => {
  const base = {
    actorId: "admin",
    planId: "plan",
    runId: "run",
    resources: ["b", "a"],
    stored: [],
    facts: [],
  };

  it("ignores the order of resources and binds the requester", () => {
    expect(forcedReleaseDigest(base)).toMatch(/^[a-f0-9]{64}$/u);
    expect(forcedReleaseDigest(base)).toBe(
      forcedReleaseDigest({ ...base, resources: ["a", "b"] }),
    );
    expect(forcedReleaseDigest(base)).not.toBe(
      forcedReleaseDigest({ ...base, actorId: "other" }),
    );
  });

  const entry = {
    planId: "plan",
    runId: "run",
    workspaceId: "ws",
    resources: ["ws"],
    reason: "stale",
    isUnverifiedEndConfirmed: false,
    storedCloseouts: [],
    runnerFacts: [],
  };

  it("says that nothing was recorded", () => {
    const line = forcedReleaseLogMessage("ui", "admin", entry);
    expect(line).toContain("Stored closeout: none. Runner facts: none.");
    expect(line).not.toContain("could not be verified");
  });

  it("records closeouts, facts and the confirmation within the limit", () => {
    const line = forcedReleaseLogMessage("mcp", "admin", {
      ...entry,
      isUnverifiedEndConfirmed: true,
      storedCloseouts: [storedOf()],
      runnerFacts: [
        factOf(),
        factOf({ jobStatus: null, runnerCloseout: null }),
      ],
    });
    expect(line).toContain("runner_job step: unknown");
    expect(line).toContain("job completed, closeout confirmed");
    expect(line).toContain("job runner not reachable, closeout unknown");
    expect(line).toContain("could not be verified");
    expect(
      forcedReleaseLogMessage("ui", "admin", {
        ...entry,
        reason: "word ".repeat(2_000),
      }).length,
    ).toBeLessThanOrEqual(3_000);
  });
});
