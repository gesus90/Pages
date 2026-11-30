import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";

import { planResumeKind } from "./AgentPlanControl";
import {
  authorizedPlanControl,
  controlOnlyPlanControl,
  isPlanHistoryReadFailure,
  readPlanControlRun,
} from "./AgentPlanControlAccess";
import {
  runOf,
  sessionRecord,
  stepResult,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type * as ControlModule from "./AgentPlanControl";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";

vi.mock("./AgentPlanControl", async (importOriginal) => {
  const actual = await importOriginal<typeof ControlModule>();
  return { ...actual, planResumeKind: vi.fn(actual.planResumeKind) };
});

type Reader = Parameters<typeof readPlanControlRun>[0];

function reader(
  owned: () => Promise<AgentPlanRun>,
  history: () => Promise<AgentPlanRun>,
): Reader {
  return { controlRun: owned, run: history };
}

function control(overrides: Partial<AgentPlanControl> = {}): AgentPlanControl {
  return {
    runId: "run",
    status: "failed",
    canPlay: true,
    canEdit: true,
    canPause: true,
    canResume: true,
    canStop: true,
    issue: null,
    planRevision: 1,
    continuationVersion: 0,
    frontierStepIds: [],
    ...overrides,
  };
}

const denied = new AgentError("plan_access_denied");

describe("isPlanHistoryReadFailure", () => {
  it("accepts bounded domain refusals only", () => {
    expect(isPlanHistoryReadFailure(denied)).toBe(true);
    expect(
      isPlanHistoryReadFailure(new AgentExecutionError("accessDenied")),
    ).toBe(true);
    expect(isPlanHistoryReadFailure(new Error("storage"))).toBe(false);
    expect(isPlanHistoryReadFailure("text")).toBe(false);
  });
});

describe("readPlanControlRun", () => {
  it("returns the readable run with its continuation version", async () => {
    const run = runOf({
      continuation: { version: 4, planRevision: 2, adoptedAt: "then" },
    });
    const result = await readPlanControlRun(
      reader(
        async () => run,
        async () => run,
      ),
      "user",
      "plan",
      "run",
    );
    expect(result).toEqual({
      run,
      continuationVersion: 4,
      hasHistoryAccess: true,
    });
    const plain = runOf();
    expect(
      (
        await readPlanControlRun(
          reader(
            async () => plain,
            async () => plain,
          ),
          "user",
          "plan",
          "run",
        )
      ).continuationVersion,
    ).toBe(0);
  });

  it("refuses a run of another plan or another identity", async () => {
    for (const owned of [runOf({ planId: "other" }), runOf({ id: "other" })])
      await expect(
        readPlanControlRun(
          reader(
            async () => owned,
            async () => runOf(),
          ),
          "user",
          "plan",
          "run",
        ),
      ).rejects.toBeInstanceOf(AgentError);
  });
});

describe("readPlanControlRun, part 2", () => {
  it("falls back to the control-only run when the history is denied", async () => {
    const owned = runOf({
      command: {
        id: "c",
        runId: "run",
        action: "pause",
        status: "accepted",
        acceptedAt: "now",
      },
      continuation: { version: 3, planRevision: 7, adoptedAt: "then" },
      steps: [stepResult({ output: "private" })],
    });
    const result = await readPlanControlRun(
      reader(
        async () => owned,
        async () => {
          throw denied;
        },
      ),
      "user",
      "plan",
      "run",
    );
    expect(result).toMatchObject({
      hasHistoryAccess: false,
      continuationVersion: 3,
      run: {
        planName: "run",
        planRevision: 7,
        steps: [],
        command: owned.command,
      },
    });
    const bare = runOf();
    const plain = await readPlanControlRun(
      reader(
        async () => bare,
        async () => {
          throw new AgentExecutionError("accessDenied");
        },
      ),
      "user",
      "plan",
      "run",
    );
    expect(plain.run).not.toHaveProperty("command");
    expect(plain.continuationVersion).toBe(0);
  });

  it("rethrows unexpected failures and rechecks ownership after a denial", async () => {
    const failure = new Error("storage");
    await expect(
      readPlanControlRun(
        reader(
          async () => runOf(),
          async () => {
            throw failure;
          },
        ),
        "user",
        "plan",
        "run",
      ),
    ).rejects.toBe(failure);
    const owned = vi
      .fn<() => Promise<AgentPlanRun>>()
      .mockResolvedValueOnce(runOf())
      .mockResolvedValueOnce(runOf({ planId: "other" }));
    await expect(
      readPlanControlRun(
        reader(owned, async () => {
          throw denied;
        }),
        "user",
        "plan",
        "run",
      ),
    ).rejects.toBeInstanceOf(AgentError);
    expect(owned).toHaveBeenCalledTimes(2);
  });
});

describe("authorizedPlanControl", () => {
  const history = reader(
    async () => runOf(),
    async () => {
      throw denied;
    },
  );

  it("returns the control untouched when nothing can be edited or run", async () => {
    for (const entry of [control({ canEdit: false }), control({ runId: null })])
      expect(
        await authorizedPlanControl(history, "user", "plan", async () => entry),
      ).toBe(entry);
  });

  it("returns the control when the history is readable", async () => {
    const entry = control();
    const readable = reader(
      async () => runOf(),
      async () => runOf(),
    );
    expect(
      await authorizedPlanControl(readable, "user", "plan", async () => entry),
    ).toBe(entry);
  });

  it("restricts the control when the history is denied", async () => {
    const result = await authorizedPlanControl(
      history,
      "user",
      "plan",
      async () => control(),
    );
    expect(result).toMatchObject({
      issue: "plan_access_denied",
      canPause: false,
    });
  });
});

describe("controlOnlyPlanControl without a resume kind", () => {
  it("still blocks a continuing run when its kind is unknown", () => {
    vi.mocked(planResumeKind).mockReturnValueOnce(null);
    const result = controlOnlyPlanControl(control(), {
      run: runOf({ status: "paused" }),
      continuationVersion: 0,
      hasHistoryAccess: false,
    });
    expect(result).not.toHaveProperty("resumeKind");
    expect(result.resumeBlock).toEqual({
      code: "plan_access_denied",
      action: "none",
    });
  });
});

describe("controlOnlyPlanControl", () => {
  function access(
    run: AgentPlanRun,
  ): Parameters<typeof controlOnlyPlanControl>[1] {
    return { run, continuationVersion: 2, hasHistoryAccess: false };
  }

  it("never offers play, pause or resume and blocks continuing runs", () => {
    const result = controlOnlyPlanControl(
      control({ canRestart: true }),
      access(runOf({ status: "paused" })),
    );
    expect(result).toMatchObject({
      canPlay: true,
      canPause: false,
      canResume: false,
      resumeKind: "paused",
      resumeBlocker: "plan_access_denied",
      resumeBlock: { code: "plan_access_denied", action: "none" },
      continuationVersion: 2,
      frontierStepIds: [],
    });
    const failed = controlOnlyPlanControl(control(), access(runOf()));
    expect(failed).toMatchObject({ canPlay: false, resumeKind: "failed" });
  });

  it("offers no resume block for runs that cannot continue", () => {
    const result = controlOnlyPlanControl(
      control(),
      access(runOf({ status: "succeeded" })),
    );
    expect(result).not.toHaveProperty("resumeBlocker");
    expect(result).not.toHaveProperty("resumeKind");
  });

  it("limits Stop to what the run still allows", () => {
    const codex = stepResult({
      session: sessionRecord({ runner: "codex_cli" }),
    });
    const cases: readonly [
      AgentPlanControl["canStop"],
      AgentPlanRun,
      boolean,
    ][] = [
      [false, runOf({ status: "stopping" }), false],
      [true, runOf({ status: "stopping" }), true],
      [true, runOf({ status: "running" }), true],
      [true, runOf({ status: "running", stopRequested: true }), false],
      [true, runOf({ status: "failed" }), true],
      [true, runOf({ status: "failed", stopRequested: true }), false],
      [true, runOf({ status: "succeeded" }), false],
      [true, runOf({ status: "failed", steps: [codex] }), false],
    ];
    for (const [canStop, run, expected] of cases)
      expect(
        controlOnlyPlanControl(control({ canStop }), access(run)).canStop,
      ).toBe(expected);
  });
});
