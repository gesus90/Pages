import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import { AgentError } from "@/backend/error/AgentErrors";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import { RunnerPlanScripts } from "./RunnerPlanScripts";

import type { ManagedRunnerTransport } from "./RunnerManagedJobs";
import type { RunnerJobResult } from "@/definition/RunnerProtocol";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { ScriptRunControl } from "@/backend/service/agents/AgentPlanScriptRunner";
import type { AgentPlanScriptPreparation } from "@/backend/service/agents/AgentPlanScriptPreparation";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  reattach: vi.fn(),
  setRunPaused: vi.fn(),
  wait: vi.fn(),
  stackInput: vi.fn(),
}));

vi.mock("./RunnerManagedJobs", () => ({
  RunnerManagedJobs: class {
    public run = mocks.run;
    public reattach = mocks.reattach;
    public setRunPaused = mocks.setRunPaused;
  },
}));
vi.mock("@/backend/service/agents/AgentPlanPauseGate", () => ({
  planPauseGate: () => ({ wait: mocks.wait }),
}));
vi.mock("@/backend/service/agents/stack/AgentPlanStackInputs", () => ({
  planStackScriptInput: mocks.stackInput,
}));
vi.mock("@/backend/service/agents/AgentPlanScriptInputs", () => ({
  scriptInputJson: () => "{}",
}));
vi.mock("@/backend/service/agents/AgentPlanScriptResult", () => ({
  assessPlanScriptResult: (step: unknown, result: unknown) => result,
}));

interface Fixture {
  readonly interpreterPath: string;
  readonly isRemote: boolean;
  readonly outputs: readonly string[];
}

const SOURCE = { source: true };
const REMOTE_CONNECTION = "remote-connection";

interface DispatchRequest {
  readonly connectionId: string;
  readonly binding: Record<string, unknown>;
  readonly command: {
    readonly hasOutput: boolean;
    readonly program: { readonly interpreter: unknown };
  };
}

function dispatchRequest(): DispatchRequest {
  return cast<DispatchRequest>(mocks.run.mock.calls[0]?.[0]);
}

function cast<T>(value: unknown): T {
  return value as T;
}

function scriptFixture(options: Fixture): Record<string, unknown> {
  return {
    step: {
      id: "step-1",
      timeoutSeconds: 30,
      content: "echo hi",
      outputs: options.outputs,
      executionTarget: options.isRemote ? { kind: "remote" } : undefined,
    },
    workspace: { path: "/work" },
    interpreter: { id: "bash", path: options.interpreterPath },
  };
}

function createRun(
  overrides: Record<string, unknown> = {},
): Parameters<RunnerPlanScripts["run"]>[0] {
  return cast({
    id: "run-1",
    userId: "user-1",
    planId: "plan-1",
    planRevision: 3,
    steps: [],
    ...overrides,
  });
}

function createSnapshot(
  remoteSteps?: readonly unknown[],
): Parameters<RunnerPlanScripts["run"]>[1] {
  return cast({ plan: { id: "plan-1" }, remoteSteps });
}

function createControl(signal = new AbortController().signal): {
  readonly control: ScriptRunControl;
  readonly saved: AgentPlanScriptRun[];
  readonly claimStart: ReturnType<typeof vi.fn>;
} {
  const saved: AgentPlanScriptRun[] = [];
  const claimStart = vi.fn();
  return {
    control: {
      signal,
      claimStart,
      save: async (record) => {
        saved.push(record);
      },
    },
    saved,
    claimStart,
  };
}

function createDoubles(interpreters: readonly { path: string }[]): {
  readonly scripts: RunnerPlanScripts;
  readonly reauthorize: ReturnType<typeof vi.fn>;
  readonly authorizeRemote: ReturnType<typeof vi.fn>;
  readonly ready: ReturnType<typeof vi.fn>;
  readonly readTask: ReturnType<typeof vi.fn>;
} {
  const reauthorize = vi.fn(async () => undefined);
  const readTask = vi.fn(async () => ({}));
  const authorizeRemote = vi.fn(async () => undefined);
  const ready = vi.fn(async () => interpreters);
  const scripts = new RunnerPlanScripts(
    cast<AgentPlanScriptPreparation>({ reauthorize, readTask }),
    cast<ManagedRunnerTransport>({ ready }),
    cast<AgentPlanRunRepository>({}),
    authorizeRemote,
  );
  return { scripts, reauthorize, authorizeRemote, ready, readTask };
}

const CONFIRMED: RunnerJobResult = {
  output: "out",
  closeout: "confirmed",
  exitCode: 0,
};

function queueResult(result: RunnerJobResult): void {
  mocks.run.mockImplementation(
    async (job: { dispatched: (job: unknown) => Promise<void> }) => {
      await job.dispatched({ jobId: "job-1" });
      return result;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.wait.mockResolvedValue(undefined);
  mocks.stackInput.mockResolvedValue(
    scriptFixture({
      interpreterPath: "/usr/bin/bash",
      isRemote: false,
      outputs: ["a"],
    }),
  );
});

describe("RunnerPlanScripts local dispatch", () => {
  it("dispatches a fresh local script and records the job", async () => {
    queueResult(CONFIRMED);
    const { scripts, reauthorize, readTask } = createDoubles([
      { path: "/usr/bin/bash" },
    ]);
    const { control, saved, claimStart } = createControl();

    const result = await scripts.run(
      createRun(),
      createSnapshot(),
      cast(SOURCE),
      control,
    );

    expect(reauthorize).toHaveBeenCalledOnce();
    expect(claimStart).toHaveBeenCalledOnce();
    const request = dispatchRequest();
    expect(request.connectionId).toBe(LOCAL_RUNNER_CONNECTION_ID);
    expect(request.binding).toMatchObject({
      managed: true,
      ownerStepId: "step-1",
      stepId: "step-1",
      planRevision: 3,
    });
    expect(request.command).toMatchObject({
      outputBytes: 262144,
      streamBytes: 131072,
      hasOutput: true,
      workspace: "/work",
    });
    expect(saved).toHaveLength(3);
    expect(saved[1]?.runnerJob?.jobId).toBe("job-1");
    expect(result).toMatchObject({
      status: "succeeded",
      cancellation: "none",
      output: "out",
      error: null,
    });
    const taskReader = cast<{ readTask: (id: string) => Promise<unknown> }>(
      mocks.stackInput.mock.calls[0]?.[1],
    );
    await taskReader.readTask("task-1");
    expect(readTask).toHaveBeenCalledWith("user-1", { id: "plan-1" }, "task-1");
  });
});

describe("RunnerPlanScripts script records", () => {
  it("hides the output of a script without declared outputs", async () => {
    mocks.stackInput.mockResolvedValue(
      scriptFixture({
        interpreterPath: "/usr/bin/bash",
        isRemote: false,
        outputs: [],
      }),
    );
    queueResult(CONFIRMED);
    const { scripts } = createDoubles([{ path: "/usr/bin/bash" }]);

    const result = await scripts.run(
      createRun(),
      createSnapshot(),
      cast(SOURCE),
      createControl().control,
    );

    expect(result).toMatchObject({ output: null });
    expect(dispatchRequest().command.hasOutput).toBe(false);
  });

  it("owns the script through the loop that contains it and survives a missing process identity", async () => {
    queueResult(CONFIRMED);
    const { scripts } = createDoubles([{ path: "/usr/bin/bash" }]);
    const getuid = process.getuid;
    const getgid = process.getgid;
    Object.assign(process, { getuid: undefined, getgid: undefined });
    const run = createRun({
      loops: [
        { id: "other", iterations: [{ nodes: [{ id: "x" }] }] },
        { id: "loop-1", iterations: [{ nodes: [{ id: "step-1" }] }] },
      ],
    });
    const { control, saved } = createControl();

    try {
      await scripts.run(run, createSnapshot(), cast(SOURCE), control);
    } finally {
      Object.assign(process, { getuid, getgid });
    }

    expect(dispatchRequest().binding.ownerStepId).toBe("loop-1");
    expect(saved[0]).toMatchObject({ uid: -1, gid: -1 });
  });

  it("reattaches a running script and skips the pause gate after cancellation", async () => {
    mocks.reattach.mockResolvedValue({
      ...CONFIRMED,
      closeout: "failed",
      exitCode: null,
    });
    const { scripts, reauthorize } = createDoubles([]);
    const abort = new AbortController();
    abort.abort();
    const { control, saved, claimStart } = createControl(abort.signal);
    const previous = {
      runnerJob: { connectionId: "c", jobId: "job-9", attemptId: "attempt-9" },
      attemptId: "attempt-9",
    };
    const run = createRun({
      steps: [
        { id: "other", status: "running" },
        { id: "step-1", status: "running", script: previous },
      ],
    });

    const result = await scripts.run(
      run,
      createSnapshot(),
      cast(SOURCE),
      control,
    );

    expect(mocks.reattach).toHaveBeenCalledWith(
      previous.runnerJob,
      "run-1",
      abort.signal,
    );
    expect(reauthorize).not.toHaveBeenCalled();
    expect(claimStart).not.toHaveBeenCalled();
    expect(mocks.wait).not.toHaveBeenCalled();
    expect(saved).toHaveLength(2);
    expect(result).toMatchObject({
      status: "failed",
      error: "plan_script_cleanup",
    });
  });
});

describe("RunnerPlanScripts reattachment", () => {
  it("starts fresh when the previous step is not running", async () => {
    queueResult(CONFIRMED);
    const { scripts } = createDoubles([{ path: "/usr/bin/bash" }]);
    const run = createRun({
      steps: [
        {
          id: "step-1",
          status: "failed",
          script: { runnerJob: { jobId: "old" } },
        },
      ],
    });

    await scripts.run(
      run,
      createSnapshot(),
      cast(SOURCE),
      createControl().control,
    );

    expect(mocks.reattach).not.toHaveBeenCalled();
    expect(mocks.run).toHaveBeenCalledOnce();
    expect(mocks.wait).toHaveBeenCalledOnce();
  });

  it("fails when the previous record loses its job between reads", async () => {
    let reads = 0;
    const previous = {
      get runnerJob(): object | undefined {
        reads += 1;
        return reads === 1 ? { jobId: "job" } : undefined;
      },
    };
    const { scripts } = createDoubles([]);
    const run = createRun({
      steps: [{ id: "step-1", status: "running", script: previous }],
    });

    await expect(
      scripts.run(run, createSnapshot(), cast(SOURCE), createControl().control),
    ).rejects.toThrow(new AgentError("plan_context_changed"));
  });

  it("delegates pausing to the managed jobs", async () => {
    const { scripts } = createDoubles([]);
    mocks.setRunPaused.mockResolvedValue(undefined);

    await scripts.setRunPaused("run-1", true);

    expect(mocks.setRunPaused).toHaveBeenCalledWith("run-1", true);
  });
});

describe("RunnerPlanScripts interpreter selection", () => {
  let folder = "";

  beforeEach(async () => {
    const root = pagesTempDirectory("runner-plan-scripts-tests");
    await mkdir(root, { recursive: true, mode: 0o700 });
    folder = await mkdtemp(path.join(root, "case-"));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  async function runWith(
    selected: string,
    catalog: readonly string[],
  ): Promise<unknown> {
    mocks.stackInput.mockResolvedValue(
      scriptFixture({
        interpreterPath: selected,
        isRemote: false,
        outputs: [],
      }),
    );
    queueResult(CONFIRMED);
    const { scripts } = createDoubles(
      catalog.map((entry) => ({ path: entry })),
    );
    await scripts.run(
      createRun(),
      createSnapshot(),
      cast(SOURCE),
      createControl().control,
    );
    return dispatchRequest().command.program.interpreter;
  }

  it("matches a catalog path that links to the selected program", async () => {
    const target = path.join(folder, "bash-5");
    const link = path.join(folder, "bash");
    await writeFile(target, "");
    await symlink(target, link);
    const other = path.join(folder, "missing");

    const interpreter = await runWith(target, [other, link]);

    expect(interpreter).toEqual({ path: link });
  });

  it("rejects a selected program that cannot be resolved", async () => {
    await expect(
      runWith(path.join(folder, "gone"), [path.join(folder, "gone-too")]),
    ).rejects.toThrow(new AgentError("plan_script_interpreter_unavailable"));
  });

  it("rejects a program that no catalog entry resolves to", async () => {
    const selected = path.join(folder, "bash");
    await writeFile(selected, "");

    await expect(
      runWith(selected, [path.join(folder, "none")]),
    ).rejects.toThrow(new AgentError("plan_script_interpreter_unavailable"));
  });
});

describe("RunnerPlanScripts remote dispatch", () => {
  const remoteSnapshot = (): ReturnType<typeof createSnapshot> =>
    createSnapshot([
      { step: { id: "other" }, target: { connectionId: "x" } },
      { step: { id: "step-1" }, target: { connectionId: REMOTE_CONNECTION } },
    ]);

  beforeEach(() => {
    mocks.stackInput.mockResolvedValue(
      scriptFixture({
        interpreterPath: "/remote/bash",
        isRemote: true,
        outputs: ["a"],
      }),
    );
  });

  it("authorizes and dispatches to the remote connection with the smaller output bound", async () => {
    queueResult(CONFIRMED);
    const { scripts, authorizeRemote, reauthorize, ready } = createDoubles([
      { path: "/other" },
      { path: "/remote/bash" },
    ]);

    await scripts.run(
      createRun(),
      remoteSnapshot(),
      cast(SOURCE),
      createControl().control,
    );

    expect(authorizeRemote).toHaveBeenCalledOnce();
    expect(reauthorize).not.toHaveBeenCalled();
    expect(ready).toHaveBeenCalledWith("user-1", REMOTE_CONNECTION);
    const request = dispatchRequest();
    expect(request.connectionId).toBe(REMOTE_CONNECTION);
    expect(request.command).toMatchObject({ outputBytes: 65536 });
    expect(request.command).not.toHaveProperty("streamBytes");
  });

  it("rejects a remote catalog without the selected program", async () => {
    const { scripts } = createDoubles([{ path: "/other" }]);

    await expect(
      scripts.run(
        createRun(),
        remoteSnapshot(),
        cast(SOURCE),
        createControl().control,
      ),
    ).rejects.toThrow(new AgentError("plan_script_interpreter_unavailable"));
  });
});

describe("RunnerPlanScripts outcome mapping", () => {
  async function outcome(
    result: Partial<RunnerJobResult>,
  ): Promise<Record<string, unknown>> {
    queueResult({ ...CONFIRMED, ...result });
    const { scripts } = createDoubles([{ path: "/usr/bin/bash" }]);
    const { control } = createControl();
    const mapped = await scripts.run(
      createRun(),
      createSnapshot(),
      cast(SOURCE),
      control,
    );
    return cast<Record<string, unknown>>(mapped);
  }

  it("treats a clean exit as success and a failing exit as an exit failure", async () => {
    expect(await outcome({})).toMatchObject({
      status: "succeeded",
      error: null,
    });
    expect(await outcome({ exitCode: 2 })).toMatchObject({
      status: "failed",
      error: "plan_script_exit",
    });
  });

  it("maps each runner reason to its failure", async () => {
    const reasons = [
      ["timeout", "timeout"],
      ["output_limit", "output_limit"],
      ["encoding", "encoding"],
      ["credentials", "credentials"],
      ["storage", "io"],
      ["spawn", "spawn"],
      ["lost", "spawn"],
    ] as const;
    for (const [reason, failure] of reasons)
      expect(await outcome({ reason })).toMatchObject({
        error: `plan_script_${failure}`,
      });
  });

  it("separates exits by signal and confirms cancellation", async () => {
    expect(await outcome({ reason: "exit", signal: "SIGKILL" })).toMatchObject({
      error: "plan_script_signal",
    });
    expect(await outcome({ reason: "exit" })).toMatchObject({
      error: "plan_script_exit",
    });
    expect(await outcome({ reason: "cancelled" })).toMatchObject({
      status: "cancelled",
      cancellation: "confirmed",
      error: "plan_script_cancelled",
    });
  });
});
