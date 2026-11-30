import { describe, expect, it } from "vitest";

import { readPlanDiagnostic } from "./AgentPlanDiagnosticRead";
import {
  FIXTURE_START,
  runOf,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanRemoteProgress } from "@/definition/AgentPlanExecution";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";

const LATER = "2026-01-01T00:00:05.000Z";

function plans(run: AgentPlanRun): Parameters<typeof readPlanDiagnostic>[0] {
  return { run: async () => run };
}

async function readNextAction(
  step: AgentPlanStepResult,
): Promise<string | null> {
  const result = await readPlanDiagnostic(
    plans(runOf({ steps: [step] })),
    "reader",
    { planId: "plan", runId: "run", stepId: "step" },
  );
  if (!("diagnostic" in result)) throw new Error("unexpected chunk");
  return result.diagnostic.nextAction;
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

async function action(
  step: Partial<AgentPlanStepResult>,
): Promise<string | null> {
  return readNextAction(stepResult(step));
}

describe("next action", () => {
  it("points at the predecessor and unconfirmed closeouts first", async () => {
    expect(await action({ isBlocked: true, blockedByStepId: "a" })).toContain(
      "predecessor",
    );
    expect(await action({ isBlocked: true })).toBeNull();
    const closeouts: readonly Partial<AgentPlanStepResult>[] = [
      { script: script({ closeout: "pending" }) },
      { remote: remote({ closeout: "failed" }) },
      { session: sessionRecord({ closeout: "failed" }) },
      { session: sessionRecord({ closeout: "pending" }) },
    ];
    for (const step of closeouts)
      expect(await action(step)).toContain("closeout is confirmed");
    expect(
      await action({
        script: script(),
        remote: remote(),
        session: sessionRecord(),
      }),
    ).toBeNull();
  });

  it("names the action of each known error", async () => {
    const errors = [
      "plan_script_result_invalid",
      "plan_script_result_sensitive",
      "plan_script_review_failed",
      "opencode_acceptance_unavailable",
      "opencode_acceptance_contract_unavailable",
      "opencode_acceptance_interrupted",
      "plan_runner_payload_update_required",
      "plan_script_timeout",
      "plan_script_output_limit",
    ];
    const texts = new Set<string | null>();
    for (const error of errors) texts.add(await action({ error }));
    expect(texts.size).toBe(errors.length);
    expect(texts.has(null)).toBe(false);
    expect(await action({ script: script({ failure: "timeout" }) })).toContain(
      "timeout",
    );
    expect(
      await action({ script: script({ failure: "output_limit" }) }),
    ).toContain("Reduce the output");
  });

  it("asks for a review of open checks and for inspection of other errors", async () => {
    const open = {
      verdict: "open" as const,
      todos: [],
      criteria: [],
      decisions: [],
      issues: [],
      summary: "",
    };
    const reviews: readonly Partial<AgentPlanStepResult>[] = [
      { session: sessionRecord({ acceptance: open }) },
      {
        session: sessionRecord({
          acceptance: { ...open, verdict: "rejected" },
        }),
      },
      {
        report: {
          status: "partial",
          summary: "s",
          checkCount: 1,
          failedCount: 0,
          partialCount: 1,
        },
      },
    ];
    for (const step of reviews)
      expect(await action(step)).toContain(
        "Review the open or rejected checks",
      );
    expect(
      await action({
        report: {
          status: "passed",
          summary: "s",
          checkCount: 1,
          failedCount: 0,
          partialCount: 0,
        },
      }),
    ).toBeNull();
    expect(
      await action({
        session: sessionRecord({
          acceptance: { ...open, verdict: "accepted" },
        }),
      }),
    ).toBeNull();
    expect(await action({ error: "boom" })).toContain("explicit retry");
  });
});
