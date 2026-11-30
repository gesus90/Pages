import { beforeEach, describe, expect, it, vi } from "vitest";

import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";

import { createNodeRun } from "./AgentPlanNodeRun";
import {
  reattachRunnerStep,
  restoreRunnerSessions,
} from "./AgentPlanRunnerSessions";
import { planSessionReach } from "./AgentPlanSessionAccess";
import {
  storedPlanIteration,
  storedPlanNodeInput,
} from "./loop/AgentPlanStoredIteration";
import { sessionStart } from "./sessions/AgentSessionAttempts";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("@/definition/AgentPlanLoopResults", () => ({
  allPlanRunResults: vi.fn(),
}));
vi.mock("./AgentPlanNodeRun", () => ({ createNodeRun: vi.fn() }));
vi.mock("./AgentPlanSessionAccess", () => ({ planSessionReach: vi.fn() }));
vi.mock("./loop/AgentPlanStoredIteration", () => ({
  storedPlanIteration: vi.fn(),
  storedPlanNodeInput: vi.fn(),
}));
vi.mock("./sessions/AgentSessionAttempts", () => ({ sessionStart: vi.fn() }));

const options = { access: "read" };
const directory = { path: "/w" };

function recordOf(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    mode: "session",
    endedAt: null,
    runnerJob: "job",
    instanceId: "instance",
    contract: "contract",
    requested: { options, directory },
    ...overrides,
  };
}

function nodeOf(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    run: { id: "run", planId: "plan", userId: "user", steps: [] },
    snapshot: "snapshot",
    step: { step: { id: "step", instruction: "do" }, provider: "codex_cli" },
    control: { signal: "signal" },
    record: recordOf(),
    hasStarted: false,
    sessionGroup: undefined,
    ...overrides,
  });
}

function dependencies(extra: Record<string, unknown> = {}): {
  readonly d: never;
  readonly execution: Record<string, ReturnType<typeof vi.fn>>;
  readonly groups: { restore: ReturnType<typeof vi.fn> };
} {
  const execution = {
    reattach: vi.fn().mockResolvedValue("session"),
    restoreAccess: vi.fn().mockResolvedValue("mcp"),
  };
  const groups = { restore: vi.fn() };
  const d = {
    execution,
    start: {
      prepare: vi.fn().mockResolvedValue({
        input: { agent: "agent", runnerTarget: undefined },
      }),
    },
    groups,
    observer: vi.fn().mockReturnValue("observer"),
    ...extra,
  };
  return { d: d as never, execution, groups };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planSessionReach).mockReturnValue("reach" as never);
  vi.mocked(sessionStart).mockReturnValue(null);
});

describe("reattachRunnerStep", () => {
  function withPrevious(session: unknown, status = "running"): never {
    return nodeOf({
      run: {
        id: "run",
        planId: "plan",
        userId: "user",
        steps: [{ id: "step", status, session }],
      },
    });
  }

  it.each([
    ["other step", nodeOf()],
    ["not running", withPrevious(recordOf(), "failed")],
    ["a request", withPrevious(recordOf({ mode: "request" }))],
    ["ended", withPrevious(recordOf({ endedAt: "t" }))],
    ["without a job", withPrevious(recordOf({ runnerJob: null }))],
    ["without a session", withPrevious(undefined)],
  ])("does not reattach %s", (name, node) => {
    const finish = vi.fn();
    expect(reattachRunnerStep(node, dependencies().d, finish)).toBeNull();
    expect(finish).not.toHaveBeenCalled();
  });

  it("reattaches the saved claim and finishes it", async () => {
    const node = withPrevious(recordOf());
    const finish = vi.fn().mockResolvedValue({ status: "succeeded" });
    const { d, execution } = dependencies();
    const reattached = reattachRunnerStep(node, d, finish);
    await expect(reattached).resolves.toEqual({ status: "succeeded" });
    expect(finish).toHaveBeenCalledWith(node, "session", {
      contract: "contract",
      instruction: "do",
      reach: "reach",
    });
    expect(execution.reattach).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: "instance",
        mcp: "mcp",
        recording: undefined,
        resourceContext: {
          planId: "plan",
          runId: "run",
          stepId: "step",
          sessionScopeId: "step",
        },
      }),
      "job",
      "signal",
      "observer",
    );
    expect((node as unknown as { hasStarted: boolean }).hasStarted).toBe(true);
  });

  it.each([
    ["without a contract", { contract: undefined }],
    ["without options", { requested: { directory } }],
  ])("refuses a record %s", async (name, change) => {
    const node = withPrevious(recordOf(change));
    await expect(
      reattachRunnerStep(node, dependencies().d, vi.fn()),
    ).rejects.toThrow(
      expect.objectContaining({ code: "plan_context_changed" }),
    );
  });
});

function result(id: string, session: unknown, status = "running"): object {
  return { id, status, session };
}

function arrange(results: object[], node: Record<string, unknown>): void {
  vi.mocked(allPlanRunResults).mockReturnValue(results as never);
  vi.mocked(storedPlanNodeInput).mockReturnValue(
    cast<never>({
      run: "run",
      step: "step",
    }),
  );
  vi.mocked(storedPlanIteration).mockReturnValue(1);
  vi.mocked(createNodeRun).mockReturnValue(nodeOf(node));
}

const snapshot = cast<never>({ steps: [{ step: { id: "a" } }] });
const run = cast<never>({ id: "run" });

describe("restoreRunnerSessions", () => {
  it("skips results without a restorable session", async () => {
    const { d, execution } = dependencies();
    arrange(
      [
        result("a", undefined),
        result("a", recordOf({ mode: "request" })),
        result("a", recordOf({ endedAt: "t" })),
        result("a", recordOf({ runnerJob: null })),
        result("unknown", recordOf()),
      ],
      {},
    );
    await restoreRunnerSessions(run, snapshot, d);
    expect(createNodeRun).not.toHaveBeenCalled();
    expect(execution.reattach).not.toHaveBeenCalled();
  });

  it("restores one thread per shared session", async () => {
    const { d, execution, groups } = dependencies();
    arrange(
      [
        result("a", recordOf()),
        result("a", recordOf()),
        result("a", recordOf()),
      ],
      { sessionGroup: "group" },
    );
    await restoreRunnerSessions(run, snapshot, d);
    expect(execution.reattach).toHaveBeenCalledOnce();
    expect(groups.restore).toHaveBeenCalledWith(
      "run/group",
      expect.objectContaining({
        stepId: "step",
        userId: "user",
        mcp: "mcp",
        runnerIdentity: undefined,
      }),
    );
  });

  it("names the runner of a group thread", async () => {
    const { d, groups } = dependencies({
      start: {
        prepare: vi.fn().mockResolvedValue({
          input: {
            runnerTarget: { connectionId: "connection" },
            runnerCommand: { agentAccount: { id: "account" } },
          },
        }),
      },
    });
    arrange([result("a", recordOf())], { sessionGroup: "group" });
    await restoreRunnerSessions(run, snapshot, d);
    expect(groups.restore.mock.calls[0]?.[1].runnerIdentity).toEqual({
      connectionId: "connection",
      accountId: "account",
    });
  });

  it("names a runner without account", async () => {
    const { d, groups } = dependencies({
      start: {
        prepare: vi.fn().mockResolvedValue({
          input: { runnerTarget: { connectionId: "connection" } },
        }),
      },
    });
    arrange([result("a", recordOf())], { sessionGroup: "group" });
    await restoreRunnerSessions(run, snapshot, d);
    expect(groups.restore.mock.calls[0]?.[1].runnerIdentity).toEqual({
      connectionId: "connection",
      accountId: undefined,
    });
  });
});

describe("restoreRunnerSessions retention and wiring", () => {
  it("retains the finished members of a group", async () => {
    const retained = new Map<string, unknown[]>();
    const { d } = dependencies({ retained });
    arrange(
      [
        result("a", recordOf(), "succeeded"),
        result("a", recordOf(), "succeeded"),
      ],
      { sessionGroup: "group" },
    );
    await restoreRunnerSessions(run, snapshot, d);
    expect(retained.get("run/group")).toHaveLength(2);
  });

  it("does not retain running members or without a registry", async () => {
    const retained = new Map<string, unknown[]>();
    arrange([result("a", recordOf())], { sessionGroup: "group" });
    await restoreRunnerSessions(run, snapshot, dependencies({ retained }).d);
    expect(retained.size).toBe(0);
    arrange([result("a", recordOf(), "succeeded")], { sessionGroup: "group" });
    await restoreRunnerSessions(run, snapshot, dependencies().d);
  });

  it("leaves a node without a group alone and saves through the hook", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { d, execution } = dependencies({ save });
    arrange([result("a", recordOf())], {});
    await restoreRunnerSessions(run, snapshot, d);
    expect(execution.reattach).not.toHaveBeenCalled();
    const control = vi.mocked(createNodeRun).mock.calls[0]?.[3];
    await expect(control?.save(cast<never>({}))).resolves.toBeUndefined();
    expect(save).toHaveBeenCalled();
  });

  it("uses a no-op save without a hook", async () => {
    arrange([result("a", recordOf())], {});
    await restoreRunnerSessions(run, snapshot, dependencies().d);
    const control = vi.mocked(createNodeRun).mock.calls[0]?.[3];
    await expect(control?.save(cast<never>({}))).resolves.toBeUndefined();
  });

  it("refuses a record that cannot be reattached", async () => {
    const incomplete = dependencies({ execution: {} }).d;
    arrange([result("a", recordOf())], { sessionGroup: "group" });
    await expect(
      restoreRunnerSessions(run, snapshot, incomplete),
    ).rejects.toThrow(
      expect.objectContaining({ code: "plan_context_changed" }),
    );
  });
});
