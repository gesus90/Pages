import { describe, expect, it } from "vitest";

import { AGENT_ACCESS_POLICY_VERSION } from "@/definition/AgentAccessMode";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";

import {
  continuedRun,
  nodeModes,
  planResume,
  releaseOption,
  restartOption,
  restartScriptReview,
  resumedLoopRuns,
  resumeOption,
  resumeSessionMode,
  reviewedRetries,
} from "./AgentPlanRecoveryPlanning";
import {
  scenarioExecution,
  scenarioIteration,
  scenarioLoop,
  scenarioPlan,
  scenarioRun,
  scenarioScript,
  scenarioSession,
  scenarioStep,
} from "./RecoveryCleanupScenarioFixture";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanRecoveryExecution } from "@/definition/AgentPlanRecovery";
import type { RecoveryFacts, ResumePlan } from "./AgentPlanRecoveryPlanning";

const REMOTE_JOB = "00000000-0000-4000-8000-000000000002";

function facts(overrides: Partial<RecoveryFacts> = {}): RecoveryFacts {
  const run = overrides.run ?? scenarioRun();
  return {
    run,
    isEngineActive: false,
    plan: scenarioPlan(),
    latest: run,
    isReserved: true,
    checkpoints: [],
    executions: [],
    agentStepIds: [],
    groupIds: [],
    ...overrides,
  };
}

function execution(targetRunId: string | null): AgentPlanRecoveryExecution {
  return {
    id: "execution",
    runId: "run-1",
    userId: "executor",
    action: "resume",
    targetRunId,
    origin: null,
    revision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function resumePlan(overrides: Partial<ResumePlan> = {}): ResumePlan {
  return {
    reused: [],
    retriedStepIds: [],
    unverifiedStepIds: [],
    resumeSessions: {},
    canResumeNatively: false,
    ...overrides,
  };
}

const NATIVE = {
  runner: "codex_cli" as const,
  sessionId: "native-1",
  continuationCapabilities: {
    canResume: true,
    canLoad: false,
    adapter: "codex",
  },
  effective: { accessPolicy: `full v${AGENT_ACCESS_POLICY_VERSION}` },
};

describe("continuedRun", () => {
  it("names the first target run that exists", () => {
    expect(continuedRun([execution(null), execution("next")])).toBe("next");
    expect(continuedRun([execution(null)])).toBeNull();
    expect(continuedRun([])).toBeNull();
  });
});

describe("restartScriptReview", () => {
  it("lists scripts and remote script launches only", () => {
    const run = scenarioRun({
      steps: [
        scenarioStep("local", { script: scenarioScript("s") }),
        scenarioStep("remote", {
          execution: scenarioExecution({ kind: "local" }, "script"),
          remote: {
            jobId: REMOTE_JOB,
            sessionId: REMOTE_JOB,
            status: "lost",
            startedAt: null,
            endedAt: null,
            closeout: "pending",
            launchId: REMOTE_JOB,
          },
        }),
        scenarioStep("noLaunch", {
          execution: scenarioExecution({ kind: "local" }, "script"),
        }),
        scenarioStep("agent", {
          execution: scenarioExecution({ kind: "local" }),
        }),
        scenarioStep("plain"),
      ],
    });
    expect(restartScriptReview(run)).toEqual(["local", "remote"]);
  });
});

describe("restartOption", () => {
  it("blocks read-only plans and superseded runs", () => {
    expect(
      restartOption(facts({ plan: scenarioPlan({ canEdit: false }) })),
    ).toEqual({
      available: false,
      reason: "plan_read_only",
    });
    expect(
      restartOption(facts({ latest: scenarioRun({ id: "newer" }) })).reason,
    ).toBe("superseded");
    expect(restartOption(facts({ latest: null }))).toEqual({
      available: true,
      reason: null,
    });
    expect(restartOption(facts()).available).toBe(true);
  });
});

describe("resumeOption", () => {
  const plan = resumePlan();

  it("returns the restart block first", () => {
    const blocked = resumeOption(
      facts({ plan: scenarioPlan({ canEdit: false }) }),
      plan,
    );
    expect(blocked.reason).toBe("plan_read_only");
  });

  it("blocks by the state of the run", () => {
    const active = (run: AgentPlanRun): RecoveryFacts =>
      facts({ run, latest: run });
    expect(
      resumeOption(active(scenarioRun({ status: "running" })), plan).reason,
    ).toBe("run_active");
    const codex = scenarioRun({
      steps: [scenarioStep("a", { session: scenarioSession("i") })],
    });
    expect(
      resumeOption(
        facts({ run: codex, latest: codex, isEngineActive: undefined }),
        plan,
      ).reason,
    ).toBe("run_active");
    expect(
      resumeOption(
        facts({ run: codex, latest: codex, isEngineActive: true }),
        plan,
      ).reason,
    ).toBe("run_active");
    expect(
      resumeOption(facts({ run: codex, latest: codex }), plan).available,
    ).toBe(true);
    expect(
      resumeOption(active(scenarioRun({ status: "succeeded" })), plan).reason,
    ).toBe("succeeded");
    expect(
      resumeOption(active(scenarioRun({ stopRequested: true })), plan).reason,
    ).toBe("cancelled_by_user");
    expect(
      resumeOption(active(scenarioRun({ status: "cancelled" })), plan).reason,
    ).toBe("cancelled_by_user");
    expect(
      resumeOption(facts({ executions: [execution("next")] }), plan).reason,
    ).toBe("already_continued");
  });

  it("blocks when a newer run is active or the history does not match", () => {
    const run = scenarioRun();
    expect(
      resumeOption(
        facts({ run, latest: scenarioRun({ id: "newer", status: "running" }) }),
        plan,
      ).reason,
    ).toBe("superseded");
    expect(
      resumeOption(facts({ run, latest: scenarioRun({ id: "newer" }) }), plan)
        .reason,
    ).toBe("superseded");
    expect(
      resumeOption(facts(), resumePlan({ unverifiedStepIds: ["x"] })).reason,
    ).toBe("checkpoint_mismatch");
    expect(resumeOption(facts(), plan)).toEqual({
      available: true,
      reason: null,
    });
  });
});

describe("releaseOption", () => {
  it("requires rights, an ended run and a reservation", () => {
    const own = scenarioPlan({ ownerId: "executor" });
    expect(releaseOption(facts({ plan: scenarioPlan() })).reason).toBe(
      "plan_read_only",
    );
    expect(
      releaseOption(facts({ plan: own, isEngineActive: true })).reason,
    ).toBe("run_active");
    expect(
      releaseOption(facts({ plan: own, isEngineActive: undefined })).reason,
    ).toBe("run_active");
    const running = scenarioRun({ status: "running" });
    expect(releaseOption(facts({ plan: own, run: running })).reason).toBe(
      "run_active",
    );
    expect(releaseOption(facts({ plan: own, isReserved: false })).reason).toBe(
      "nothing_to_release",
    );
    expect(releaseOption(facts({ plan: own })).available).toBe(true);
  });
});

describe("planResume", () => {
  it("separates results, started work and native sessions", () => {
    const run = scenarioRun({
      steps: [
        scenarioStep("done", { status: "succeeded" }),
        scenarioStep("skip", { status: "skipped" }),
        scenarioStep("group", { status: "succeeded" }),
        scenarioStep("agent", {
          groupId: "g",
          session: scenarioSession("i1", NATIVE),
        }),
        scenarioStep("solo", { session: scenarioSession("i2", NATIVE) }),
        scenarioStep("api", {
          session: scenarioSession("i3", { runner: "api" }),
        }),
        scenarioStep("fresh", { session: scenarioSession("i4") }),
        scenarioStep("nosession"),
        scenarioStep("script", { script: scenarioScript("s") }),
        scenarioStep("waiting", { status: "waiting" }),
      ],
    });
    const plan = planResume({
      run,
      checkpoints: [],
      agentStepIds: ["agent", "solo", "api", "fresh", "nosession"],
      groupIds: ["group"],
    });
    expect(plan.reused.map((step) => step.id)).toEqual(["done", "skip"]);
    expect(plan.retriedStepIds).toEqual([
      "agent",
      "solo",
      "api",
      "fresh",
      "script",
    ]);
    expect(plan.resumeSessions).toEqual({
      g: "native-1",
      agent: "native-1",
      solo: "native-1",
    });
    expect(plan.canResumeNatively).toBe(true);
    expect(plan.unverifiedStepIds).toEqual([]);
  });
});

describe("planResume with loops", () => {
  it("continues the unfinished iteration of loops", () => {
    const member = scenarioStep("m1", {
      session: scenarioSession("i5", {
        ...NATIVE,
        loop: {
          loopId: "L",
          iteration: 2,
          policy: "reuse",
          role: "continued",
          turn: 2,
          acpSessionId: null,
          nativeSessionId: null,
        },
      }),
    });
    const waiting = scenarioStep("w", { status: "waiting" });
    const loops = [
      scenarioLoop("L", [
        scenarioIteration(1, "succeeded", [
          scenarioStep("m1", { status: "succeeded" }),
        ]),
        scenarioIteration(2, "failed", [
          member,
          scenarioStep("m2", { status: "succeeded" }),
          scenarioStep("m3", { status: "skipped" }),
        ]),
      ]),
      scenarioLoop("done", [scenarioIteration(1, "succeeded", [member])]),
      scenarioLoop("none", [], { count: null }),
      scenarioLoop("empty", []),
      scenarioLoop("script", [
        scenarioIteration(1, "failed", [
          waiting,
          scenarioStep("sc", { script: scenarioScript("s2") }),
        ]),
      ]),
      scenarioLoop("plain", [scenarioIteration(1, "failed", [waiting])]),
    ];
    const run = scenarioRun({
      loops,
      steps: ["L", "done", "none", "empty", "script", "plain", "other"].map(
        (id) => scenarioStep(id, { status: "waiting" }),
      ),
    });
    const plan = planResume({
      run,
      checkpoints: [],
      agentStepIds: ["L", "m1", "m2", "w"],
      groupIds: [],
    });
    expect(plan.retriedStepIds).toEqual(["L", "script", "m1", "w", "sc"]);
    expect(plan.resumeSessions).toEqual({
      "L/m1#2": "native-1",
      m1: "native-1",
    });
    expect(plan.canResumeNatively).toBe(true);
  });

  it("starts new sessions when no native session exists", () => {
    const plan = planResume({
      run: scenarioRun(),
      checkpoints: [],
      agentStepIds: [],
      groupIds: [],
    });
    expect(plan).toMatchObject({
      retriedStepIds: [],
      canResumeNatively: false,
    });
  });
});

describe("resumeSessionMode", () => {
  it("honors, derives or rejects the requested mode", () => {
    const native = { canResumeNatively: true };
    const none = { canResumeNatively: false };
    expect(() => resumeSessionMode(native, "live")).toThrow(
      AgentPlanRecoveryError,
    );
    expect(() => resumeSessionMode(none, "native_resume")).toThrow(
      expect.objectContaining({ code: "native_resume_unavailable" }),
    );
    expect(resumeSessionMode(native, "native_resume")).toBe("native_resume");
    expect(resumeSessionMode(native, "new_session")).toBe("new_session");
    expect(resumeSessionMode(native, undefined)).toBe("native_resume");
    expect(resumeSessionMode(none, undefined)).toBe("new_session");
  });
});

describe("reviewedRetries", () => {
  const plan = { retriedStepIds: ["a", "b"] };

  it("accepts a confirmation, complete reviews and rejects gaps", () => {
    expect(reviewedRetries(plan, { confirmContinue: true })).toEqual([
      "a",
      "b",
    ]);
    expect(reviewedRetries(plan, { reviewedStepIds: ["a", "b", "c"] })).toEqual(
      ["a", "b", "c"],
    );
    expect(() => reviewedRetries(plan, { reviewedStepIds: ["a"] })).toThrow(
      expect.objectContaining({ code: "review_required" }),
    );
    expect(() => reviewedRetries(plan, {})).toThrow(AgentPlanRecoveryError);
    expect(reviewedRetries({ retriedStepIds: [] }, {})).toEqual([]);
  });
});

describe("nodeModes", () => {
  const nativeMode = (
    step: Parameters<typeof nodeModes>[0],
    isLoop = false,
  ): ReturnType<typeof nodeModes>[number] | undefined =>
    nodeModes(step, isLoop)[1];

  it("names why the native session cannot continue", () => {
    expect(nativeMode(scenarioStep("a"), true)?.reason).toBe("loop_session");
    expect(nativeMode(scenarioStep("a"))?.reason).toBe("session_unknown");
    expect(
      nativeMode(scenarioStep("a", { session: scenarioSession("i") }))?.reason,
    ).toBe("session_unknown");
    expect(
      nativeMode(
        scenarioStep("a", {
          session: scenarioSession("i", { sessionId: "s" }),
        }),
      )?.reason,
    ).toBe("capabilities_unknown");
    expect(
      nativeMode(
        scenarioStep("a", {
          session: scenarioSession("i", {
            sessionId: "s",
            continuationCapabilities: {
              canResume: false,
              canLoad: false,
              adapter: "x",
            },
          }),
        }),
      ),
    ).toEqual({
      mode: "native_resume",
      available: false,
      reason: "native_capability_unavailable",
    });
    const modes = nodeModes(
      scenarioStep("a", { session: scenarioSession("i", NATIVE) }),
      false,
    );
    expect(modes).toEqual([
      { mode: "live", available: false, reason: "session_not_available" },
      { mode: "native_resume", available: true, reason: null },
      { mode: "new_session", available: true, reason: null },
    ]);
  });
});

describe("resumedLoopRuns", () => {
  it("pauses unfinished work and keeps finished results", () => {
    const done = scenarioStep("done", { status: "succeeded" });
    const skipped = scenarioStep("skipped", { status: "skipped" });
    const grouped = scenarioStep("grouped", {
      groupId: "g",
      output: "text",
      error: "bad",
    });
    const plain = scenarioStep("plain", { output: "text", error: "bad" });
    const open = scenarioLoop("open", [
      scenarioIteration(1, "succeeded", [done]),
      scenarioIteration(2, "failed", [done, skipped, grouped, plain]),
    ]);
    const finished = scenarioLoop("finished", [
      scenarioIteration(1, "succeeded", [done]),
    ]);
    const empty = scenarioLoop("empty", []);
    const reused = scenarioLoop("reused", [
      scenarioIteration(1, "failed", [plain]),
    ]);
    const unresolved = scenarioLoop("unresolved", [], { count: null });
    const result = resumedLoopRuns(
      [open, finished, empty, reused, unresolved],
      ["reused"],
    );
    expect(result.iterations).toEqual({ open: 2 });
    expect(result.loops.map((loop) => loop.id)).toEqual([
      "open",
      "finished",
      "empty",
      "reused",
    ]);
    expect(result.loops[3]).toBe(reused);
    const resumed = result.loops[0];
    expect(resumed).toMatchObject({
      status: "paused",
      completion: null,
      cleanup: "not_needed",
      endedAt: null,
      error: null,
    });
    expect(resumed?.iterations[0]).toBe(open.iterations[0]);
    const second = resumed?.iterations[1];
    expect(second).toMatchObject({
      status: "paused",
      endedAt: null,
      error: null,
    });
    expect(second?.nodes[0]).toBe(done);
    expect(second?.nodes[1]).toBe(skipped);
    expect(second?.nodes[2]).toEqual({
      id: "grouped",
      groupId: "g",
      name: "grouped",
      status: "paused",
      isBlocked: false,
      cancellation: "none",
      output: null,
      error: null,
    });
    expect(second?.nodes[3]).not.toHaveProperty("groupId");
  });
});
