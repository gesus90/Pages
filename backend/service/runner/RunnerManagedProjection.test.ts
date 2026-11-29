import { describe, expect, it } from "vitest";

import { projectManagedRunnerJob } from "./RunnerManagedProjection";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RunnerJob, RunnerJobResult } from "@/definition/RunnerProtocol";

type Fields = Record<string, unknown>;
type Input = Parameters<typeof projectManagedRunnerJob>[1];

const NOW = "2026-01-01T00:00:00.000Z";

function jobWith(fields: Fields = {}, plan: Fields = {}): RunnerJob {
  return {
    jobId: "job",
    status: "failed",
    plan: {
      managed: true,
      runId: "run",
      planId: "plan",
      stepId: "step",
      attemptId: "attempt",
      ...plan,
    },
    ...fields,
  } as unknown as RunnerJob;
}

function resultWith(fields: Fields = {}): RunnerJobResult {
  return {
    output: "out",
    exitCode: 3,
    signal: "SIGTERM",
    closeout: "confirmed",
    terminal: { sessionId: "terminal" },
    ...fields,
  } as unknown as RunnerJobResult;
}

function runWith(fields: Fields = {}, stepFields: Fields = {}): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    status: "failed",
    stopRequested: false,
    steps: [{ id: "step", status: "running", ...stepFields }],
    ...fields,
  } as unknown as AgentPlanRun;
}

function project(run: AgentPlanRun, input: Partial<Input> = {}): AgentPlanRun {
  return projectManagedRunnerJob(run, {
    connectionId: "c",
    job: jobWith(),
    isDetached: true,
    ...input,
  });
}

function stepOf(run: AgentPlanRun): Fields {
  return run.steps[0] as unknown as Fields;
}

describe("projectManagedRunnerJob ownership", () => {
  it.each([
    ["an unbound job", jobWith({ plan: undefined })],
    ["an unmanaged job", jobWith({}, { managed: false })],
    ["another run", jobWith({}, { runId: "other" })],
    ["another plan", jobWith({}, { planId: "other" })],
  ])("ignores %s", (label, job) => {
    const run = runWith();
    expect(project(run, { job })).toBe(run);
  });

  it("records a new reference with defaults", () => {
    const projected = project(runWith(), { isDetached: false });
    expect(projected.runnerJobs).toEqual([
      {
        connectionId: "c",
        jobId: "job",
        attemptId: "attempt",
        recordingAttemptId: undefined,
        stepId: "step",
        ownerStepId: "step",
        status: "failed",
        closeout: "pending",
      },
    ]);
  });

  it.each([
    ["the result", { result: resultWith({ closeout: "failed" }) }, "failed"],
    [
      "the cancellation",
      { job: jobWith({ cancellation: { closeout: "confirmed" } }) },
      "confirmed",
    ],
    [
      "the outcome",
      { job: jobWith({ outcome: { closeout: "failed" } }) },
      "failed",
    ],
  ])("takes the closeout from %s", (label, input, closeout) => {
    expect(
      project(runWith(), { isDetached: false, ...input }).runnerJobs?.[0]
        ?.closeout,
    ).toBe(closeout);
  });

  it("keeps an explicit owner step", () => {
    const projected = project(runWith(), {
      job: jobWith({}, { ownerStepId: "owner" }),
      isDetached: false,
    });
    expect(projected.runnerJobs?.[0]?.ownerStepId).toBe("owner");
  });

  it("replaces a pending reference of the same identity and keeps others", () => {
    const first = project(runWith(), { isDetached: false });
    const other = { ...first.runnerJobs?.[0], jobId: "other-job" };
    const run = {
      ...first,
      runnerJobs: [other, ...(first.runnerJobs ?? [])],
    } as unknown as AgentPlanRun;
    const projected = project(run, {
      isDetached: false,
      result: resultWith(),
    });
    expect(projected.runnerJobs).toHaveLength(2);
    expect(projected.runnerJobs?.[0]).toBe(other);
    expect(projected.runnerJobs?.[1]?.closeout).toBe("confirmed");
  });

  it("refuses a job that disagrees with the recorded identity", () => {
    const first = project(runWith(), { isDetached: false });
    expect(project(first, { job: jobWith({}, { attemptId: "changed" }) })).toBe(
      first,
    );
  });

  it("keeps confirmed evidence of a recorded job", () => {
    const first = project(runWith(), {
      isDetached: false,
      result: resultWith(),
    });
    const again = project(first, {
      isDetached: false,
      result: resultWith({ closeout: "failed" }),
    });
    expect(again.runnerJobs?.[0]?.closeout).toBe("confirmed");
  });
});

describe("projectManagedRunnerJob detached closeout", () => {
  it.each([
    ["by the caller", { isDetached: true }, runWith()],
    [
      "by a stop request",
      { isDetached: false },
      runWith({ stopRequested: true, status: "running" }),
    ],
    ["by an ended run", { isDetached: false }, runWith()],
  ])("closes a step detached %s", (label, input, run) => {
    const record = {
      attemptId: "recording",
      endedAt: undefined,
    };
    const withSession = {
      ...run,
      steps: [{ id: "step", status: "running", session: record }],
    } as unknown as AgentPlanRun;
    const projected = project(withSession, {
      ...input,
      job: jobWith({}, { recordingAttemptId: "recording" }),
      result: resultWith(),
    });
    expect(stepOf(projected)).toMatchObject({
      status: "failed",
      error: "plan_interrupted",
      output: "out",
    });
  });

  it("leaves attached runs, pending closeouts and missing results to the engine", () => {
    const attached = runWith(
      { status: "running" },
      { session: { attemptId: "recording" } },
    );
    const base = { job: jobWith({}, { recordingAttemptId: "recording" }) };
    expect(
      stepOf(
        project(attached, { ...base, isDetached: false, result: resultWith() }),
      ),
    ).toEqual(stepOf(attached));
    const ended = runWith({}, { session: { attemptId: "recording" } });
    expect(
      stepOf(
        project(ended, {
          ...base,
          result: resultWith({ closeout: undefined }),
        }),
      ),
    ).toEqual(stepOf(ended));
    expect(stepOf(project(ended, base))).toEqual(stepOf(ended));
  });

  it("returns the step when no record belongs to the job", () => {
    const run = runWith(
      {},
      {
        session: { attemptId: "unrelated" },
        script: { attemptId: "unrelated" },
      },
    );
    expect(stepOf(project(run, { result: resultWith() }))).toEqual(stepOf(run));
  });

  it("completes a session record and reports containment", () => {
    const run = runWith(
      {},
      {
        status: "succeeded",
        session: {
          attemptId: "recording",
          turnEndedAt: NOW,
          sessionId: "own",
        },
      },
    );
    const projected = project(run, {
      job: jobWith(
        { launch: { isolation: "pid_namespace" } },
        { recordingAttemptId: "recording" },
      ),
      result: resultWith({
        terminal: undefined,
        exitCode: undefined,
        signal: undefined,
      }),
    });
    expect(stepOf(projected).session).toMatchObject({
      closeout: "confirmed",
      endedAt: NOW,
      turnEndedAt: NOW,
      sessionId: "own",
      exit: { code: null, signal: null },
      containment: "pid_namespace",
    });
    expect(stepOf(projected).status).toBe("succeeded");
  });
});

describe("projectManagedRunnerJob session closeout", () => {
  it("stamps the end of a session and takes the terminal session", () => {
    const run = runWith({}, { session: { runnerJob: { jobId: "job" } } });
    const projected = project(run, {
      result: resultWith({ closeout: "failed" }),
    });
    expect(stepOf(projected).session).toMatchObject({
      closeout: "failed",
      sessionId: "terminal",
      exit: { code: 3, signal: "SIGTERM" },
    });
    expect(stepOf(projected).session).not.toHaveProperty("containment");
    expect((stepOf(projected).session as { endedAt: string }).endedAt).toEqual(
      expect.any(String),
    );
  });

  it("ignores a session of another job or a confirmed session", () => {
    const foreign = runWith({}, { session: { runnerJob: { jobId: "other" } } });
    expect(stepOf(project(foreign, { result: resultWith() }))).toEqual(
      stepOf(foreign),
    );
    const confirmed = runWith({}, { session: { closeout: "confirmed" } });
    expect(stepOf(project(confirmed, { result: resultWith() }))).toEqual(
      stepOf(confirmed),
    );
    const missing = runWith({}, { session: null });
    expect(stepOf(project(missing, { result: resultWith() }))).toEqual(
      stepOf(missing),
    );
  });
});

describe("projectManagedRunnerJob script closeout", () => {
  it("keeps a non-running step's status while closing its script", () => {
    const run = runWith(
      {},
      { status: "failed", script: { attemptId: "attempt", stdout: null } },
    );
    const projected = project(run, { result: resultWith() });
    expect(stepOf(projected)).toMatchObject({
      status: "failed",
      script: {
        closeout: "confirmed",
        exitCode: 3,
        signal: "SIGTERM",
        stdout: "out",
      },
    });
  });

  it("fails a running step through its script and keeps recorded script facts", () => {
    const run = runWith(
      {},
      {
        script: {
          runnerJob: { jobId: "job" },
          endedAt: NOW,
          stdout: "kept",
        },
      },
    );
    const projected = project(run, {
      result: resultWith({
        output: null,
        exitCode: undefined,
        signal: undefined,
      }),
    });
    expect(stepOf(projected)).toMatchObject({
      status: "failed",
      output: "",
      script: {
        endedAt: NOW,
        exitCode: null,
        signal: null,
        stdout: "kept",
      },
    });
  });

  it("stamps a script end and stores no output for a null result", () => {
    const run = runWith(
      {},
      { status: "failed", script: { attemptId: "attempt" } },
    );
    const projected = project(run, { result: resultWith({ output: null }) });
    const script = stepOf(projected).script as Fields;
    expect(script.stdout).toBeNull();
    expect(script.endedAt).toEqual(expect.any(String));
  });

  it("ignores confirmed scripts and scripts of another job", () => {
    const confirmed = runWith({}, { script: { closeout: "confirmed" } });
    expect(stepOf(project(confirmed, { result: resultWith() }))).toEqual(
      stepOf(confirmed),
    );
    const foreign = runWith({}, { script: { runnerJob: { jobId: "other" } } });
    expect(stepOf(project(foreign, { result: resultWith() }))).toEqual(
      stepOf(foreign),
    );
  });
});

describe("projectManagedRunnerJob loops", () => {
  function looped(status: string): AgentPlanRun {
    return {
      ...runWith({ status }, { session: { runnerJob: { jobId: "job" } } }),
      loops: [
        {
          id: "loop",
          sessions: [],
          cleanup: "pending",
          iterations: [
            {
              nodes: [
                {
                  id: "step",
                  status: "running",
                  session: { runnerJob: { jobId: "job" } },
                },
              ],
            },
          ],
        },
      ],
    } as unknown as AgentPlanRun;
  }

  it("projects loop members and settles detached loops", () => {
    const projected = project(looped("failed"), { result: resultWith() });
    const node = projected.loops?.[0]?.iterations[0]?.nodes[0];
    expect(node).toMatchObject({ status: "failed", error: "plan_interrupted" });
    expect(projected.loops?.[0]?.cleanup).toBe("confirmed");
  });

  it("leaves attached loops unsettled", () => {
    const projected = project(looped("running"), {
      isDetached: false,
      result: resultWith(),
    });
    expect(projected.loops?.[0]?.cleanup).toBe("pending");
    expect(projected.loops?.[0]?.iterations[0]?.nodes[0]).toMatchObject({
      status: "running",
    });
  });
});
