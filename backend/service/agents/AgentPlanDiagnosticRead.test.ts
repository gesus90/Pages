import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { PLAN_OUTPUT_LIMIT } from "./AgentPlanOutput";

import { readPlanDiagnostic } from "./AgentPlanDiagnosticRead";
import {
  FIXTURE_START,
  loopIteration,
  loopRun,
  remoteExecution,
  runOf,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanDiagnostic } from "@/definition/AgentPlanDiagnostics";
import type { AgentPlanRemoteProgress } from "@/definition/AgentPlanExecution";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";
import type { RunReadingPlans } from "./diagnosis/RunReading";

const REQUEST = { planId: "plan", runId: "run", stepId: "step" };
const LATER = "2026-01-01T00:00:05.000Z";

function plans(run: AgentPlanRun): RunReadingPlans {
  return { run: async () => run };
}

async function readDiagnostic(
  step: AgentPlanStepResult,
  extra: Partial<AgentPlanRun> = {},
): Promise<AgentPlanDiagnostic> {
  const result = await readPlanDiagnostic(
    plans(runOf({ steps: [step], ...extra })),
    "reader",
    REQUEST,
  );
  if (!("diagnostic" in result)) throw new Error("unexpected chunk");
  return result.diagnostic;
}

function refusal(
  input: unknown,
  run: AgentPlanRun = runOf(),
): Promise<unknown> {
  return readPlanDiagnostic(plans(run), "reader", input).then(
    () => null,
    (error: unknown) =>
      error instanceof AgentOperationError ? error.code : error,
  );
}

function remote(
  overrides: Partial<AgentPlanRemoteProgress> = {},
): AgentPlanRemoteProgress {
  return {
    jobId: "00000000-0000-4000-8000-000000000010",
    sessionId: "00000000-0000-4000-8000-000000000011",
    status: "completed",
    startedAt: FIXTURE_START,
    endedAt: LATER,
    closeout: "confirmed",
    ...overrides,
  };
}

function script(
  overrides: Partial<AgentPlanScriptRun> = {},
): AgentPlanScriptRun {
  return scriptRun({ endedAt: LATER, exitCode: 0, ...overrides });
}

describe("request validation", () => {
  it("accepts only the documented parameters", async () => {
    const invalid: readonly unknown[] = [
      null,
      [],
      "text",
      { runId: "run", stepId: "step" },
      { ...REQUEST, extra: 1 },
      { ...REQUEST, loopId: "loop" },
      { ...REQUEST, iteration: 1 },
      { ...REQUEST, loopId: "loop", iteration: "1" },
      { ...REQUEST, loopId: "loop", iteration: 1.5 },
      { ...REQUEST, loopId: "loop", iteration: 0 },
      { ...REQUEST, planId: "" },
    ];
    for (const input of invalid)
      expect(await refusal(input)).toBe("INVALID_REQUEST");
  });

  it("reports a missing step, loop or iteration and a foreign plan", async () => {
    const loop = loopRun({
      id: "loop",
      iterations: [loopIteration({ number: 2, nodes: [stepResult()] })],
    });
    const base = runOf({ steps: [stepResult()], loops: [loop] });
    expect(await refusal({ ...REQUEST, stepId: "other" }, base)).toBe(
      "NOT_FOUND",
    );
    expect(await refusal({ ...REQUEST, planId: "other" }, base)).toBe(
      "NOT_FOUND",
    );
    expect(
      await refusal({ ...REQUEST, loopId: "other", iteration: 2 }, base),
    ).toBe("NOT_FOUND");
    expect(
      await refusal({ ...REQUEST, loopId: "loop", iteration: 3 }, base),
    ).toBe("NOT_FOUND");
    expect(
      await refusal({ ...REQUEST, loopId: "loop", iteration: 2 }, runOf()),
    ).toBe("NOT_FOUND");
    expect(
      await refusal(
        { ...REQUEST, loopId: "loop", iteration: 2, stepId: "x" },
        base,
      ),
    ).toBe("NOT_FOUND");
    expect(
      await refusal({ ...REQUEST, loopId: "loop", iteration: 2 }, base),
    ).toBeNull();
  });
});

describe("readPlanDiagnostic", () => {
  it("reads a bare step", async () => {
    const result = await readPlanDiagnostic(
      plans(runOf({ steps: [stepResult()], continuation: undefined })),
      "reader",
      REQUEST,
    );
    expect(result).toMatchObject({
      startedBy: { id: "executor" },
      hiddenFields: [],
      diagnostic: {
        planId: "plan",
        runId: "run",
        stepId: "step",
        loopId: null,
        iteration: null,
        planRevision: 1,
        appliedPlanRevision: 1,
        attemptId: null,
        retryAttempts: [],
        name: "Step",
        status: "waiting",
        error: null,
        blockedByStepId: null,
        target: null,
        workspace: null,
        directory: null,
        timingBasis: "unknown",
        durationMs: null,
        verdict: null,
        nextAction: null,
        result: { text: null, completeness: "missing", isFiltered: false },
      },
    });
  });

  it("uses the readable run of a team-wide reader and hides workspace paths", async () => {
    const run = runOf({
      steps: [stepResult({ execution: remoteExecution() })],
    });
    const result = await readPlanDiagnostic(
      {
        run: async () => run,
        readableRun: async () => ({
          run,
          startedBy: { id: "other", displayName: "Other" },
          hiddenFields: ["steps.output"],
          hiddenSources: [],
        }),
      },
      "reader",
      REQUEST,
    );
    expect(result).toMatchObject({
      hiddenFields: [
        "steps.output",
        "diagnostic.directory",
        "diagnostic.workspace",
      ],
      diagnostic: { directory: null, workspace: null },
    });
  });
});

describe("readPlanDiagnostic, part 2", () => {
  it("chunks a result that was asked for in parts", async () => {
    const result = await readPlanDiagnostic(
      plans(runOf({ steps: [stepResult({ output: "x".repeat(5000) })] })),
      "reader",
      { ...REQUEST, maxBytes: 1024 },
    );
    expect(result).toHaveProperty("chunk");
  });

  it("reads a loop iteration with its identity", async () => {
    const loop = loopRun({
      id: "loop",
      iterations: [loopIteration({ number: 2, nodes: [stepResult()] })],
    });
    const result = await readPlanDiagnostic(
      plans(runOf({ loops: [loop] })),
      "reader",
      { ...REQUEST, loopId: "loop", iteration: 2 },
    );
    expect(result).toMatchObject({
      diagnostic: { loopId: "loop", iteration: 2 },
    });
  });

  it("classifies the error and lists the recorded retries", async () => {
    const diagnostic = await readDiagnostic(
      stepResult({
        status: "failed",
        error: "plan_script_timeout",
        session: sessionRecord({
          retry: {
            state: "waiting",
            reason: "transient",
            nextAttemptAt: null,
            resetAt: null,
            attempts: [
              {
                attemptId: "a1",
                sessionId: null,
                endedAt: LATER,
                code: "provider_unreachable",
                failureClass: "infrastructure",
                issues: ["open"],
              },
              {
                attemptId: null,
                sessionId: null,
                endedAt: LATER,
                code: "x",
              },
            ],
          },
        }),
      }),
    );
    expect(diagnostic.errorCode).toBeDefined();
    expect(diagnostic.retryAttempts).toEqual([
      {
        attemptId: "a1",
        endedAt: LATER,
        code: "provider_unreachable",
        failureClass: "infrastructure",
        issues: ["open"],
      },
      { attemptId: null, endedAt: LATER, code: "x" },
    ]);
  });
});

describe("identity and location", () => {
  it("prefers the script attempt, then the session and execution", async () => {
    expect(
      (await readDiagnostic(stepResult({ script: script({ attemptId: "s" }) })))
        .attemptId,
    ).toBe("s");
    expect(
      (
        await readDiagnostic(
          stepResult({ session: sessionRecord({ attemptId: "sess" }) }),
        )
      ).attemptId,
    ).toBe("sess");
    expect(
      (await readDiagnostic(stepResult({ session: sessionRecord() })))
        .attemptId,
    ).toBe("instance:step");
    expect(
      (await readDiagnostic(stepResult({ execution: remoteExecution() })))
        .attemptId,
    ).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("applies the revision of the execution, the continuation or the run", async () => {
    const execution = { ...remoteExecution(), planRevision: 7 };
    expect(
      (await readDiagnostic(stepResult({ execution }))).appliedPlanRevision,
    ).toBe(7);
    expect(
      (
        await readDiagnostic(stepResult(), {
          continuation: { version: 1, planRevision: 5, adoptedAt: "then" },
        })
      ).appliedPlanRevision,
    ).toBe(5);
  });

  it("reports the local and the sanitized remote target and the directory", async () => {
    const local = { ...remoteExecution(), target: { kind: "local" as const } };
    expect(
      (await readDiagnostic(stepResult({ execution: local }))).target,
    ).toEqual({ kind: "local" });
    const diagnostic = await readDiagnostic(
      stepResult({ execution: remoteExecution() }),
    );
    expect(diagnostic.target).toMatchObject({
      kind: "remote",
      path: "/workspace",
    });
    expect(diagnostic.workspace).toMatchObject({ id: "workspace" });
    expect(diagnostic.directory).toBe("/workspace");
    expect(
      (await readDiagnostic(stepResult({ script: script() }))).directory,
    ).toBe("/workspace");
    expect(
      (
        await readDiagnostic(
          stepResult({
            session: sessionRecord({
              requested: {
                ...sessionRecord().requested,
                directory: "/session",
              },
            }),
          }),
        )
      ).directory,
    ).toBe("/session");
  });
});

describe("timing, configuration and exit", () => {
  it("measures the duration where both ends are known and sane", async () => {
    const timed = await readDiagnostic(stepResult({ script: script() }));
    expect(timed).toMatchObject({
      durationMs: 5000,
      timingBasis: "process",
      startedAt: FIXTURE_START,
    });
    const open = await readDiagnostic(
      stepResult({ script: script({ endedAt: null }) }),
    );
    expect(open.durationMs).toBeNull();
    const invalid = await readDiagnostic(
      stepResult({ script: script({ endedAt: "not a date" }) }),
    );
    expect(invalid.durationMs).toBeNull();
    const negative = await readDiagnostic(
      stepResult({
        script: script({ startedAt: LATER, endedAt: FIXTURE_START }),
      }),
    );
    expect(negative.durationMs).toBeNull();
  });

  it("takes the basis from remote, script or session records", async () => {
    expect(
      (await readDiagnostic(stepResult({ remote: remote() }))).timingBasis,
    ).toBe("remote_observation");
    expect(
      (await readDiagnostic(stepResult({ session: sessionRecord() })))
        .timingBasis,
    ).toBe("session");
    const ended = await readDiagnostic(
      stepResult({ session: sessionRecord({ endedAt: LATER }) }),
    );
    expect(ended).toMatchObject({ endedAt: LATER, durationMs: 5000 });
  });

  it("reads runner, model, interpreter, exit and verdict from the records", async () => {
    const session = await readDiagnostic(
      stepResult({
        session: sessionRecord({
          exit: { code: 3, signal: "TERM" },
          acceptance: {
            verdict: "accepted",
            todos: [],
            criteria: [],
            decisions: [],
            issues: [],
            summary: "",
          },
        }),
      }),
    );
    expect(session).toMatchObject({
      runner: "codex_cli",
      model: "model",
      exitCode: 3,
      signal: "TERM",
      closeout: "confirmed",
      verdict: "accepted",
    });
    const execution = await readDiagnostic(
      stepResult({
        execution: {
          ...remoteExecution(),
          interpreterProfileId: "profile",
        },
        remote: remote({ exitCode: 9, signal: "KILL", reason: "lost" }),
      }),
    );
    expect(execution).toMatchObject({
      runner: "codex_cli",
      model: "model",
      interpreterProfileId: "profile",
      exitCode: 9,
      signal: "KILL",
      failure: "lost",
      closeout: "confirmed",
    });
    const scripted = await readDiagnostic(
      stepResult({
        script: script({ exitCode: 1, signal: "HUP", failure: "exit" }),
        report: {
          status: "failed",
          summary: "s",
          checkCount: 1,
          failedCount: 1,
          partialCount: 0,
        },
      }),
    );
    expect(scripted).toMatchObject({
      exitCode: 1,
      signal: "HUP",
      failure: "exit",
      interpreterProfileId: "profile",
      verdict: "open",
    });
  });
});

describe("streams", () => {
  it("marks the result of a script as complete only when it equals its stdout", async () => {
    const same = await readDiagnostic(
      stepResult({ output: "printed", script: script() }),
    );
    expect(same.result.completeness).toBe("complete");
    const other = await readDiagnostic(
      stepResult({ output: "else", script: script() }),
    );
    expect(other.result.completeness).toBe("unknown");
    const none = await readDiagnostic(
      stepResult({ output: "x", script: script({ stdout: null }) }),
    );
    expect(none.result.completeness).toBe("unknown");
  });

  it("derives the completeness of script streams from the failure", async () => {
    const cases: readonly [
      AgentPlanScriptRun["failure"],
      AgentPlanScriptRun["closeout"],
      string,
    ][] = [
      ["timeout", "confirmed", "partial"],
      ["output_limit", "confirmed", "partial"],
      ["spawn", "confirmed", "unknown"],
      ["credentials", "confirmed", "unknown"],
      [null, "confirmed", "complete"],
      [null, "pending", "unknown"],
      ["exit", "confirmed", "complete"],
    ];
    for (const [failure, closeout, completeness] of cases) {
      const diagnostic = await readDiagnostic(
        stepResult({ script: script({ failure, closeout }) }),
      );
      expect(diagnostic.stdout.completeness).toBe(completeness);
      expect(diagnostic.stderr.completeness).toBe(completeness);
    }
  });
});

describe("streams, part 2", () => {
  it("reads the streams of a remote script", async () => {
    const execution = {
      ...remoteExecution(),
      modelAccess: { ...remoteExecution().modelAccess, provider: "script" },
    };
    const cases: readonly [AgentPlanRemoteProgress["reason"], string][] = [
      ["timeout", "partial"],
      ["lost", "partial"],
      ["other", "unknown"],
      [undefined, "unknown"],
    ];
    for (const [reason, completeness] of cases) {
      const diagnostic = await readDiagnostic(
        stepResult({
          output: "result",
          execution,
          remote: remote({
            reason,
            stdout: "out",
            stderr: "err",
            stdoutIsFiltered: true,
            stderrIsFiltered: true,
          }),
        }),
      );
      expect(diagnostic.stdout).toEqual({
        text: "out",
        completeness,
        isFiltered: true,
      });
      expect(diagnostic.stderr).toMatchObject({
        text: "err",
        isFiltered: true,
      });
    }
    const fallback = await readDiagnostic(
      stepResult({ output: "result", execution, remote: remote() }),
    );
    expect(fallback.stdout.text).toBe("result");
    expect(fallback.stderr.text).toBeNull();
    const filtered = await readDiagnostic(
      stepResult({
        output: "out",
        execution,
        remote: remote({ stdout: "out", stdoutIsFiltered: true }),
      }),
    );
    expect(filtered.result.isFiltered).toBe(true);
    const unfiltered = await readDiagnostic(
      stepResult({
        output: "out",
        execution,
        remote: remote({ stdout: "different", stdoutIsFiltered: true }),
      }),
    );
    expect(unfiltered.result.isFiltered).toBe(false);
    const local = await readDiagnostic(
      stepResult({
        output: "out",
        remote: remote({ stdoutIsFiltered: true, stdout: "out" }),
      }),
    );
    expect(local.result.isFiltered).toBe(false);
  });

  it("masks credentials and flags overlong text", async () => {
    const secret = "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789";
    const masked = await readDiagnostic(
      stepResult({ output: secret, script: script({ stdout: secret }) }),
    );
    expect(masked.result.isFiltered).toBe(true);
    expect(masked.result.text).not.toContain("abcdefghijklmnopqrstuvwxyz");
    const long = await readPlanDiagnostic(
      plans(
        runOf({
          steps: [stepResult({ output: "x".repeat(PLAN_OUTPUT_LIMIT + 1) })],
        }),
      ),
      "reader",
      REQUEST,
    );
    if (!("chunk" in long)) throw new Error("expected a chunk");
    expect(long.chunk.totalBytes).toBeGreaterThan(PLAN_OUTPUT_LIMIT);
  });
});
