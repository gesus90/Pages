import { describe, expect, it } from "vitest";

import {
  extractRunFailures,
  runStepResults,
  stepAttemptId,
  stepTimes,
  summarizeRunFailure,
} from "./RunFailures";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

function step(overrides: object = {}): AgentPlanStepResult {
  return {
    id: "s",
    name: "Step",
    status: "failed",
    error: "plan_access_denied",
    ...overrides,
  } as unknown as AgentPlanStepResult;
}

function run(overrides: object = {}): AgentPlanRun {
  return {
    id: "r",
    status: "failed",
    startedAt: "2024-01-01T00:00:00.000Z",
    endedAt: "2024-01-01T00:10:00.000Z",
    steps: [],
    ...overrides,
  } as unknown as AgentPlanRun;
}

describe("stepTimes", () => {
  it("prefers the script, then the session, then the remote record", () => {
    expect(
      stepTimes(
        step({
          script: { startedAt: "a", endedAt: "b" },
          session: { startedAt: "c", endedAt: "d" },
        }),
      ),
    ).toEqual({ startedAt: "a", endedAt: "b" });
    expect(
      stepTimes(step({ session: { startedAt: "c", endedAt: "d" } })),
    ).toEqual({ startedAt: "c", endedAt: "d" });
    expect(
      stepTimes(step({ remote: { startedAt: "e", endedAt: "f" } })),
    ).toEqual({ startedAt: "e", endedAt: "f" });
    expect(stepTimes(step())).toEqual({ startedAt: null, endedAt: null });
  });
});

describe("stepAttemptId", () => {
  it("reads the first attempt a record names", () => {
    expect(stepAttemptId(step({ session: { attemptId: "a" } }))).toBe("a");
    expect(stepAttemptId(step({ script: { attemptId: "b" } }))).toBe("b");
    expect(stepAttemptId(step({ execution: { attemptId: "c" } }))).toBe("c");
    expect(stepAttemptId(step())).toBeNull();
  });
});

describe("extractRunFailures", () => {
  it("returns nothing for a run without failures", () => {
    expect(
      extractRunFailures(run({ steps: [step({ status: "done" })] })),
    ).toEqual([]);
  });

  it("dates a failure by its end, its last retry, the run end or the run start", () => {
    const failures = extractRunFailures(
      run({
        steps: [
          step({ id: "a", script: { endedAt: "2024-01-01T00:04:00.000Z" } }),
          step({
            id: "b",
            session: {
              retry: { attempts: [{ endedAt: "2024-01-01T00:03:00.000Z" }] },
            },
          }),
          step({ id: "c" }),
        ],
      }),
    );
    expect(failures.map((failure) => failure.occurredAt)).toEqual([
      "2024-01-01T00:03:00.000Z",
      "2024-01-01T00:04:00.000Z",
      "2024-01-01T00:10:00.000Z",
    ]);

    const [open] = extractRunFailures(run({ endedAt: null, steps: [step()] }));
    expect(open?.occurredAt).toBe("2024-01-01T00:00:00.000Z");
  });

  it("counts loop members, not the loop itself", () => {
    const failures = extractRunFailures(
      run({
        steps: [step({ id: "loop" }), step({ id: "other" })],
        loops: [
          {
            id: "loop",
            iterations: [
              {
                number: 2,
                nodes: [step({ id: "m" }), step({ id: "ok", status: "done" })],
              },
            ],
          },
          { id: "idle", iterations: [{ number: 1, nodes: [] }] },
        ],
      }),
    );

    expect(failures.map((failure) => failure.stepId).sort()).toEqual([
      "m",
      "other",
    ]);
    expect(failures.find((failure) => failure.stepId === "m")).toMatchObject({
      loopId: "loop",
      iteration: 2,
      errorClass: "permission",
    });
  });
});

describe("summarizeRunFailure", () => {
  it("names the first failed step", () => {
    const stored = run({ steps: [step()] });
    const failures = extractRunFailures(stored);

    expect(summarizeRunFailure(stored, failures)).toMatchObject({
      failedStepId: "s",
      errorCode: "plan_access_denied",
    });
  });

  it("returns null for a run that did not fail", () => {
    expect(summarizeRunFailure(run({ status: "done" }), [])).toBeNull();
  });

  it("names the interruption of a recovered run", () => {
    expect(
      summarizeRunFailure(
        run({ recovery: { state: "interrupted" }, controlError: "x" }),
        [],
      ),
    ).toMatchObject({ failedStepId: null, errorCode: "plan_interrupted" });
  });

  it("uses the control error of a failed run and handles a missing one", () => {
    expect(
      summarizeRunFailure(
        run({ status: "work_done_closeout_open", controlError: "plan_cycle" }),
        [],
      ),
    ).toMatchObject({ errorCode: "plan_cycle" });
    expect(summarizeRunFailure(run(), [])).toMatchObject({
      errorCode: "unknown_error",
    });
  });
});

describe("runStepResults", () => {
  it("lists the step results of a run", () => {
    expect(runStepResults(run({ steps: [step()] }))).toHaveLength(1);
  });
});
