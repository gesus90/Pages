import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import { dispatchRemoteStepWithRetry } from "./AgentPlanRemoteRetry";
import { AgentPlanRunnerDetachedError } from "./AgentPlanRunnerDetach";

import type { ActivePlanRun } from "./AgentPlanRunState";

interface Work {
  isReadOnly: boolean;
  isScript: boolean;
  previous: unknown;
  lastSession: () => unknown;
  attempt: (context: object) => Promise<unknown>;
  waiting: () => void;
  save: (retry: object) => Promise<unknown>;
}

const runWithRetry = vi.hoisted(() => vi.fn());
const dispatchRemotePlanStep = vi.hoisted(() => vi.fn());

vi.mock("./AgentPlanStepRetry", () => ({ runPlanStepWithRetry: runWithRetry }));
vi.mock("./AgentPlanRemoteDispatch", () => ({ dispatchRemotePlanStep }));
vi.mock("./AgentPlanStepFailure", () => ({
  errorCode: (error: unknown) => `code:${String(error)}`,
}));

function activeOf(
  extra: {
    remote?: object | null;
    local?: object;
    status?: string;
    session?: object | null;
  } = {},
): ActivePlanRun {
  const remote =
    extra.remote === null
      ? []
      : [
          {
            step: { id: "s", type: "agent" },
            command: { program: { kind: "cli", access: "read_only" } },
            ...(extra.remote ?? {}),
          },
        ];
  return {
    snapshot: {
      remoteSteps: remote,
      steps: extra.local ? [extra.local] : [],
    },
    view: {
      id: "run",
      status: extra.status ?? "running",
      steps: [{ id: "s", session: extra.session ?? null }],
    },
    dispatched: new Set(["s"]),
  } as unknown as ActivePlanRun;
}

interface Dependencies {
  readonly service: never;
  readonly runs: { resetRemoteRetry: never };
  readonly settle: ((result: object) => Promise<object>) | undefined;
  readonly reset: ReturnType<typeof vi.fn>;
}

const NO_SERVICE: object = {};

function depsOf(settle?: (result: object) => Promise<object>): Dependencies {
  const reset = vi.fn((...args: [string, string, object]) =>
    Promise.resolve({
      steps: [{ id: "s", session: { ...args[2], reset: true } }],
    }),
  );
  return {
    service: NO_SERVICE as never,
    runs: { resetRemoteRetry: reset as never },
    settle,
    reset,
  };
}

const signal = (): AbortSignal => new AbortController().signal;

function capture(): { work: () => Work } {
  let captured: Work | undefined;
  runWithRetry.mockImplementation((work: Work) => {
    captured = work;
    return Promise.resolve({ status: "succeeded" });
  });
  return {
    work: () => {
      if (!captured) throw new Error("no work");
      return captured;
    },
  };
}

beforeEach(() => {
  runWithRetry.mockReset();
  dispatchRemotePlanStep.mockReset();
});

describe("dispatchRemoteStepWithRetry before dispatch", () => {
  it("returns null for a local step", () => {
    expect(
      dispatchRemoteStepWithRetry(
        undefined,
        activeOf({ remote: null }),
        "s",
        signal(),
      ),
    ).toBeNull();
    expect(
      dispatchRemoteStepWithRetry(
        undefined,
        activeOf({ remote: null, local: { step: { id: "s" } } }),
        "s",
        signal(),
      ),
    ).toBeNull();
  });

  it("throws for a local record that targets a remote", () => {
    for (const local of [
      { step: { id: "s" }, remoteTarget: {} },
      { step: { id: "s", executionTarget: { kind: "remote" } } },
    ])
      expect(() =>
        dispatchRemoteStepWithRetry(
          undefined,
          activeOf({ remote: null, local }),
          "s",
          signal(),
        ),
      ).toThrow(AgentError);
    expect(() =>
      dispatchRemoteStepWithRetry(
        undefined,
        activeOf({
          remote: null,
          local: { step: { id: "s", executionTarget: { kind: "local" } } },
        }),
        "s",
        signal(),
      ),
    ).not.toThrow();
  });

  it("throws without dependencies", () => {
    expect(() =>
      dispatchRemoteStepWithRetry(undefined, activeOf(), "s", signal()),
    ).toThrow(AgentError);
  });

  it("cancels before dispatch when aborted and pauses when not running", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      dispatchRemoteStepWithRetry(depsOf(), activeOf(), "s", controller.signal),
    ).resolves.toMatchObject({
      status: "cancelled",
      cancellation: "not_started",
    });
    await expect(
      dispatchRemoteStepWithRetry(
        depsOf(),
        activeOf({ status: "paused" }),
        "s",
        signal(),
      ),
    ).resolves.toEqual({ status: "paused" });
  });
});

describe("dispatchRemoteStepWithRetry read-only detection and flags", () => {
  it.each([
    [{ command: undefined }, false, false],
    [{ command: { program: { kind: "other" } } }, true, false],
    [{ command: { program: { kind: "cli", access: "write" } } }, false, false],
    [
      { command: { program: { kind: "cli", access: "read_only" } } },
      true,
      false,
    ],
    [{ step: { id: "s", type: "script" } }, true, true],
  ])("with %j", async (remote, readOnly, script) => {
    const { work } = capture();
    await dispatchRemoteStepWithRetry(
      depsOf(),
      activeOf({ remote }),
      "s",
      signal(),
    );
    const fixed = work();
    expect(fixed.isScript).toBe(script);
    if (!("step" in remote)) expect(fixed.isReadOnly).toBe(readOnly);
  });

  it("keeps its stored retry as the previous one and clears the waiting step", async () => {
    const { work } = capture();
    const active = activeOf({ session: { retry: { attempts: [] } } });
    await dispatchRemoteStepWithRetry(depsOf(), active, "s", signal());
    expect(work().previous).toEqual({ attempts: [] });
    work().waiting();
    expect(active.dispatched.has("s")).toBe(false);
    expect(work().lastSession()).toEqual({ retry: { attempts: [] } });
  });
});

describe("dispatchRemoteStepWithRetry attempt", () => {
  it("settles and dispatches the first attempt", async () => {
    const { work } = capture();
    const settle = vi.fn((result: object) =>
      Promise.resolve({ ...result, settled: true }),
    );
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "succeeded", session: { id: "new" } }),
    );
    const deps = depsOf(settle);
    await dispatchRemoteStepWithRetry(deps, activeOf(), "s", signal());
    const result = await work().attempt({ attemptNumber: 1 });
    expect(result).toMatchObject({ settled: true });
    expect(dispatchRemotePlanStep.mock.calls[0][0].retry).toBeUndefined();
    expect(work().lastSession()).toEqual({ id: "new" });
  });

  it("keeps the earlier record on a result without its own", async () => {
    const { work } = capture();
    const deps = depsOf();
    const active = activeOf({ session: { id: "old" } });
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "succeeded" }),
    );
    await dispatchRemoteStepWithRetry(deps, active, "s", signal());
    await expect(work().attempt({ attemptNumber: 1 })).resolves.toEqual({
      status: "succeeded",
      session: { id: "old" },
    });
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "failed" }),
    );
    await expect(work().attempt({ attemptNumber: 1 })).resolves.toEqual({
      status: "failed",
    });
  });

  it("returns a result without any record as it is", async () => {
    const { work } = capture();
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "succeeded" }),
    );
    await dispatchRemoteStepWithRetry(depsOf(), activeOf(), "s", signal());
    await expect(work().attempt({ attemptNumber: 1 })).resolves.toEqual({
      status: "succeeded",
    });
  });

  it("fails with a changed context when nothing was dispatched", async () => {
    const { work } = capture();
    dispatchRemotePlanStep.mockReturnValue(undefined);
    await dispatchRemoteStepWithRetry(depsOf(), activeOf(), "s", signal());
    await expect(work().attempt({ attemptNumber: 1 })).rejects.toMatchObject({
      code: "plan_context_changed",
    });
  });
});

describe("dispatchRemoteStepWithRetry attempt retries", () => {
  it("resets the stored projection and hands retry terms to a later attempt", async () => {
    const { work } = capture();
    const deps = depsOf();
    const active = activeOf({ session: { id: "old", retry: { n: 1 } } });
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "succeeded", session: { id: "n" } }),
    );
    await dispatchRemoteStepWithRetry(deps, active, "s", signal());
    await work().attempt({ attemptNumber: 2, resumeSessionId: "r" });
    expect(deps.reset).toHaveBeenCalled();
    expect(dispatchRemotePlanStep.mock.calls[0][0].retry).toMatchObject({
      attemptNumber: 2,
      allowTerminalRerun: true,
      resumeSessionId: "r",
    });
  });

  it("keeps the earlier session when the reset finds no step, and throws without reset", async () => {
    const { work } = capture();
    const deps = depsOf();
    const noSteps: object = { steps: [] };
    deps.reset.mockResolvedValue(noSteps);
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "succeeded", session: { id: "n" } }),
    );
    const active = activeOf({ session: { id: "old" } });
    await dispatchRemoteStepWithRetry(deps, active, "s", signal());
    await work().attempt({ attemptNumber: 2 });
    expect(dispatchRemotePlanStep.mock.calls[0][0].retry.retry).toBeNull();

    const bare = { ...depsOf(), runs: {} };
    await dispatchRemoteStepWithRetry(
      bare,
      activeOf({ session: { id: "old" } }),
      "s",
      signal(),
    );
    await expect(work().attempt({ attemptNumber: 2 })).rejects.toMatchObject({
      code: "plan_remote_unavailable",
    });
  });

  it("skips the reset of a later attempt without any session", async () => {
    const { work } = capture();
    const deps = depsOf();
    dispatchRemotePlanStep.mockReturnValue(
      Promise.resolve({ status: "succeeded" }),
    );
    await dispatchRemoteStepWithRetry(deps, activeOf(), "s", signal());
    await work().attempt({ attemptNumber: 2 });
    expect(deps.reset).not.toHaveBeenCalled();
  });
});

describe("dispatchRemoteStepWithRetry failing dispatch", () => {
  async function failWith(
    error: unknown,
    attemptNumber: number,
    isAborted = false,
  ): Promise<unknown> {
    const controller = new AbortController();
    const { work } = capture();
    dispatchRemotePlanStep.mockReturnValue(Promise.reject(error));
    await dispatchRemoteStepWithRetry(
      depsOf(),
      activeOf(),
      "s",
      controller.signal,
    );
    if (isAborted) controller.abort();
    return work().attempt({ attemptNumber });
  }

  it("rethrows a pause, an abort and a first plain failure", async () => {
    const paused = new AgentPlanPausedError();
    await expect(failWith(paused, 2)).rejects.toBe(paused);
    await expect(failWith(new Error("a"), 2, true)).rejects.toThrow("a");
    await expect(failWith(new Error("b"), 1)).rejects.toThrow("b");
  });

  it("turns a later failure into a failed result", async () => {
    await expect(failWith("boom", 2)).resolves.toEqual({
      status: "failed",
      error: "code:boom",
    });
  });

  it("treats a refused continuation of the first attempt as failed", async () => {
    await expect(
      failWith(new AgentError("acp_session_resume_failed"), 1),
    ).resolves.toMatchObject({ status: "failed" });
    await expect(
      failWith(new AgentError("plan_invalid"), 1),
    ).rejects.toBeInstanceOf(AgentError);
  });
});

describe("dispatchRemoteStepWithRetry save", () => {
  it("stores the retry record and keeps the new session", async () => {
    const { work } = capture();
    const deps = depsOf();
    await dispatchRemoteStepWithRetry(
      deps,
      activeOf({ session: { id: "old" } }),
      "s",
      signal(),
    );
    await expect(work().save({ n: 2 })).resolves.toMatchObject({
      reset: true,
      retry: { n: 2 },
    });
  });

  it("stores nothing without a session", async () => {
    const { work } = capture();
    await dispatchRemoteStepWithRetry(depsOf(), activeOf(), "s", signal());
    await expect(work().save({ n: 2 })).resolves.toBeNull();
  });
});

describe("dispatchRemoteStepWithRetry when the retry loop ends with an error", () => {
  async function ended(
    reason: unknown,
    options: {
      dispatch?: boolean;
      session?: object | null;
      reset?: boolean;
    } = {},
  ): Promise<{ result: Promise<unknown> | null; deps: Dependencies }> {
    const controller = new AbortController();
    const deps = depsOf();
    if (options.reset === false) deps.reset.mockRejectedValue(new Error("db"));
    const active = activeOf({ session: options.session ?? null });
    runWithRetry.mockImplementation(async (work: Work) => {
      if (options.dispatch) {
        dispatchRemotePlanStep.mockReturnValue(
          Promise.resolve({ status: "succeeded" }),
        );
        await work.attempt({ attemptNumber: 1 });
      }
      controller.abort(reason);
      throw new Error("loop");
    });
    const result = dispatchRemoteStepWithRetry(
      deps,
      active,
      "s",
      controller.signal,
    );
    return { result, deps };
  }

  it("rethrows a detach", async () => {
    const reason = new AgentPlanRunnerDetachedError();
    const { result } = await ended(reason);
    await expect(result).rejects.toBe(reason);
  });

  it("answers a pause", async () => {
    const { result } = await ended(new AgentPlanPausedError());
    await expect(result).resolves.toEqual({ status: "paused" });
  });

  it("cancels with a request after a dispatch and keeps the spent budget", async () => {
    const { result, deps } = await ended("stop", {
      dispatch: true,
      session: { id: "x", retry: { state: "waiting" } },
    });
    await expect(result).resolves.toMatchObject({
      status: "cancelled",
      cancellation: "requested",
    });
    expect(deps.reset).toHaveBeenCalledWith(
      "run",
      "s",
      expect.objectContaining({
        retry: { state: "cancelled", nextAttemptAt: null },
      }),
    );
  });

  it("cancels without a dispatch and without a retry record", async () => {
    const { result, deps } = await ended("stop", { session: { id: "x" } });
    await expect(result).resolves.toMatchObject({
      cancellation: "not_started",
    });
    expect(deps.reset).not.toHaveBeenCalled();
  });

  it("survives a failing reset while ending", async () => {
    const { result } = await ended("stop", {
      session: { id: "x", retry: { state: "waiting" } },
      reset: false,
    });
    await expect(result).resolves.toMatchObject({ status: "cancelled" });
  });

  it("rethrows any other error", async () => {
    runWithRetry.mockRejectedValue(new Error("plain"));
    await expect(
      dispatchRemoteStepWithRetry(depsOf(), activeOf(), "s", signal()),
    ).rejects.toThrow("plain");
  });
});
