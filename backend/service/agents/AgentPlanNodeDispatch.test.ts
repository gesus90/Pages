import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import {
  dispatchPlanLocalNode,
  dispatchPlanLoop,
} from "./AgentPlanNodeDispatch";
import {
  readRunBranchBaseline,
  withRunBranch,
} from "./AgentPlanRunBranchCapture";
import { patchStep } from "./AgentPlanRunState";
import { skippedPlanScriptResult } from "./AgentPlanScriptResult";
import { invalidDecisionInput } from "./branching/AgentPlanDecisionValue";
import { createLoopHost } from "./loop/AgentPlanLoopEngineHost";
import { triggerOuterPlanStack } from "./stack/AgentPlanStackTrigger";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("./AgentPlanRunBranchCapture", () => ({
  readRunBranchBaseline: vi.fn(),
  withRunBranch: vi.fn(),
}));
vi.mock("./AgentPlanScriptResult", () => ({
  skippedPlanScriptResult: vi.fn(),
}));
vi.mock("./loop/AgentPlanLoopEngineHost", () => ({ createLoopHost: vi.fn() }));
vi.mock("./stack/AgentPlanStackTrigger", () => ({
  triggerOuterPlanStack: vi.fn(),
}));
vi.mock("./branching/AgentPlanDecisionValue", () => ({
  invalidDecisionInput: vi.fn(),
}));
vi.mock("./AgentPlanRunState", () => ({ patchStep: vi.fn() }));

type Mocks = Record<string, ReturnType<typeof vi.fn>>;

function activeOf(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    dispatched: new Set(["n"]),
    controllers: new Map(),
    hasPersistenceFailure: false,
    snapshot: { scripts: [{ step: { id: "n" } }], invocation: { id: "call" } },
    view: { status: "running", stopRequested: false, steps: [] },
    ...overrides,
  });
}

function contextOf(overrides: Record<string, unknown> = {}): {
  readonly context: never;
  readonly writes: { run: ReturnType<typeof vi.fn> };
  readonly dependencies: Record<string, Mocks | undefined>;
} {
  const writes = { run: vi.fn(async (work: () => Promise<void>) => work()) };
  const dependencies = {
    scripts: { run: vi.fn().mockResolvedValue({ status: "succeeded" }) },
    runs: { update: vi.fn().mockResolvedValue(undefined) },
    start: { control: vi.fn().mockResolvedValue(undefined) },
    decisions: { run: vi.fn().mockResolvedValue("decided") },
    swarms: { run: vi.fn().mockResolvedValue("swarmed") },
    invocations: {
      end: vi.fn().mockResolvedValue("ended"),
      signal: vi.fn().mockResolvedValue("signalled"),
      call: vi.fn().mockResolvedValue("called"),
    },
    ...overrides,
  };
  return {
    context: cast<never>({ writes, dependencies }),
    writes,
    dependencies: dependencies,
  };
}

/** The collaborator input a service received, with the callbacks the engine lends it. */
interface ServiceInput {
  readonly results: ReadonlyMap<string, unknown>;
  readonly authorize: () => Promise<void>;
  readonly save: (value: unknown) => Promise<void>;
}

function receivedInput(
  service: Mocks | undefined,
  method: string,
): ServiceInput {
  return cast<ServiceInput>(service?.[method]?.mock.calls[0]?.[0]);
}

/** The lifecycle hooks the engine lends to a running script. */
interface ScriptControlInput {
  readonly claimStart: () => void;
  readonly save: (record: unknown) => Promise<void>;
}

const controller = (): AbortController => new AbortController();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(withRunBranch).mockImplementation(
    ((result: unknown) => result) as never,
  );
});

describe("node types without a session", () => {
  it("fails a Git closeout of an earlier version", async () => {
    const active = activeOf();
    await expect(
      dispatchPlanLocalNode(
        active,
        cast<never>({ type: "git_closeout", id: "n" }),
        controller(),
        contextOf().context,
      ),
    ).resolves.toEqual({
      status: "failed",
      error: "plan_git_closeout_unsupported",
    });
    expect(
      (active as unknown as { dispatched: Set<string> }).dispatched.size,
    ).toBe(0);
  });

  it("skips a disabled script", async () => {
    vi.mocked(skippedPlanScriptResult).mockReturnValue("skipped" as never);
    const node = cast<never>({ type: "script", id: "n", disabled: true });
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        node,
        controller(),
        contextOf().context,
      ),
    ).resolves.toBe("skipped");
  });

  it("hands every other node to the engine", () => {
    expect(
      dispatchPlanLocalNode(
        activeOf(),
        cast<never>({ type: "agent", id: "n" }),
        controller(),
        contextOf().context,
      ),
    ).toBeNull();
  });

  it("triggers the next entry of a stack under the rights of the run", async () => {
    vi.mocked(triggerOuterPlanStack).mockResolvedValue("stacked" as never);
    const { context, dependencies } = contextOf();
    const node = cast<never>({ type: "stack", id: "n" });
    const active = activeOf();
    await expect(
      dispatchPlanLocalNode(active, node, controller(), context),
    ).resolves.toBe("stacked");
    const options = vi.mocked(triggerOuterPlanStack).mock.calls[0]?.[2];
    await options?.authorize();
    expect(dependencies.start?.control).toHaveBeenCalledWith(
      (active as unknown as { view: unknown }).view,
      (active as unknown as { snapshot: unknown }).snapshot,
      node,
    );
  });
});

const scriptNode = cast<never>({ type: "script", id: "n", disabled: false });

describe("scripts", () => {
  const node = scriptNode;

  it("runs the script and records its branch", async () => {
    vi.mocked(readRunBranchBaseline).mockResolvedValue("baseline" as never);
    vi.mocked(withRunBranch).mockReturnValue("branched" as never);
    const { context, dependencies } = contextOf();
    await expect(
      dispatchPlanLocalNode(activeOf(), node, controller(), context),
    ).resolves.toBe("branched");
    expect(dependencies.scripts?.run).toHaveBeenCalled();
    expect(vi.mocked(withRunBranch).mock.calls[0]?.[1]).toMatchObject({
      baseline: "baseline",
    });
  });

  it("fails without a frozen script or runner", async () => {
    const expected = {
      status: "failed",
      error: "plan_script_interpreter_unavailable",
    };
    await expect(
      dispatchPlanLocalNode(
        activeOf({ snapshot: { scripts: [] } }),
        node,
        controller(),
        contextOf().context,
      ),
    ).resolves.toEqual(expected);
    await expect(
      dispatchPlanLocalNode(
        activeOf({ snapshot: {} }),
        node,
        controller(),
        contextOf().context,
      ),
    ).resolves.toEqual(expected);
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        node,
        controller(),
        contextOf({ scripts: undefined }).context,
      ),
    ).resolves.toEqual(expected);
  });
});

describe("script control", () => {
  const node = scriptNode;

  async function control(
    active = activeOf(),
    abort = controller(),
  ): Promise<{
    readonly control: ScriptControlInput;
    readonly dependencies: Record<string, Mocks | undefined>;
  }> {
    const { context, dependencies } = contextOf();
    await dispatchPlanLocalNode(active, node, abort, context);
    return {
      control: cast<ScriptControlInput>(
        dependencies.scripts?.run?.mock.calls[0]?.[3],
      ),
      dependencies,
    };
  }

  it("claims the start of a running script once", async () => {
    const active = activeOf();
    const { control: scriptControl } = await control(active);
    (active as unknown as { dispatched: Set<string> }).dispatched.clear();
    scriptControl.claimStart();
    expect(
      (active as unknown as { dispatched: Set<string> }).dispatched,
    ).toContain("n");
  });

  it("refuses the start of a stopped or paused run", async () => {
    const abort = controller();
    const { control: scriptControl } = await control(activeOf(), abort);
    abort.abort(new Error("stopped"));
    expect(() => scriptControl.claimStart()).toThrow("stopped");
    const paused = activeOf({
      view: { status: "paused", stopRequested: false, steps: [] },
    });
    const { control: pausedControl } = await control(paused);
    expect(() => pausedControl.claimStart()).toThrow(AgentPlanPausedError);
  });

  it("saves the record of the script", async () => {
    const active = activeOf();
    const { control: scriptControl, dependencies } = await control(active);
    await scriptControl.save("record");
    expect(patchStep).toHaveBeenCalledWith(active, "n", { script: "record" });
    expect(dependencies.runs?.update).toHaveBeenCalled();
  });

  it("does not save after a stop request", async () => {
    const active = activeOf({
      view: { status: "running", stopRequested: true, steps: [] },
    });
    const { control: scriptControl } = await control(active);
    await scriptControl.save("record");
    expect(patchStep).not.toHaveBeenCalled();
  });

  it("aborts the run when the record cannot be persisted", async () => {
    const running = new AbortController();
    const active = activeOf({ controllers: new Map([["a", running]]) });
    const { control: scriptControl, dependencies } = await control(active);
    const failure = new Error("db down");
    dependencies.runs?.update?.mockRejectedValue(failure);
    await expect(scriptControl.save("record")).rejects.toBe(failure);
    expect(running.signal.aborted).toBe(true);
    expect(
      (active as unknown as { hasPersistenceFailure: boolean })
        .hasPersistenceFailure,
    ).toBe(true);
  });
});

describe("decisions", () => {
  const node = cast<never>({ type: "decision", id: "n" });

  it("is invalid without a decision service", async () => {
    vi.mocked(invalidDecisionInput).mockReturnValue("invalid" as never);
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        node,
        controller(),
        contextOf({ decisions: undefined }).context,
      ),
    ).resolves.toBe("invalid");
  });

  it("asks the model with the results of the run", async () => {
    const active = activeOf({
      view: {
        status: "running",
        steps: [{ id: "a" }, { id: "b" }],
      },
    });
    const { context, dependencies } = contextOf();
    await expect(
      dispatchPlanLocalNode(active, node, controller(), context),
    ).resolves.toBe("decided");
    const input = receivedInput(dependencies.decisions, "run");
    expect([...input.results.keys()]).toEqual(["a", "b"]);
    await input.authorize();
    expect(dependencies.start?.control).toHaveBeenCalled();
  });
});

describe("swarms", () => {
  const node = cast<never>({ type: "swarm", id: "n" });

  it("fails without a swarm service", async () => {
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        node,
        controller(),
        contextOf({ swarms: undefined }).context,
      ),
    ).resolves.toEqual({
      status: "failed",
      error: "plan_session_unavailable",
      output: null,
    });
  });

  it("runs the swarm and writes its board while the node runs", async () => {
    const active = activeOf({
      view: {
        status: "running",
        steps: [{ id: "n", status: "running" }],
      },
    });
    const { context, dependencies } = contextOf();
    await expect(
      dispatchPlanLocalNode(active, node, controller(), context),
    ).resolves.toBe("swarmed");
    const input = receivedInput(dependencies.swarms, "run");
    await input.authorize();
    expect(dependencies.start?.control).toHaveBeenCalled();
    await input.save("swarm");
    expect(patchStep).toHaveBeenCalledWith(active, "n", { swarm: "swarm" });
    expect(dependencies.runs?.update).toHaveBeenCalled();
  });

  it("does not write the board of a node that is no longer running", async () => {
    for (const steps of [[], [{ id: "n", status: "failed" }]]) {
      const active = activeOf({ view: { status: "running", steps } });
      const { context, dependencies } = contextOf();
      await dispatchPlanLocalNode(active, node, controller(), context);
      await receivedInput(dependencies.swarms, "run").save("swarm");
    }
    expect(patchStep).not.toHaveBeenCalled();
  });
});

describe("invocation nodes", () => {
  const jump = (direction: string): never =>
    cast<never>({ type: "jump", id: "n", direction });

  it("leaves a receiving jump and a plain end to the checkpoint", () => {
    const { context } = contextOf();
    expect(
      dispatchPlanLocalNode(activeOf(), jump("in"), controller(), context),
    ).toBeNull();
    expect(
      dispatchPlanLocalNode(
        activeOf({ snapshot: {} }),
        cast<never>({ type: "end", id: "n" }),
        controller(),
        context,
      ),
    ).toBeNull();
  });

  it("fails without an invocation service", async () => {
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        cast<never>({ type: "signal", id: "n" }),
        controller(),
        contextOf({ invocations: undefined }).context,
      ),
    ).resolves.toEqual({
      status: "failed",
      error: "plan_session_unavailable",
      output: null,
    });
  });

  it("hands back the returns of a called run, signals and calls", async () => {
    const { context, dependencies } = contextOf();
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        cast<never>({ type: "end", id: "n" }),
        controller(),
        context,
      ),
    ).resolves.toBe("ended");
    await expect(
      dispatchPlanLocalNode(
        activeOf(),
        cast<never>({ type: "signal", id: "n" }),
        controller(),
        context,
      ),
    ).resolves.toBe("signalled");
    await expect(
      dispatchPlanLocalNode(activeOf(), jump("out"), controller(), context),
    ).resolves.toBe("called");
    for (const method of ["end", "signal", "call"]) {
      const options = cast<ServiceInput>(
        dependencies.invocations?.[method]?.mock.calls[0]?.at(-1),
      );
      await options.authorize();
    }
    expect(dependencies.start?.control).toHaveBeenCalledTimes(3);
    const lent = cast<{ writes: unknown; runs: unknown }>(
      dependencies.invocations?.call?.mock.calls[0]?.[3],
    );
    expect(lent.writes).toBeDefined();
    expect(lent.runs).toBe(dependencies.runs);
  });
});

describe("dispatchPlanLoop", () => {
  it("runs the loop in a host bound to the run", async () => {
    vi.mocked(createLoopHost).mockReturnValue("host" as never);
    const { context, dependencies } = contextOf();
    const loops = { run: vi.fn().mockResolvedValue("looped") };
    const active = activeOf();
    const node = cast<never>({ type: "loop", id: "n" });
    await expect(
      dispatchPlanLoop(
        active,
        node,
        controller(),
        cast<never>({
          ...(context as object),
          loops,
        }),
      ),
    ).resolves.toBe("looped");
    expect(loops.run).toHaveBeenCalledWith(node, "host");
    await vi.mocked(createLoopHost).mock.calls[0]?.[2].authorize();
    expect(dependencies.start?.control).toHaveBeenCalledWith(
      (active as unknown as { view: unknown }).view,
      (active as unknown as { snapshot: unknown }).snapshot,
      node,
    );
  });
});
