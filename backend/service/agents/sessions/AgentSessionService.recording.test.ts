import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  FakeRecorder,
  lastRecorder,
} from "./AgentSessionServiceRecorderTestFixture";
import { checkSessionWorkspace } from "./AgentSessionWorkspace";
import { AgentSessionService } from "./AgentSessionService";
import {
  KEY,
  attemptOf,
  dependenciesOf,
  runOf,
  serviceOf,
} from "./AgentSessionServiceTestFixture";

import type { AgentSessionAttemptRecord } from "./AgentSessionStore";

const m = vi.hoisted(() => ({
  requireSessionAttempt: vi.fn(),
  sessionStart: vi.fn(),
}));

vi.mock("../usage/CodexRunUsage", () => ({ codexRunUsage: vi.fn() }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentSessionAttempts", () => ({
  requireSessionAttempt: m.requireSessionAttempt,
  sessionStart: m.sessionStart,
}));
vi.mock("./AgentSessionRecorder", async () => {
  const fixture = await import("./AgentSessionServiceRecorderTestFixture");
  return { AgentSessionRecorder: fixture.FakeRecorder };
});
vi.mock("./AgentSessionUsage", () => ({ UNKNOWN_CONTEXT: { unknown: true } }));
vi.mock("./AgentSessionWorkspace", () => ({ checkSessionWorkspace: vi.fn() }));

const NODE = {} as unknown as never;

function startOf(
  instanceId: string,
  attemptId: string,
  directory: string | null = null,
): Record<string, unknown> {
  return {
    connectionId: "connection",
    agentId: "agent",
    requestedModel: "model",
    key: { ...KEY, attemptId },
    userId: "user",
    provider: "codex",
    instanceId,
    groupId: null,
    directory,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  vi.resetAllMocks();
  FakeRecorder.created.length = 0;
  m.requireSessionAttempt.mockReturnValue(attemptOf());
});

describe("AgentSessionService recording", () => {
  it("records nothing for a node without an ACP attempt", () => {
    m.sessionStart.mockReturnValue(null);
    const { service } = serviceOf();
    expect(service.listen(NODE, "instance")).toBeUndefined();
    expect(FakeRecorder.created).toHaveLength(0);
  });

  it("starts a recorder and shares it with later members of the process", () => {
    const { service, dependencies } = serviceOf({
      saveUsage: vi.fn(),
    });
    m.sessionStart.mockReturnValueOnce(startOf("instance", "first"));
    const recorder = service.listen(NODE, "instance");
    expect(recorder).toBe(lastRecorder());
    expect(lastRecorder().current).toMatchObject({
      state: "running",
      context: { unknown: true },
      confirmedModel: { value: null, source: null, reportedAt: null },
      updatedAt: "now",
      workspace: null,
    });
    expect(dependencies.inbox.turnStarted).toHaveBeenCalledWith("instance");

    const first = lastRecorder();
    first.current = {
      ...first.current,
      context: { shared: true },
      confirmedModel: { value: "m", source: "s", reportedAt: "t" },
      confirmedReasoning: { value: "r", source: "s", reportedAt: "t" },
    } as unknown as AgentSessionAttemptRecord;
    m.sessionStart.mockReturnValueOnce(startOf("instance", "first"));
    service.listen(NODE, "instance");
    expect(FakeRecorder.created).toHaveLength(1);
    expect(first.bind).toHaveBeenLastCalledWith(
      expect.objectContaining({
        context: { shared: true },
        confirmedModel: { value: "m", source: "s", reportedAt: "t" },
        confirmedReasoning: { value: "r", source: "s", reportedAt: "t" },
      }),
    );

    m.sessionStart.mockReturnValueOnce(startOf("instance", "second"));
    service.listen(NODE, "instance");
    expect(first.bind).toHaveBeenLastCalledWith(
      expect.objectContaining({
        context: { unknown: true },
        confirmedModel: { value: "m", source: "s", reportedAt: "t" },
      }),
    );
  });

  it("uses the real clock without a configured one", () => {
    m.sessionStart.mockReturnValue(startOf("instance", "first"));
    const service = new AgentSessionService(
      dependenciesOf({ clock: undefined }),
    );
    service.listen(NODE, "instance");
    expect(lastRecorder().current.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT/u);
  });
});

describe("AgentSessionService workspace check", () => {
  it("stores the checked workspace", async () => {
    vi.mocked(checkSessionWorkspace).mockResolvedValue({
      directory: "/w",
    } as unknown as never);
    m.sessionStart.mockReturnValue(startOf("instance", "first", "/w"));
    const { service } = serviceOf();
    service.listen(NODE, "instance");
    await flush();
    expect(checkSessionWorkspace).toHaveBeenCalledWith(
      { directory: "/w", workspace: "/w" },
      "now",
    );
    expect(lastRecorder().current.workspace).toEqual({ directory: "/w" });
    expect(lastRecorder().settled).toHaveBeenCalled();
  });

  it("drops the result when the recorder moved to another attempt", async () => {
    m.sessionStart.mockReturnValue(startOf("instance", "first", "/w"));
    vi.mocked(checkSessionWorkspace).mockImplementation(async () => {
      lastRecorder().current = {
        ...lastRecorder().current,
        key: { ...KEY, attemptId: "moved" },
      };
      return { directory: "/w" } as unknown as never;
    });
    const { service } = serviceOf();
    service.listen(NODE, "instance");
    await flush();
    expect(lastRecorder().revise).not.toHaveBeenCalled();
  });

  it("notes an invalid workspace by its code", async () => {
    vi.mocked(checkSessionWorkspace).mockRejectedValue(
      new AgentError("workspace_path_invalid"),
    );
    m.sessionStart.mockReturnValue(startOf("instance", "first", "/w"));
    serviceOf().service.listen(NODE, "instance");
    await flush();
    expect(lastRecorder().note).toHaveBeenCalledWith({
      kind: "error",
      text: "workspace unavailable: workspace_path_invalid",
    });
  });

  it("notes any other failure as unreadable", async () => {
    vi.mocked(checkSessionWorkspace).mockRejectedValue(new Error("boom"));
    m.sessionStart.mockReturnValue(startOf("instance", "first", "/w"));
    serviceOf().service.listen(NODE, "instance");
    await flush();
    expect(lastRecorder().note).toHaveBeenCalledWith({
      kind: "error",
      text: "workspace unavailable: unreadable",
    });
  });
});

describe("AgentSessionService turn end", () => {
  function started(): ReturnType<typeof serviceOf> {
    const built = serviceOf();
    m.sessionStart.mockReturnValue(startOf("instance", "first"));
    built.service.listen(NODE, "instance");
    return built;
  }

  const record = { instanceId: "instance" } as unknown as never;

  it("does nothing without a record", async () => {
    const { service, dependencies } = started();
    await service.settle(null, { failure: null, errorCode: null });
    await service.released(null);
    expect(dependencies.inbox.turnEnded).not.toHaveBeenCalled();
  });

  it("marks a completed turn idle", async () => {
    const { service, dependencies } = started();
    await service.settle(record, { failure: null, errorCode: null });
    expect(lastRecorder().current.state).toBe("idle");
    expect(lastRecorder().note).not.toHaveBeenCalled();
    expect(dependencies.inbox.turnEnded).toHaveBeenCalledWith("instance");
  });

  it("notes a failed turn with its code", async () => {
    const { service } = started();
    await service.settle(record, {
      failure: "failed",
      errorCode: "E1",
    } as unknown as never);
    expect(lastRecorder().note).toHaveBeenCalledWith({
      kind: "error",
      text: "turn failed: E1",
    });
    expect(lastRecorder().current.state).toBe("failed");
  });

  it("names a turn that failed only by its code", async () => {
    const { service } = started();
    await service.settle(record, {
      failure: null,
      errorCode: "E2",
    } as unknown as never);
    expect(lastRecorder().note).toHaveBeenCalledWith({
      kind: "error",
      text: "turn failed: E2",
    });
  });

  it("marks a cancelled turn", async () => {
    const { service } = started();
    await service.settle(record, {
      failure: "cancelled",
      errorCode: null,
    } as unknown as never);
    expect(lastRecorder().note).toHaveBeenCalledWith({
      kind: "error",
      text: "turn cancelled",
    });
    expect(lastRecorder().current.state).toBe("cancelled");
  });

  it("still ends the turn of an unknown instance", async () => {
    const { service, dependencies } = serviceOf();
    await service.settle(record, { failure: null, errorCode: null });
    expect(dependencies.inbox.turnEnded).toHaveBeenCalledWith("instance");
  });

  it("abandons a node by settling and releasing it", async () => {
    const { service } = started();
    const recorder = lastRecorder();
    await service.abandon(record, "cancelled");
    expect(recorder.current.state).toBe("cancelled");
    await service.abandon(null, "failed");
  });

  it("releases live offers of the instance and ends active sessions", async () => {
    const { service } = started();
    const recorder = lastRecorder();
    const stop = vi.fn();
    service.offer(
      { attemptId: "a", instanceId: "instance" },
      { instruct: stop },
    );
    service.offer({ attemptId: "b", instanceId: "other" }, { instruct: stop });
    await service.released(record);
    expect(recorder.current.state).toBe("ended");
    await expect(
      service.cancel("user", { ...KEY, attemptId: "a" }, "turn"),
    ).resolves.toBe("nothing_running");
    await service.released(record);
    expect(recorder.revise).toHaveBeenCalledTimes(1);
  });

  it("keeps a state that is no longer active when released", async () => {
    const { service } = started();
    const recorder = lastRecorder();
    await service.settle(record, {
      failure: "failed",
      errorCode: null,
    } as unknown as never);
    await service.released(record);
    expect(recorder.current.state).toBe("failed");
  });
});

describe("AgentSessionService.offer", () => {
  it("withdraws only its own offer", async () => {
    const { service } = serviceOf();
    const cancelTurn = vi.fn(async () => true);
    const withdraw = service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), cancelTurn },
    );
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), cancelTurn },
    );
    withdraw();
    expect(await service.cancel("user", KEY, "turn")).toBe("turn_cancelled");
  });

  it("withdraws the current offer", async () => {
    const { service } = serviceOf();
    const withdraw = service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), cancelTurn: async () => true },
    );
    withdraw();
    expect(await service.cancel("user", KEY, "turn")).toBe("nothing_running");
  });
});

describe("AgentSessionService.cancel", () => {
  it("stops an active run for the run scope", async () => {
    const { service, dependencies } = serviceOf();
    expect(await service.cancel("user", KEY, "run")).toBe("run_stopped");
    expect(dependencies.runs.stop).toHaveBeenCalledWith("user", "run");
  });

  it("does nothing for an ended run", async () => {
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.runs.run).mockResolvedValue(runOf("succeeded"));
    expect(await service.cancel("user", KEY, "run")).toBe("nothing_running");
    expect(dependencies.runs.stop).not.toHaveBeenCalled();
  });

  it("reports no running turn without an offer or a cancel function", async () => {
    const { service } = serviceOf();
    expect(await service.cancel("user", KEY, "turn")).toBe("nothing_running");
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn() },
    );
    expect(await service.cancel("user", KEY, "turn")).toBe("nothing_running");
  });

  it("reports no running turn when the turn already ended", async () => {
    const { service, dependencies } = serviceOf();
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), cancelTurn: async () => false },
    );
    expect(await service.cancel("user", KEY, "turn")).toBe("nothing_running");
    expect(dependencies.journal.append).not.toHaveBeenCalled();
  });

  it("cancels a running turn and journals it", async () => {
    const { service, dependencies } = serviceOf();
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), cancelTurn: async () => true },
    );
    expect(await service.cancel("user", KEY, "turn")).toBe("turn_cancelled");
    expect(dependencies.journal.append).toHaveBeenCalledWith("attempt", [
      { turn: null, kind: "status", text: "turn cancelled by the executor" },
    ]);
  });
});

describe("AgentSessionService.send", () => {
  it("rejects a run that is not running", async () => {
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.runs.run).mockResolvedValue(runOf("paused"));
    await expect(service.send("user", KEY, input)).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("rejects a run with a stop requested", async () => {
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.runs.run).mockResolvedValue(
      runOf("running", { stopRequested: true }),
    );
    await expect(service.send("user", KEY, input)).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("rejects an empty instruction", async () => {
    const { service } = serviceOf();
    await expect(
      service.send("user", KEY, { text: "   " } as unknown as never),
    ).rejects.toMatchObject({ code: "plan_invalid" });
  });

  it("rejects an attempt without an open session", async () => {
    const { service } = serviceOf();
    await expect(service.send("user", KEY, input)).rejects.toMatchObject({
      code: "plan_session_unavailable",
    });
  });
});

const input = { text: "  go  " } as unknown as never;

describe("AgentSessionService.send into a running turn", () => {
  function steering(
    steer: (text: string) => Promise<boolean>,
  ): ReturnType<typeof serviceOf> {
    const built = serviceOf();
    built.service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), steer },
    );
    vi.mocked(built.dependencies.inbox.deliverNow).mockImplementation(
      async (target, instruction, deliver) => {
        await deliver({ text: instruction.text } as unknown as never);
        return { delivery: "started" } as unknown as never;
      },
    );
    return built;
  }

  it("steers the trimmed text", async () => {
    const steer = vi.fn(async () => true);
    const { service, dependencies } = steering(steer);
    await service.send("user", KEY, input);
    expect(steer).toHaveBeenCalledWith("go");
    expect(dependencies.inbox.deliverNow).toHaveBeenCalledWith(
      { attemptId: "attempt", instanceId: "instance", userId: "user" },
      { text: "go" },
      expect.any(Function),
    );
  });

  it("fails when the turn does not take the text", async () => {
    const { service } = steering(async () => false);
    await expect(service.send("user", KEY, input)).rejects.toMatchObject({
      code: "plan_session_unavailable",
    });
  });

  it("fails when the run stopped before the write", async () => {
    const { service, dependencies } = steering(async () => true);
    vi.mocked(dependencies.runs.run)
      .mockResolvedValueOnce(runOf())
      .mockResolvedValueOnce(runOf("paused"));
    await expect(service.send("user", KEY, input)).rejects.toBeInstanceOf(
      AgentError,
    );
  });

  it("fails when a stop was requested before the write", async () => {
    const { service, dependencies } = steering(async () => true);
    vi.mocked(dependencies.runs.run)
      .mockResolvedValueOnce(runOf())
      .mockResolvedValueOnce(runOf("running", { stopRequested: true }));
    await expect(service.send("user", KEY, input)).rejects.toBeInstanceOf(
      AgentError,
    );
  });

  it("fails when the offer was withdrawn before the write", async () => {
    const { service, dependencies } = steering(async () => true);
    vi.mocked(dependencies.inbox.deliverNow).mockImplementation(
      async (target, instruction, deliver) => {
        service.offer(
          { attemptId: "attempt", instanceId: "instance" },
          { instruct: vi.fn() },
        );
        await deliver({ text: instruction.text } as unknown as never);
        return {} as unknown as never;
      },
    );
    await expect(service.send("user", KEY, input)).rejects.toMatchObject({
      code: "plan_session_unavailable",
    });
  });
});

describe("AgentSessionService.send as a turn of its own", () => {
  function queueing(): ReturnType<typeof serviceOf> & {
    instruct: ReturnType<typeof vi.fn>;
    withdraw: () => void;
  } {
    const built = serviceOf();
    const instruct = vi.fn(async () => undefined);
    const withdraw = built.service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct },
    );
    vi.mocked(built.dependencies.inbox.send).mockImplementation(
      async (target, instruction, deliver) => {
        await deliver({ text: instruction.text } as unknown as never);
        return { delivery: "started" } as unknown as never;
      },
    );
    return { ...built, instruct, withdraw };
  }

  it("instructs the session with the trimmed text", async () => {
    const { service, instruct } = queueing();
    await service.send("user", KEY, input);
    expect(instruct).toHaveBeenCalledWith("go");
  });

  it("fails when the run stopped or the offer ended before the write", async () => {
    const paused = queueing();
    vi.mocked(paused.dependencies.runs.run)
      .mockResolvedValueOnce(runOf())
      .mockResolvedValueOnce(runOf("paused"));
    await expect(
      paused.service.send("user", KEY, input),
    ).rejects.toBeInstanceOf(AgentError);

    const stopping = queueing();
    vi.mocked(stopping.dependencies.runs.run)
      .mockResolvedValueOnce(runOf())
      .mockResolvedValueOnce(runOf("running", { stopRequested: true }));
    await expect(
      stopping.service.send("user", KEY, input),
    ).rejects.toBeInstanceOf(AgentError);

    const withdrawn = queueing();
    vi.mocked(withdrawn.dependencies.inbox.send).mockImplementation(
      async (target, instruction, deliver) => {
        withdrawn.withdraw();
        await deliver({ text: instruction.text } as unknown as never);
        return {} as unknown as never;
      },
    );
    await expect(
      withdrawn.service.send("user", KEY, input),
    ).rejects.toMatchObject({ code: "plan_session_unavailable" });
    expect(withdrawn.instruct).not.toHaveBeenCalled();
  });
});
