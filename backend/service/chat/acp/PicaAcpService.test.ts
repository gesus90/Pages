import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  PicaAcpJob: vi.fn(),
  employeeJobDependencies: vi.fn(),
  employeeToolDependencies: vi.fn(),
  keptPicaSession: vi.fn(),
  picaAcpRunner: vi.fn(),
  closeAgentToolkitJob: vi.fn(),
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("./PicaAcpJob", () => ({ PicaAcpJob: mocks.PicaAcpJob }));
vi.mock("./PicaAcpJobSetup", () => ({
  employeeJobDependencies: mocks.employeeJobDependencies,
  employeeToolDependencies: mocks.employeeToolDependencies,
  keptPicaSession: mocks.keptPicaSession,
}));
vi.mock("./PicaAcpRunners", () => ({ picaAcpRunner: mocks.picaAcpRunner }));
vi.mock("../toolkit/AgentToolkit", () => ({
  closeAgentToolkitJob: mocks.closeAgentToolkitJob,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
  logDiagnostic: mocks.logDiagnostic,
}));
vi.mock("../ChatSessionService", async () => {
  const { ChatError } = await import("@/backend/error/ChatErrors");
  return {
    readChatSessionId: (input: unknown): string => {
      if (typeof input !== "string" || input === "")
        throw new ChatError("invalidInput");
      return input;
    },
  };
});

import { PicaAcpService } from "./PicaAcpService";

import type { PicaAcpStart } from "./PicaAcpService";
import type { User } from "@/definition/User";

const JOB_ID = "11111111-1111-1111-1111-111111111111";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Fn = ReturnType<typeof vi.fn>;
type Doubles<Names extends string> = Record<Names, Fn>;

interface JobDouble extends Doubles<
  "isAccepting" | "steer" | "cancelTool" | "stop" | "run"
> {
  id: string;
  userId: string;
}

interface Harness {
  readonly service: PicaAcpService;
  readonly job: JobDouble;
  readonly completions: Deferred[];
  readonly dependencies: Record<
    | "sessions"
    | "messages"
    | "jobs"
    | "steers"
    | "acpSessions"
    | "requests"
    | "workspace",
    Record<string, Fn>
  >;
}

function jobDouble(overrides: Record<string, unknown> = {}): JobDouble {
  return {
    id: "job-1",
    userId: "user-1",
    isAccepting: vi.fn(() => true),
    steer: vi.fn(() => Promise.resolve("queued")),
    cancelTool: vi.fn(() => Promise.resolve(true)),
    stop: vi.fn(),
    run: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

const actor = doubleOf<User>({ id: "user-1" });

function agentOf(): Record<string, unknown> {
  return {
    connection: { id: "conn" },
    model: "model",
    reasoningEffort: "high",
  };
}

function build(
  overrides: Record<string, unknown> = {},
  jobOverrides: Record<string, unknown> = {},
): Harness {
  const job = jobDouble(jobOverrides);
  mocks.PicaAcpJob.mockImplementation(function () {
    return job;
  });
  const completions: Deferred[] = [];
  const dependencies = {
    sessions: {
      require: vi.fn((...args: string[]) => Promise.resolve({ id: args[1] })),
    },
    messages: {
      append: vi.fn(() => Promise.resolve({ id: "m1" })),
      messages: vi.fn(() => Promise.resolve([{ id: "m0" }])),
    },
    jobs: {
      interruptRunning: vi.fn(() => Promise.resolve(0)),
      find: vi.fn(() => Promise.resolve({ id: JOB_ID, sessionId: "s1" })),
      latest: vi.fn(() => Promise.resolve({ id: "job-l", sessionId: "s1" })),
      recent: vi.fn(() => Promise.resolve([{ id: "a" }, { id: "b" }])),
      events: vi.fn(() => Promise.resolve([] as unknown[])),
      create: vi.fn(() => Promise.resolve()),
      append: vi.fn(() => Promise.resolve()),
      finish: vi.fn(() => Promise.resolve()),
      findByMessage: vi.fn(() => Promise.resolve(null)),
    },
    steers: {
      create: vi.fn(() => Promise.resolve()),
      update: vi.fn(() => Promise.resolve()),
      list: vi.fn(() => Promise.resolve([] as unknown[])),
      selections: vi.fn(() => Promise.resolve(["sel"])),
    },
    acpSessions: { find: vi.fn(() => Promise.resolve(null as unknown)) },
    attachments: {
      pending: vi.fn(() => Promise.resolve(["att"])),
      link: vi.fn(() => Promise.resolve()),
    },
    requests: {
      cancel: vi.fn(),
      requireAdmission: vi.fn(),
      start: vi.fn(() => {
        const entry = deferred();
        completions.push(entry);
        return entry.promise;
      }),
    },
    workspace: {
      reserve: vi.fn(() => vi.fn(() => Promise.resolve())),
      prepare: vi.fn(() => Promise.resolve("/work")),
      remove: vi.fn(() => Promise.resolve()),
      sweep: vi.fn(() => Promise.resolve()),
    },
    ...overrides,
  };
  const service = new PicaAcpService(doubleOf(dependencies));
  return { service, dependencies, job, completions };
}

function startOf(overrides: Record<string, unknown> = {}): PicaAcpStart {
  return doubleOf<PicaAcpStart>({
    actor,
    request: {
      clientMessageId: "c1",
      sessionId: "s1",
      text: "hello",
      attachmentIds: [],
    },
    agent: agentOf(),
    brief: {},
    ...overrides,
  });
}

function runnerOf(overrides: Record<string, unknown> = {}): {
  profile: string;
  runOptions: Fn;
} {
  return {
    profile: "profile",
    runOptions: vi.fn(() => ({ access: "x" })),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.employeeJobDependencies.mockImplementation(() => ({
    requireCurrent: vi.fn(() => Promise.resolve()),
  }));
  mocks.employeeToolDependencies.mockReturnValue({ tools: true });
  mocks.keptPicaSession.mockReturnValue("kept");
  mocks.picaAcpRunner.mockImplementation(() => runnerOf());
});

describe("PicaAcpService steering", () => {
  it("returns null without a running job and recovers only once", async () => {
    const { service, dependencies } = build();
    expect(await service.steer(actor, startOf().request)).toBeNull();
    expect(await service.steer(actor, startOf().request)).toBeNull();
    expect(dependencies.jobs.interruptRunning).toHaveBeenCalledTimes(1);
  });

  it("retries recovery after a failure", async () => {
    const { service, dependencies } = build();
    dependencies.jobs.interruptRunning.mockRejectedValueOnce(new Error("no"));
    await expect(service.steer(actor, startOf().request)).rejects.toThrow("no");
    expect(await service.steer(actor, startOf().request)).toBeNull();
    expect(dependencies.jobs.interruptRunning).toHaveBeenCalledTimes(2);
  });

  it("steers a running job, marks a refused steer failed and waits for a closing job", async () => {
    const { service, dependencies, job, completions } = build();
    await service.start(startOf());
    const request = { ...startOf().request, isDeferred: true };
    expect(await service.steer(actor, request)).toEqual({
      messageId: "m1",
      jobId: "job-1",
      status: "queued",
    });
    expect(job.steer).toHaveBeenCalledWith(expect.anything(), true);
    job.steer.mockResolvedValueOnce(null);
    expect(await service.steer(actor, startOf().request)).toEqual({
      messageId: "m1",
      jobId: "job-1",
      status: "failed",
    });
    expect(dependencies.steers.update).toHaveBeenCalledWith("m1", "failed");
    job.isAccepting.mockReturnValueOnce(false);
    const pending = service.steer(actor, startOf().request);
    await vi.waitFor(() => expect(job.isAccepting).toHaveBeenCalledTimes(3));
    completions[0]?.resolve();
    expect(await pending).toBeNull();
  });

  it("ignores jobs of other people and conversations being deleted", async () => {
    const { service } = build();
    await service.start(startOf());
    const other = doubleOf<User>({ id: "user-2" });
    expect(await service.steer(other, startOf().request)).toBeNull();
    await service.forget("user-2", "s1");
    expect(await service.steer(actor, startOf().request)).toBeNull();
  });
});

describe("PicaAcpService start", () => {
  it("starts a Pica job through the admission and keeps the workspace", async () => {
    const admit = vi.fn((work: () => Promise<unknown>) => work());
    const { service, dependencies } = build({ admit });
    const started = await service.start(startOf());
    expect(started).toEqual({
      job: { id: JOB_ID, sessionId: "s1" },
      messageId: "m1",
    });
    expect(admit).toHaveBeenCalledTimes(1);
    expect(dependencies.requests.requireAdmission).toHaveBeenCalledWith(
      "user-1",
      expect.any(String),
      "person",
    );
    expect(dependencies.requests.start).toHaveBeenCalledWith(
      "user-1",
      "job-1",
      expect.any(Function),
      "person",
    );
    const release = dependencies.workspace.reserve.mock.results[0]?.value as {
      mock: { calls: unknown[] };
    };
    expect(release.mock.calls).toHaveLength(0);
  });

  it("starts an employee job without the admission and runs it", async () => {
    const admit = vi.fn((work: () => Promise<unknown>) => work());
    const onSettled = vi.fn();
    const toolkit = { name: "toolkit" };
    const { service, dependencies, job, completions } = build({ admit });
    const runner = runnerOf({ canResumeSession: false });
    await service.start(
      startOf({
        employee: { runner, onSettled, toolkit: () => toolkit },
      }),
    );
    expect(admit).not.toHaveBeenCalled();
    expect(dependencies.requests.requireAdmission).toHaveBeenCalledWith(
      "user-1",
      expect.any(String),
      "session",
    );
    const run = dependencies.requests.start.mock.calls[0] as unknown as [
      string,
      string,
      (signal: AbortSignal) => Promise<void>,
    ];
    await run[2](new AbortController().signal);
    expect(job.run).toHaveBeenCalled();
    completions[0]?.resolve();
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(mocks.picaAcpRunner).not.toHaveBeenCalled();
    expect(mocks.PicaAcpJob.mock.calls[0]?.[0]).toMatchObject({
      toolkit: { job: toolkit },
    });
  });

  it("releases the workspace when the start fails", async () => {
    const { service, dependencies } = build();
    const release = vi.fn(() => Promise.resolve());
    dependencies.workspace.reserve.mockReturnValue(release);
    dependencies.jobs.find.mockResolvedValueOnce(null);
    await expect(service.start(startOf())).rejects.toMatchObject({
      code: "sessionMissing",
    });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("refuses a second job and a deleting conversation", async () => {
    const { service } = build();
    await service.start(startOf());
    await expect(service.start(startOf())).rejects.toMatchObject({
      code: "requestBusy",
    });
    await service.forget("user-2", "s2");
    await expect(
      service.start(
        startOf({ request: { ...startOf().request, sessionId: "s2" } }),
      ),
    ).rejects.toMatchObject({ code: "sessionMissing" });
  });

  it("starts without a current check when the setup offers none", async () => {
    mocks.employeeJobDependencies.mockReturnValue({});
    const { service } = build();
    await expect(service.start(startOf())).resolves.toBeDefined();
  });
});

describe("PicaAcpService refusals", () => {
  it("refuses visibly when the registry rejects the job", async () => {
    const { service, dependencies } = build();
    dependencies.requests.start.mockImplementation(() => {
      throw new Error("busy");
    });
    await expect(service.start(startOf())).rejects.toThrow("busy");
    await vi.waitFor(() =>
      expect(dependencies.jobs.finish).toHaveBeenCalledWith(
        "job-1",
        "failed",
        "requestBusy",
      ),
    );
    expect(dependencies.jobs.append).toHaveBeenCalledWith("job-1", 1, {
      kind: "end",
      state: "failed",
      errorCode: "requestBusy",
    });
  });

  it("logs when the refusal itself fails", async () => {
    const { service, dependencies } = build();
    dependencies.requests.start.mockImplementation(() => {
      throw new Error("busy");
    });
    dependencies.jobs.append.mockRejectedValue(new Error("db"));
    await expect(service.start(startOf())).rejects.toThrow("busy");
    await vi.waitFor(() =>
      expect(mocks.logCaughtError).toHaveBeenCalledTimes(2),
    );
  });

  it("frees the running entry when the registry reports an error", async () => {
    const { service, completions } = build();
    await service.start(startOf());
    completions[0]?.reject(new Error("cancelled"));
    await service.settled(actor, "s1");
    expect(mocks.logCaughtError).toHaveBeenCalled();
    await expect(service.start(startOf())).resolves.toBeDefined();
  });
});

describe("PicaAcpService resumable sessions", () => {
  const stored = {
    connectionId: "conn",
    model: "model",
    reasoningEffort: "high",
    profile: "profile",
    throughMessageId: "m0",
    acpSessionId: "native",
  };

  async function resumeIdOf(
    storedSession: unknown,
    employee?: Record<string, unknown>,
  ): Promise<unknown> {
    const { service, dependencies } = build();
    dependencies.acpSessions.find.mockResolvedValue(storedSession);
    await service.start(startOf(employee ? { employee } : {}));
    return (
      mocks.PicaAcpJob.mock.calls.at(-1)?.[1] as {
        resumeSessionId: unknown;
      }
    ).resumeSessionId;
  }

  it("resumes a matching stored session", async () => {
    expect(await resumeIdOf(stored)).toBe("native");
  });

  it("starts fresh when nothing matches", async () => {
    expect(await resumeIdOf(null)).toBeNull();
    expect(await resumeIdOf({ ...stored, connectionId: "x" })).toBeNull();
    expect(await resumeIdOf({ ...stored, model: "x" })).toBeNull();
    expect(await resumeIdOf({ ...stored, reasoningEffort: "x" })).toBeNull();
    expect(await resumeIdOf({ ...stored, profile: "x" })).toBeNull();
    expect(await resumeIdOf({ ...stored, throughMessageId: "x" })).toBeNull();
  });

  it("starts fresh for a fresh employee session", async () => {
    const runner = runnerOf();
    expect(
      await resumeIdOf(stored, { runner, isFreshSession: true }),
    ).toBeNull();
    expect(await resumeIdOf(stored, { runner })).toBe("native");
  });
});

describe("PicaAcpService message storage", () => {
  it("adds the confirmation text only for an agent account", async () => {
    const { service } = build();
    const agentActor = doubleOf<User>({ id: "user-1", isAgent: true });
    const request = { ...startOf().request, confirmationText: "yes" };
    await service.start(startOf({ actor: agentActor, request }));
    await service.start(
      startOf({
        actor: agentActor,
        request: { ...request, sessionId: "s2", confirmationText: undefined },
      }),
    );
    expect(mocks.PicaAcpJob.mock.calls[0]?.[1]).toMatchObject({
      message: { confirmationText: "yes", attachments: ["att"] },
    });
    expect(mocks.PicaAcpJob.mock.calls[1]?.[1]).toMatchObject({
      message: { confirmationText: "" },
    });
  });
});

describe("PicaAcpService workspace release", () => {
  async function closedWith(
    pool: unknown,
    toolkit: boolean,
  ): Promise<{ release: ReturnType<typeof vi.fn> }> {
    const { service, dependencies } = build({ pool });
    const release = vi.fn(() => Promise.resolve());
    dependencies.workspace.reserve.mockReturnValue(release);
    const employee = {
      runner: runnerOf(),
      ...(toolkit ? { toolkit: () => ({ name: "kit" }) } : {}),
    };
    await service.start(startOf({ employee }));
    const closed = mocks.PicaAcpJob.mock.calls[0]?.[0] as {
      workspaceClosed: () => Promise<void>;
    };
    await closed.workspaceClosed();
    return { release };
  }

  it("releases without a pool", async () => {
    const { release } = await closedWith(undefined, false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(mocks.closeAgentToolkitJob).not.toHaveBeenCalled();
  });

  it("closes the pooled process and the toolkit first", async () => {
    const pool = {
      keepWorkspace: vi.fn(() => false),
      closeForWorkspace: vi.fn(() => Promise.resolve()),
    };
    const { release } = await closedWith(pool, true);
    expect(mocks.closeAgentToolkitJob).toHaveBeenCalledWith({ name: "kit" });
    expect(pool.closeForWorkspace).toHaveBeenCalledWith("s1");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("leaves the folder to a kept pooled process", async () => {
    const pool = {
      keepWorkspace: vi.fn(() => true),
      closeForWorkspace: vi.fn(),
    };
    const { release } = await closedWith(pool, false);
    expect(pool.closeForWorkspace).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });
});

describe("PicaAcpService control", () => {
  it("stops and cancels a tool only for the owner", async () => {
    const { service, dependencies, job } = build();
    await service.stop(actor, "s1");
    expect(await service.cancelTool(actor, "s1")).toBe(false);
    await service.start(startOf());
    const other = doubleOf<User>({ id: "user-2" });
    await service.stop(other, "s1");
    expect(await service.cancelTool(other, "s1")).toBe(false);
    expect(job.stop).not.toHaveBeenCalled();
    await service.stop(actor, "s1");
    expect(job.stop).toHaveBeenCalledTimes(1);
    expect(dependencies.requests.cancel).toHaveBeenCalledWith(
      "user-1",
      "job-1",
    );
    expect(await service.cancelTool(actor, "s1")).toBe(true);
  });

  it("forgets a conversation, waits for its job and closes the pool", async () => {
    const pool = { close: vi.fn(() => Promise.resolve()) };
    const { service, job, completions } = build({ pool });
    await service.start(startOf());
    const forgotten = service.forget("user-1", "s1");
    await vi.waitFor(() => expect(job.stop).toHaveBeenCalled());
    completions[0]?.resolve();
    await forgotten;
    expect(pool.close).toHaveBeenCalledWith("s1");
  });

  it("stops only Pica jobs", async () => {
    const { service, job, completions } = build();
    await service.start(startOf());
    await service.start(
      startOf({
        employee: { runner: runnerOf() },
        request: { ...startOf().request, sessionId: "s2" },
      }),
    );
    const stopped = service.stopAll();
    await vi.waitFor(() => expect(job.stop).toHaveBeenCalledTimes(1));
    completions[0]?.resolve();
    await stopped;
  });

  it("cleans up, also after a failed removal", async () => {
    const { service, dependencies, completions } = build();
    await service.cleanup("s1");
    dependencies.workspace.remove.mockRejectedValueOnce(new Error("rm"));
    await service.start(startOf());
    await service.cleanup("s1");
    expect(mocks.logDiagnostic).toHaveBeenCalledWith(
      "PicaAcpService",
      "error",
      expect.any(String),
      expect.any(Error),
    );
    completions[0]?.resolve();
  });

  it("runs the maintenance sweep and accepts later agent deletions", async () => {
    const { service, dependencies } = build();
    await service.runMaintenance();
    expect(dependencies.workspace.sweep).toHaveBeenCalledTimes(1);
    const deletions = doubleOf<
      Parameters<PicaAcpService["setAgentDeletions"]>[0]
    >({ name: "deletions" });
    service.setAgentDeletions(deletions);
    await service.start(startOf());
    expect(mocks.employeeJobDependencies.mock.calls[0]?.[2]).toBe(deletions);
  });
});

describe("PicaAcpService gates", () => {
  it("passes work of the job through the gate of its conversation", async () => {
    const { service } = build();
    await service.start(startOf());
    const specification = doubleOf<{
      gate: (task: () => Promise<string>) => Promise<string>;
    }>(mocks.PicaAcpJob.mock.calls[0]?.[1]);
    expect(await specification.gate(() => Promise.resolve("done"))).toBe(
      "done",
    );
  });

  it("sweeps resting gates but keeps the one of a running job", async () => {
    vi.useFakeTimers();
    try {
      const { service, job } = build();
      await service.start(startOf());
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await service.steer(actor, startOf().request);
      expect(job.steer).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a newer job of the conversation registered when an older one settles", async () => {
    const { service, completions, job } = build();
    const register = doubleOf<(...args: unknown[]) => void>(
      Reflect.get(service, "register"),
    );
    const options = { admission: "person", isEmployee: false };
    register.call(service, "s1", job, {
      ...options,
      onSettled: undefined,
    });
    const newer = jobDouble({ id: "job-2" });
    register.call(service, "s1", newer, { ...options, onSettled: undefined });
    completions[0]?.resolve();
    await vi.waitFor(() => expect(mocks.logCaughtError).not.toHaveBeenCalled());
    await Promise.resolve();
    const waiting = service.settled(actor, "s1");
    completions[1]?.resolve();
    await waiting;
  });

  it("settles only for the owner of the running job", async () => {
    const { service, completions } = build();
    await service.settled(actor, "s1");
    await service.start(startOf());
    await service.settled(doubleOf<User>({ id: "user-2" }), "s1");
    const waiting = service.settled(actor, "s1");
    completions[0]?.resolve();
    await waiting;
  });
});
