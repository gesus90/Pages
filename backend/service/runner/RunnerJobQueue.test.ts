import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import { runnerPlanBindingSchema } from "@/definition/RunnerProtocol";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import { RunnerJobQueue } from "./RunnerJobQueue";

import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RunnerExecution } from "@/definition/RunnerExecution";
import type { RunnerJob, RunnerPlanBinding } from "@/definition/RunnerProtocol";

type QueueContext = ConstructorParameters<typeof RunnerJobQueue>[0];
type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;

interface Doubles {
  readonly queue: RunnerJobQueue;
  readonly find: Mock;
  readonly archivedAttempt: Mock;
  readonly checkpoint: Mock;
  readonly authorizeBinding: Mock;
  readonly requireDispatchFence: Mock;
  readonly bindManaged: Mock;
  readonly dispatch: Mock;
  readonly observe: Mock;
  readonly hasLiveHistory: Mock;
  readonly requireUsable: Mock;
  readonly checkOutput: Mock;
}

interface SetupOptions {
  readonly record?: RunnerRecord | null;
  readonly withEvents?: boolean;
  readonly withArchive?: boolean;
}

function binding(
  overrides: Partial<RunnerPlanBinding> = {},
): RunnerPlanBinding {
  // Parsing fixes the key order that content digests of a binding depend on.
  return runnerPlanBindingSchema.parse({
    planId: randomUUID(),
    runId: randomUUID(),
    stepId: randomUUID(),
    attemptId: randomUUID(),
    planRevision: 1,
    ...overrides,
  });
}

function cliProgram(
  overrides: Record<string, unknown> = {},
  route: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "cli",
    route: {
      connectionId: randomUUID(),
      workspaceId: randomUUID(),
      catalogRevision: "r1",
      ...route,
    },
    model: "model",
    reasoningEffort: null,
    prompt: "prompt",
    access: "read_only",
    ...overrides,
  };
}

function execution(
  overrides: Record<string, unknown> = {},
  program: Record<string, unknown> = cliProgram(),
): RunnerExecution {
  return {
    version: 1,
    revision: 1,
    workspace: "/work",
    timeoutSeconds: 10,
    outputBytes: 100,
    input: "",
    program,
    ...overrides,
  } as unknown as RunnerExecution;
}

function recordOf(
  state: Record<string, unknown> = {},
  connectionId = "c1",
): RunnerRecord {
  return {
    connectionId,
    runnerId: "runner",
    tokenHash: "hash",
    connectionRevision: 1,
    state: {
      version: 1,
      sessionId: "session",
      sequence: 0,
      lastEventId: null,
      jobs: [],
      managedExecutionVersion: 1,
      planControlVersion: 1,
      ...state,
    },
  } as unknown as RunnerRecord;
}

function job(overrides: Record<string, unknown>): RunnerJob {
  return {
    jobId: randomUUID(),
    sessionId: "session",
    status: "running",
    ...overrides,
  } as unknown as RunnerJob;
}

function setup(options: SetupOptions = {}): Doubles {
  const record = options.record === undefined ? recordOf() : options.record;
  const find = vi.fn().mockResolvedValue(record);
  const archivedAttempt = vi.fn().mockResolvedValue(undefined);
  const checkpoint = vi.fn(
    async (
      ...args: [string, unknown, (transaction: unknown) => Promise<void>]
    ) => args[2]({}),
  );
  const authorizeBinding = vi.fn().mockResolvedValue(undefined);
  const requireDispatchFence = vi.fn().mockResolvedValue(undefined);
  const bindManaged = vi.fn().mockResolvedValue(undefined);
  const dispatch = vi.fn();
  const observe = vi.fn();
  const hasLiveHistory = vi.fn().mockReturnValue(false);
  const requireUsable = vi.fn().mockResolvedValue(undefined);
  const checkOutput = vi.fn();
  const context = {
    repository: {
      find,
      checkpoint,
      ...(options.withArchive === false ? {} : { archivedAttempt }),
    },
    ...(options.withEvents === false
      ? {}
      : { events: { authorizeBinding, requireDispatchFence, bindManaged } }),
    writes: new SerialQueue(),
    requireUsable,
    requireRevision: vi.fn().mockResolvedValue(undefined),
    checkOutput,
    dispatch,
    observe,
    hasLiveHistory,
  } as unknown as QueueContext;
  return {
    queue: new RunnerJobQueue(context),
    find,
    archivedAttempt,
    checkpoint,
    authorizeBinding,
    requireDispatchFence,
    bindManaged,
    dispatch,
    observe,
    hasLiveHistory,
    requireUsable,
    checkOutput,
  };
}

describe("RunnerJobQueue admission", () => {
  it("records and dispatches a plain job without command", async () => {
    const doubles = setup();

    const created = await doubles.queue.enqueue("u1", "c1");

    expect(created.status).toBe("queued");
    expect(doubles.requireUsable).toHaveBeenCalledWith("u1", "c1");
    expect(doubles.dispatch).toHaveBeenCalledWith("c1", created, undefined);
    expect(doubles.observe).toHaveBeenCalledWith("c1", [created]);
    expect(created.canFreezeExecution).toBe(false);
  });

  it("rejects an invalid command", async () => {
    const doubles = setup();

    await expect(
      doubles.queue.enqueue("u1", "c1", undefined, execution({ version: 2 })),
    ).rejects.toThrow();
  });

  it("rejects a command above the transport budget", async () => {
    const doubles = setup();
    const large = execution({ input: "é".repeat(600_000) });

    await expect(
      doubles.queue.enqueue("u1", "c1", undefined, large),
    ).rejects.toThrow("Runner command exceeds transport budget");
  });

  it("rejects an invalid binding", async () => {
    const doubles = setup();

    await expect(
      doubles.queue.enqueue("u1", "c1", {
        planId: "x",
      } as unknown as RunnerPlanBinding),
    ).rejects.toThrow();
  });

  it("rejects a missing runner record", async () => {
    const doubles = setup({ record: null });

    await expect(doubles.queue.enqueue("u1", "c1")).rejects.toThrow(
      "Runner queue unavailable",
    );
  });

  it("requires the plan event service for a binding", async () => {
    const doubles = setup({ withEvents: false });

    await expect(doubles.queue.enqueue("u1", "c1", binding())).rejects.toThrow(
      "Runner plan binding unavailable",
    );
  });

  it("binds an unmanaged plan job through the events service", async () => {
    const doubles = setup();
    const plan = binding();

    const created = await doubles.queue.enqueue("u1", "c1", plan, execution());

    expect(doubles.authorizeBinding).toHaveBeenCalledWith("u1", "c1", plan);
    expect(doubles.archivedAttempt).not.toHaveBeenCalled();
    expect(doubles.requireDispatchFence).toHaveBeenCalledWith({}, plan);
    expect(doubles.bindManaged).toHaveBeenCalledWith({}, "c1", created);
  });
});

describe("RunnerJobQueue previous attempts", () => {
  it("returns an equal active job instead of dispatching again", async () => {
    const plan = binding();
    const command = execution();
    const active = job({ plan, execution: command });
    const doubles = setup({ record: recordOf({ jobs: [active] }) });

    await expect(
      doubles.queue.enqueue("u1", "c1", plan, command),
    ).resolves.toEqual(active);
    expect(doubles.dispatch).not.toHaveBeenCalled();
  });

  it("returns the archived attempt of a managed binding", async () => {
    const plan = binding({ managed: true });
    const command = execution();
    const archived = job({ plan, execution: command, status: "completed" });
    const doubles = setup();
    doubles.archivedAttempt.mockResolvedValue(archived);

    await expect(
      doubles.queue.enqueue("u1", "c1", plan, command),
    ).resolves.toEqual(archived);
    expect(doubles.archivedAttempt).toHaveBeenCalledWith(
      "c1",
      plan.runId,
      plan.attemptId,
    );
  });

  it("retries after an archived attempt when a rerun is requested", async () => {
    const plan = binding({ managed: true });
    const command = execution({}, cliProgram());
    const archived = job({ plan, execution: command, status: "completed" });
    const doubles = setup({ record: recordOf({ managedExecutionVersion: 1 }) });
    doubles.archivedAttempt.mockResolvedValue(archived);

    const created = await doubles.queue.enqueueRetry("u1", "c1", plan, command);

    expect(created.jobId).not.toBe(archived.jobId);
    expect(doubles.dispatch).toHaveBeenCalled();
  });

  it("dispatches a managed binding without an archive reader", async () => {
    const doubles = setup({ withArchive: false });

    const created = await doubles.queue.enqueue(
      "u1",
      "c1",
      binding({ managed: true }),
    );

    expect(created.plan?.managed).toBe(true);
  });

  it("dispatches a managed binding without a stored archive entry", async () => {
    const doubles = setup();

    await doubles.queue.enqueue("u1", "c1", binding({ managed: true }));

    expect(doubles.archivedAttempt).toHaveBeenCalled();
    expect(doubles.dispatch).toHaveBeenCalled();
  });
});

describe("RunnerJobQueue dispatch requirements", () => {
  async function rejection(
    state: Record<string, unknown>,
    command: RunnerExecution,
    connectionId = "c1",
  ): Promise<unknown> {
    const doubles = setup({ record: recordOf(state, connectionId) });
    return doubles.queue
      .enqueue("u1", connectionId, undefined, command)
      .catch((error: unknown) => error);
  }

  it("requires managed execution support", async () => {
    const error = await rejection(
      { managedExecutionVersion: 0 },
      execution({ managed: {} }),
    );

    expect(error).toMatchObject({ code: "plan_runner_update_required" });
  });

  it("requires plan control support", async () => {
    const error = await rejection({ planControlVersion: 0 }, execution());

    expect(error).toMatchObject({
      code: "plan_runner_control_update_required",
    });
  });

  it("keeps a full environment local", async () => {
    const command = execution({}, cliProgram({ access: "full_environment" }));

    expect(await rejection({}, command)).toMatchObject({
      code: "plan_full_environment_local_only",
    });
    expect(
      await rejection({}, command, LOCAL_RUNNER_CONNECTION_ID),
    ).not.toBeInstanceOf(Error);
  });

  it("requires the routed account to match the selected account", async () => {
    const mismatch = execution(
      { agentAccount: { version: 1, id: "other" } },
      cliProgram({}, { accountId: "acc" }),
    );
    const missing = execution({}, cliProgram({}, { accountId: "acc" }));
    const state = { agentAccountsVersion: 1 };

    expect(await rejection(state, mismatch)).toMatchObject({
      code: "plan_context_changed",
    });
    expect(await rejection(state, missing)).toMatchObject({
      code: "plan_context_changed",
    });
    expect(
      await rejection(
        state,
        execution(
          { agentAccount: { version: 1, id: "acc" } },
          cliProgram({}, { accountId: "acc" }),
        ),
      ),
    ).not.toBeInstanceOf(Error);
  });

  it("requires announced account, browser and progress support", async () => {
    const account = execution({ agentAccount: { version: 1, id: "a" } });
    const browser = execution({ browser: 1 });
    const progress = execution({ progressVersion: 1 });

    for (const command of [account, browser, progress])
      expect(await rejection({}, command)).toMatchObject({
        code: "plan_runner_update_required",
      });
    expect(
      await rejection(
        { agentAccountsVersion: 1, browserVersion: 1, progressVersion: 1 },
        execution({
          agentAccount: { version: 1, id: "a" },
          browser: 1,
          progressVersion: 1,
        }),
      ),
    ).not.toBeInstanceOf(Error);
  });

  it("ignores non-CLI programs when checking the target", async () => {
    const script = execution(
      {},
      {
        kind: "script",
        interpreter: {
          id: "node",
          name: "Node",
          path: "/bin/node",
          digest: "a".repeat(64),
          version: "1",
        },
        source: "",
      },
    );

    expect(await rejection({}, script)).not.toBeInstanceOf(Error);
  });
});

describe("RunnerJobQueue retention", () => {
  const confirmed = { closeout: "confirmed" };

  function retirable(): RunnerJob {
    return job({
      plan: binding({ managed: true }),
      status: "completed",
      outcome: confirmed,
    });
  }

  it("retires old confirmed managed jobs beyond the retained eight", async () => {
    const oldest = Array.from({ length: 2 }, retirable);
    const kept = [
      ...Array.from({ length: 7 }, retirable),
      job({
        plan: binding({ managed: true }),
        status: "failed",
        cancellation: confirmed,
        historyCursor: 4,
        historyLength: 4,
      }),
    ];
    const blockers = [
      job({ plan: binding(), status: "completed", outcome: confirmed }),
      job({ plan: binding({ managed: true }), status: "running" }),
      job({
        plan: binding({ managed: true }),
        status: "completed",
        outcome: { closeout: "pending" },
      }),
      job({
        plan: binding({ managed: true }),
        status: "completed",
        outcome: confirmed,
        historyCursor: 1,
        historyLength: 2,
      }),
      job({ status: "completed", outcome: confirmed }),
    ];
    const doubles = setup({
      record: recordOf({ jobs: [...oldest, ...kept, ...blockers] }),
    });

    const created = await doubles.queue.enqueue("u1", "c1");

    const [, , state] = doubles.dispatch.mock.calls[0] as unknown as [
      string,
      RunnerJob,
      { jobs: RunnerJob[] },
    ];
    expect(state.jobs).toHaveLength(8 + blockers.length + 1);
    expect(state.jobs).not.toContainEqual(oldest[0]);
    expect(state.jobs.at(-1)).toBe(created);
  });

  it("refuses to grow beyond one thousand retained jobs", async () => {
    const jobs = Array.from({ length: 1000 }, () => job({}));
    const doubles = setup({ record: recordOf({ jobs }) });

    await expect(doubles.queue.enqueue("u1", "c1")).rejects.toThrow(
      "Runner queue unavailable",
    );
  });

  it("starts live history for CLI jobs of a live connection", async () => {
    const doubles = setup({
      record: recordOf({ executionControlVersion: 1, cgroupVersion: 1 }),
    });
    doubles.hasLiveHistory.mockReturnValue(true);

    const created = await doubles.queue.enqueue(
      "u1",
      "c1",
      undefined,
      execution(),
    );

    expect(created).toMatchObject({
      liveHistoryVersion: 1,
      historyCursor: 0,
      canFreezeExecution: true,
    });
  });
});
