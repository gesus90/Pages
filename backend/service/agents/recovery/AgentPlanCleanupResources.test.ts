import { describe, expect, it } from "vitest";

import { planCleanupResources } from "./AgentPlanCleanupResources";
import {
  loopIteration,
  loopRun,
  loopSession,
  remoteExecution,
  runOf,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./AgentPlanRecoveryTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanRemoteProgress } from "@/definition/AgentPlanExecution";

function remoteProgress(
  closeout: AgentPlanRemoteProgress["closeout"],
): AgentPlanRemoteProgress {
  return {
    jobId: "00000000-0000-4000-8000-000000000010",
    sessionId: "00000000-0000-4000-8000-000000000011",
    status: "running",
    startedAt: null,
    endedAt: null,
    closeout,
  };
}

function resourcesOf(
  step: AgentPlanStepResult,
): ReturnType<typeof planCleanupResources> {
  return planCleanupResources(runOf({ steps: [step] }));
}

describe("planCleanupResources for steps", () => {
  it("names a remote attempt whose closeout is pending or failed", () => {
    const pending = stepResult({ remote: remoteProgress("pending") });
    const failed = stepResult({
      id: "failed",
      remote: remoteProgress("failed"),
    });

    expect(planCleanupResources(runOf({ steps: [pending, failed] }))).toEqual([
      { stepId: "step", kind: "remote_attempt", closeout: "pending" },
      { stepId: "failed", kind: "remote_attempt", closeout: "failed" },
    ]);
  });

  it("calls a remote attempt without any record unknown", () => {
    const step = stepResult({
      status: "running",
      execution: remoteExecution(),
    });

    expect(resourcesOf(step)).toEqual([
      { stepId: "step", kind: "remote_attempt", closeout: "unknown" },
    ]);
  });

  it("ignores a remote attempt that is confirmed", () => {
    expect(
      resourcesOf(
        stepResult({
          execution: remoteExecution(),
          remote: remoteProgress("confirmed"),
        }),
      ),
    ).toEqual([]);
  });

  it("ignores a remote step that has no unconfirmed closeout", () => {
    const step = stepResult({
      execution: remoteExecution(),
      status: "waiting",
    });

    expect(resourcesOf(step)).toEqual([]);
  });

  it("names a local script with a pending or failed closeout", () => {
    const pending = stepResult({ script: scriptRun({ closeout: "pending" }) });
    const failed = stepResult({
      id: "failed",
      script: scriptRun({ closeout: "failed" }),
    });

    expect(planCleanupResources(runOf({ steps: [pending, failed] }))).toEqual([
      { stepId: "step", kind: "local_script", closeout: "pending" },
      { stepId: "failed", kind: "local_script", closeout: "failed" },
    ]);
  });

  it("names a local session with a pending or failed closeout", () => {
    const pending = stepResult({
      session: sessionRecord({ closeout: "pending" }),
    });
    const failed = stepResult({
      id: "failed",
      session: sessionRecord({ closeout: "failed" }),
    });

    expect(planCleanupResources(runOf({ steps: [pending, failed] }))).toEqual([
      { stepId: "step", kind: "local_session", closeout: "pending" },
      { stepId: "failed", kind: "local_session", closeout: "failed" },
    ]);
  });

  it("ignores local work that is confirmed and steps without work", () => {
    const script = stepResult({ script: scriptRun() });
    const session = stepResult({ id: "session", session: sessionRecord() });
    const idle = stepResult({ id: "idle" });

    expect(
      planCleanupResources(runOf({ steps: [script, session, idle] })),
    ).toEqual([]);
  });
});

describe("planCleanupResources for loops", () => {
  it("ignores a loop that has nothing open", () => {
    const loop = loopRun({ sessions: [loopSession()] });

    expect(planCleanupResources(runOf({ loops: [loop] }))).toEqual([]);
  });

  it("calls a loop with an open session unknown", () => {
    const loop = loopRun({ sessions: [loopSession({ state: "open" })] });

    expect(planCleanupResources(runOf({ loops: [loop] }))).toEqual([
      { stepId: "loop", kind: "loop", closeout: "unknown" },
    ]);
  });

  it("calls a loop with a session that has no instance unknown", () => {
    const loop = loopRun({ sessions: [loopSession({ instanceId: null })] });

    expect(planCleanupResources(runOf({ loops: [loop] }))).toEqual([
      { stepId: "loop", kind: "loop", closeout: "unknown" },
    ]);
  });

  it("reports pending cleanup of the loop or of one session", () => {
    const byLoop = loopRun({ cleanup: "pending" });
    const bySession = loopRun({
      id: "other",
      sessions: [loopSession({ closeout: "pending" })],
    });

    expect(planCleanupResources(runOf({ loops: [byLoop, bySession] }))).toEqual(
      [
        { stepId: "loop", kind: "loop", closeout: "pending" },
        { stepId: "other", kind: "loop", closeout: "pending" },
      ],
    );
  });

  it("lets a failure override a pending closeout", () => {
    const byLoop = loopRun({ cleanup: "failed" });
    const bySession = loopRun({
      id: "other",
      cleanup: "pending",
      sessions: [loopSession({ closeout: "failed" })],
    });

    expect(planCleanupResources(runOf({ loops: [byLoop, bySession] }))).toEqual(
      [
        { stepId: "loop", kind: "loop", closeout: "failed" },
        { stepId: "other", kind: "loop", closeout: "failed" },
      ],
    );
  });

  it("reads the members of loop iterations as steps", () => {
    const member = stepResult({
      id: "member",
      session: sessionRecord({ closeout: "pending" }),
    });
    const loop = loopRun({ iterations: [loopIteration({ nodes: [member] })] });

    expect(planCleanupResources(runOf({ loops: [loop] }))).toEqual([
      { stepId: "member", kind: "local_session", closeout: "pending" },
    ]);
  });

  it("lists identical resources only once", () => {
    const step = stepResult({ session: sessionRecord({ closeout: "failed" }) });
    const loop = loopRun({ iterations: [loopIteration({ nodes: [step] })] });

    expect(
      planCleanupResources(runOf({ steps: [step], loops: [loop] })),
    ).toEqual([{ stepId: "step", kind: "local_session", closeout: "failed" }]);
  });
});
