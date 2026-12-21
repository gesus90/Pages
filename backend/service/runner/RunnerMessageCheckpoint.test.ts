import { beforeEach, describe, expect, it, vi } from "vitest";

import { checkpointRunnerMessage } from "./RunnerMessageCheckpoint";
import { applyRunnerMessage } from "./RunnerProtocol";

import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RunnerJob, RunnerMessage } from "@/definition/RunnerProtocol";
import type { RunnerPlanEventService } from "./RunnerPlanEventService";

vi.mock("./RunnerProtocol", () => ({ applyRunnerMessage: vi.fn() }));

type Input = Parameters<typeof checkpointRunnerMessage>[0];

const previousState = { sessionId: "s", jobs: [{ jobId: "known" }] };
const record = { state: previousState } as unknown as RunnerRecord;

function asMessage(value: Record<string, unknown>): RunnerMessage {
  return { sessionId: "s", ...value } as unknown as RunnerMessage;
}

function events(
  overrides: Record<string, unknown> = {},
): Record<string, ReturnType<typeof vi.fn>> {
  return {
    replay: vi.fn().mockResolvedValue(undefined),
    retireOrphanedJobs: vi.fn((state: unknown) => state),
    isOrphanedEvent: vi.fn().mockResolvedValue(false),
    fenceStoppedRuns: vi.fn().mockResolvedValue({ fenced: true }),
    prepareHistory: vi.fn().mockResolvedValue(undefined),
    apply: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function build(overrides: Partial<Input> & { message: RunnerMessage }): {
  input: Input;
  checkpoint: ReturnType<typeof vi.fn>;
} {
  const checkpoint = vi.fn(
    async (
      connectionId: string,
      state: unknown,
      callback?: (transaction: unknown) => Promise<void>,
    ) => callback?.("transaction"),
  );
  const input = {
    connectionId: "c",
    repository: { checkpoint },
    record,
    events: undefined,
    ...overrides,
  };
  return { input, checkpoint };
}

function jobWith(fields: Record<string, unknown>): RunnerJob {
  return {
    jobId: "job",
    sessionId: "s",
    status: "failed",
    ...fields,
  } as unknown as RunnerJob;
}

beforeEach(() => {
  vi.mocked(applyRunnerMessage).mockReset();
});

describe("checkpointRunnerMessage", () => {
  it("returns an unchanged state without writing", async () => {
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: previousState,
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const { input, checkpoint } = build({
      message: asMessage({ type: "heartbeat" }),
    });
    await expect(checkpointRunnerMessage(input)).resolves.toEqual({
      state: previousState,
      reply: "reply",
    });
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it("checkpoints a changed state without an event service", async () => {
    const next = { jobs: [] };
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: next,
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const { input, checkpoint } = build({
      message: asMessage({ type: "heartbeat" }),
    });
    await checkpointRunnerMessage(input);
    expect(checkpoint).toHaveBeenCalledWith("c", next, expect.any(Function));
  });

  it("prepares history and applies events in the transaction", async () => {
    const next = { jobs: [] };
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: next,
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const service = events();
    const message = asMessage({ type: "heartbeat" });
    const { input } = build({
      message,
      events: service as unknown as RunnerPlanEventService,
    });
    await checkpointRunnerMessage(input);
    expect(service.prepareHistory).toHaveBeenCalledWith(message);
    expect(service.apply).toHaveBeenCalledWith("transaction", "c", {
      previous: previousState,
      state: next,
      message,
    });
  });

  it("answers a replayed message without applying it", async () => {
    const service = events({ replay: vi.fn().mockResolvedValue("replayed") });
    const { input, checkpoint } = build({
      message: asMessage({ type: "heartbeat" }),
      events: service as unknown as RunnerPlanEventService,
    });
    await expect(checkpointRunnerMessage(input)).resolves.toEqual({
      state: previousState,
      reply: "replayed",
    });
    expect(applyRunnerMessage).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it("fences stopped runs before applying a reconcile", async () => {
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: previousState,
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const service = events();
    const message = asMessage({ type: "reconcile", jobs: [] });
    const { input } = build({
      message,
      events: service as unknown as RunnerPlanEventService,
    });
    await checkpointRunnerMessage(input);
    expect(applyRunnerMessage).toHaveBeenCalledWith({ fenced: true }, message);
  });

  it("applies a reconcile without fencing when no event service exists", async () => {
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: previousState,
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const message = asMessage({ type: "reconcile", jobs: [] });
    const { input } = build({ message });
    await checkpointRunnerMessage(input);
    expect(applyRunnerMessage).toHaveBeenCalledWith(previousState, message);
  });
});

describe("archived jobs in a reconcile", () => {
  const archivedPlan = { planId: "p" };
  const archived = {
    sessionId: "s",
    status: "failed",
    plan: archivedPlan,
  };

  async function reconcile(
    archivedJob: ((connectionId: string, jobId: string) => unknown) | undefined,
    job: RunnerJob,
  ): Promise<unknown> {
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: previousState,
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const message = asMessage({
      type: "reconcile",
      jobs: [jobWith({ jobId: "known" }), job],
    });
    const built = build({ message });
    built.input = {
      ...built.input,
      repository: { checkpoint: built.checkpoint, archivedJob },
    } as unknown as Input;
    await checkpointRunnerMessage(built.input);
    return vi.mocked(applyRunnerMessage).mock.calls[0]?.[1];
  }

  it("drops a job restored from the archive and keeps live jobs", async () => {
    const lookup = vi.fn().mockResolvedValue(archived);
    const applied = await reconcile(lookup, jobWith({ plan: archivedPlan }));
    expect(lookup).toHaveBeenCalledWith("c", "job");
    expect(applied).toMatchObject({ jobs: [{ jobId: "known" }] });
  });

  it.each([
    ["no archive reader", undefined, {}],
    ["missing archive", () => undefined, {}],
    ["another session", () => archived, { sessionId: "other" }],
    ["another status", () => archived, { status: "running" }],
    ["another plan", () => archived, { plan: { planId: "q" } }],
  ])("rejects %s", async (label, lookup, fields) => {
    await expect(
      reconcile(lookup, jobWith({ plan: archivedPlan, ...fields })),
    ).rejects.toThrow("Unknown runner job");
  });
});

describe("managed closeout", () => {
  async function run(
    message: RunnerMessage,
    jobs: readonly unknown[],
    closeManaged?: Input["closeManaged"],
  ): Promise<void> {
    vi.mocked(applyRunnerMessage).mockReturnValue({
      state: { jobs },
      reply: "reply",
    } as unknown as ReturnType<typeof applyRunnerMessage>);
    const { input } = build({ message, closeManaged });
    await checkpointRunnerMessage({
      ...input,
      record: { state: { sessionId: "s", jobs } } as unknown as RunnerRecord,
    });
  }

  const managed = { jobId: "job", plan: { managed: true } };

  it("closes a managed job after a confirmed event result", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    await run(
      asMessage({
        type: "event",
        job: { jobId: "job" },
        result: { closeout: "confirmed" },
      }),
      [managed],
      close,
    );
    expect(close).toHaveBeenCalledWith(managed);
  });

  it("closes a managed job after a confirmed stop result", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    await run(
      asMessage({
        type: "stop-result",
        jobId: "job",
        cancellation: { closeout: "confirmed" },
      }),
      [managed],
      close,
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "an event without a result",
      { type: "event", job: { jobId: "job" } },
      [managed],
    ],
    [
      "an unconfirmed event",
      { type: "event", job: { jobId: "job" }, result: { closeout: "failed" } },
      [managed],
    ],
    [
      "an unconfirmed stop",
      {
        type: "stop-result",
        jobId: "job",
        cancellation: { closeout: "failed" },
      },
      [managed],
    ],
    ["another message type", { type: "heartbeat" }, [managed]],
    [
      "an unmanaged job",
      {
        type: "event",
        job: { jobId: "job" },
        result: { closeout: "confirmed" },
      },
      [{ jobId: "job", plan: { managed: false } }],
    ],
    [
      "an unknown job",
      {
        type: "event",
        job: { jobId: "job" },
        result: { closeout: "confirmed" },
      },
      [],
    ],
  ])("does not close for %s", async (label, message, jobs) => {
    const close = vi.fn().mockResolvedValue(undefined);
    await run(asMessage(message), jobs, close);
    expect(close).not.toHaveBeenCalled();
  });

  it("tolerates a missing closeManaged callback", async () => {
    await expect(
      run(
        asMessage({
          type: "event",
          job: { jobId: "job" },
          result: { closeout: "confirmed" },
        }),
        [managed],
      ),
    ).resolves.toBeUndefined();
  });
});
