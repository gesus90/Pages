import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import type { Mock } from "vitest";
import { startRecoveredPlanRun } from "./AgentPlanRecoveryStartOperation";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

interface Doubles {
  readonly plans: Record<string, Mock>;
  readonly recovery: Record<string, Mock>;
  readonly services: Parameters<typeof startRecoveredPlanRun>[0];
}

function servicesOf(
  options: {
    runPlanId?: string;
    result?: object;
    withRecovery?: boolean;
    withControlRun?: boolean;
  } = {},
): Doubles {
  const plans = {
    run: vi.fn(async () => ({ planId: options.runPlanId ?? "plan" })),
    ...(options.withControlRun === false
      ? {}
      : {
          controlRun: vi.fn(async () => ({
            planId: options.runPlanId ?? "plan",
          })),
        }),
  };
  const recovery = {
    control: vi.fn(
      async () =>
        options.result ?? {
          outcome: "started",
          runId: "new",
          commandId: "command",
          revision: 3,
        },
    ),
  };
  return {
    plans,
    recovery,
    services: double({
      plans,
      recovery: options.withRecovery === false ? undefined : recovery,
    }),
  };
}

const restart = {
  operationId: "op",
  planId: "plan",
  runId: "run",
  confirmRepeat: true,
};
const resume = {
  operationId: "op",
  planId: "plan",
  runId: "run",
  mode: "native_resume",
  reviewedStepIds: ["a"],
};

function invalid(promise: Promise<unknown>): Promise<void> {
  return expect(promise).rejects.toEqual(
    new AgentOperationError("INVALID_REQUEST"),
  );
}

describe("startRecoveredPlanRun requests", () => {
  it("restarts a run and uses the control reader", async () => {
    const { services, plans, recovery } = servicesOf();

    const result = await startRecoveredPlanRun(services, "u", "restart", {
      ...restart,
      reviewedStepIds: ["x"],
      expectedPlanRevision: 1,
    });

    expect(plans.controlRun).toHaveBeenCalledWith("u", "run");
    expect(recovery.control).toHaveBeenCalledWith(
      "u",
      "run",
      expect.objectContaining({
        action: "restart",
        confirmRepeat: true,
        reviewedStepIds: ["x"],
        idempotencyKey: expect.any(String) as string,
      }),
    );
    expect(result).toEqual({
      planId: "plan",
      runId: "run",
      startedRunId: "new",
      commandId: "command",
      recoveryRevision: 3,
      action: "restart",
      outcome: "started",
    });
  });

  it("restarts with no reviewed steps by default and without control reader", async () => {
    const { services, plans, recovery } = servicesOf({ withControlRun: false });

    await startRecoveredPlanRun(services, "u", "restart", restart);

    expect(plans.run).toHaveBeenCalledWith("u", "run");
    expect(recovery.control).toHaveBeenCalledWith(
      "u",
      "run",
      expect.objectContaining({ reviewedStepIds: [] }),
    );
  });

  it("resumes a run through the ordinary reader", async () => {
    const { services, plans } = servicesOf();

    const result = await startRecoveredPlanRun(services, "u", "resume", resume);

    expect(plans.run).toHaveBeenCalledWith("u", "run");
    expect(plans.controlRun).not.toHaveBeenCalled();
    expect(result).toMatchObject({ action: "resume" });
  });

  it("refuses malformed requests", async () => {
    const { services } = servicesOf();
    const start = (
      action: "restart" | "resume",
      input: unknown,
    ): ReturnType<typeof startRecoveredPlanRun> =>
      startRecoveredPlanRun(services, "u", action, input);

    await invalid(start("restart", { ...restart, confirmRepeat: false }));
    await invalid(start("restart", { ...restart, extra: 1 }));
    await invalid(start("restart", { ...restart, reviewedStepIds: "x" }));
    await invalid(
      start("restart", { ...restart, reviewedStepIds: Array(101).fill("a") }),
    );
    await invalid(
      start("restart", { ...restart, reviewedStepIds: ["a", "a"] }),
    );
    await invalid(start("resume", { ...resume, mode: "other" }));
    await invalid(start("resume", { ...resume, reviewedStepIds: undefined }));
  });
});

describe("startRecoveredPlanRun outcomes", () => {
  it("refuses a run of another plan", async () => {
    const { services } = servicesOf({ runPlanId: "other" });

    await expect(
      startRecoveredPlanRun(services, "u", "resume", resume),
    ).rejects.toEqual(new AgentOperationError("NOT_FOUND"));
  });

  it("refuses without a recovery service", async () => {
    const { services } = servicesOf({ withRecovery: false });

    await expect(
      startRecoveredPlanRun(services, "u", "resume", resume),
    ).rejects.toEqual(
      new AgentOperationError("INVALID_REQUEST", {
        reason: "plan_recovery_action_unavailable",
      }),
    );
  });

  it("reports a reset of a restart", async () => {
    const { services } = servicesOf({
      result: { outcome: "reset", commandId: "c", revision: 4, issue: "issue" },
    });

    expect(
      await startRecoveredPlanRun(services, "u", "restart", restart),
    ).toEqual({
      planId: "plan",
      runId: "run",
      commandId: "c",
      recoveryRevision: 4,
      action: "restart",
      outcome: "reset",
      issue: "issue",
    });
  });

  it("refuses outcomes that did not start a run", async () => {
    const unavailable = new AgentOperationError("INVALID_REQUEST", {
      reason: "plan_recovery_action_unavailable",
    });
    for (const [action, input, result] of [
      ["resume", resume, { outcome: "reset" }],
      ["resume", resume, { outcome: "started" }],
      ["restart", restart, { outcome: "other" }],
    ] as const) {
      const { services } = servicesOf({ result });

      await expect(
        startRecoveredPlanRun(services, "u", action, input),
      ).rejects.toEqual(unavailable);
    }
  });
});
