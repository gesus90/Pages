import { beforeEach, describe, expect, it, vi } from "vitest";

import { forceOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";
import { endTaggedProcesses } from "@/backend/agents/cli/CliProcessScan";
import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";
import { logCaughtError } from "@/backend/logging/Logger";

import { endInterruptedSession } from "./AgentPlanRecovery";
import { endInterruptedScript } from "./AgentPlanScriptRecovery";
import {
  attemptPlanStartCleanup,
  cleanupPlanStartOwner,
} from "./AgentPlanStartCleanup";
import { hasEndedWithReboot } from "./recovery/AgentPlanBootBoundary";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  forceOwnedNamespace: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  endTaggedProcesses: vi.fn(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));
vi.mock("@/backend/service/runner/RunnerServiceSupport", () => ({
  runnerAttemptKey: (input: { connectionId: string; attemptId: string }) =>
    `${input.connectionId}/${input.attemptId}`,
}));
vi.mock("@/definition/AgentPlanLoopResults", () => ({
  allPlanRunResults: (run: { steps: Iterable<unknown> }) => run.steps,
}));
vi.mock("@/definition/AgentPlanRemoteCloseout", () => ({
  isRemoteCloseoutUnconfirmed: (step: { unconfirmed?: boolean }) =>
    step.unconfirmed === true,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanRecovery", () => ({ endInterruptedSession: vi.fn() }));
vi.mock("./AgentPlanScriptRecovery", () => ({ endInterruptedScript: vi.fn() }));
vi.mock("./recovery/AgentPlanBootBoundary", () => ({
  hasEndedWithReboot: vi.fn(),
}));

type Dictionary = Record<string, unknown>;

function runOf(steps: unknown, overrides: Dictionary = {}): never {
  return cast<never>({ startedAt: "start", steps, ...overrides });
}

function session(overrides: Dictionary = {}): Dictionary {
  return { instanceId: "session-1", processId: 11, ...overrides };
}

function stepOf(overrides: Dictionary = {}): Dictionary {
  return { id: "step", ...overrides };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hasEndedWithReboot).mockResolvedValue(false);
});

describe("attemptPlanStartCleanup", () => {
  it("returns the verdict of the cleanup", async () => {
    await expect(attemptPlanStartCleanup(async () => true)).resolves.toBe(true);
  });

  it("treats a failure as unconfirmed", async () => {
    const failure = new Error("down");
    await expect(
      attemptPlanStartCleanup(() => Promise.reject(failure)),
    ).resolves.toBe(false);
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanStartCleanup",
      failure,
    );
  });

  it("treats a hanging owner as unconfirmed after the deadline", async () => {
    vi.useFakeTimers();
    try {
      const pending = attemptPlanStartCleanup(() => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("local sessions", () => {
  async function clean(
    record: Dictionary,
    run: Dictionary = {},
  ): Promise<unknown> {
    const processes = await cleanupPlanStartOwner(
      runOf([stepOf({ session: record })], run),
      [],
    );
    return processes[0];
  }

  it("treats every process as ended after a reboot", async () => {
    vi.mocked(hasEndedWithReboot).mockResolvedValue(true);
    await expect(clean(session())).resolves.toEqual({
      instanceId: "session-1",
      processId: 11,
      kind: "local_session",
      confirmed: true,
    });
  });

  it("confirms a namespace once it is forced and the session ended", async () => {
    vi.mocked(forceOwnedNamespace).mockResolvedValue(true);
    vi.mocked(endInterruptedSession).mockResolvedValue(
      cast<never>({
        session: { closeout: "confirmed" },
      }),
    );
    await expect(clean(session({ namespace: "ns" }))).resolves.toMatchObject({
      confirmed: true,
    });
    expect(forceOwnedNamespace).toHaveBeenCalledWith("ns", "session-1");
    expect(vi.mocked(endInterruptedSession).mock.calls[0]).toMatchObject([
      { session: { closeout: "pending" } },
      "start",
    ]);
  });

  it("does not confirm an unforced namespace or an unsettled session", async () => {
    vi.mocked(forceOwnedNamespace).mockResolvedValue(false);
    await expect(clean(session({ namespace: "ns" }))).resolves.toMatchObject({
      confirmed: false,
    });
    vi.mocked(forceOwnedNamespace).mockResolvedValue(true);
    vi.mocked(endInterruptedSession).mockResolvedValue(
      cast<never>({
        session: { closeout: "pending" },
      }),
    );
    await expect(clean(session({ namespace: "ns" }))).resolves.toMatchObject({
      confirmed: false,
    });
  });

  it("confirms a managed owner without an open release", async () => {
    vi.mocked(settleManagedLocalOwner).mockResolvedValue(true);
    await expect(clean(session())).resolves.toMatchObject({ confirmed: true });
    const releases = [
      { processes: [{ instanceId: "other", confirmed: false }] },
      { processes: [{ instanceId: "session-1", confirmed: true }] },
    ];
    await expect(
      clean(session(), { resourceReleases: releases }),
    ).resolves.toMatchObject({ confirmed: true });
  });

  it("does not confirm a managed owner with an open release", async () => {
    vi.mocked(settleManagedLocalOwner).mockResolvedValue(true);
    const releases = [
      { processes: [{ instanceId: "session-1", confirmed: false }] },
    ];
    await expect(
      clean(session(), { resourceReleases: releases }),
    ).resolves.toMatchObject({ confirmed: false });
    vi.mocked(settleManagedLocalOwner).mockResolvedValue(false);
    await expect(clean(session())).resolves.toMatchObject({ confirmed: false });
  });

  it("falls back to the closeout and the process scan", async () => {
    vi.mocked(settleManagedLocalOwner).mockResolvedValue(null);
    for (const closeout of ["confirmed", "not_needed"])
      await expect(clean(session({ closeout }))).resolves.toMatchObject({
        confirmed: true,
      });
    vi.mocked(endTaggedProcesses).mockResolvedValue(
      cast<never>({ remaining: 0 }),
    );
    await expect(
      clean(session({ closeout: "pending" })),
    ).resolves.toMatchObject({ confirmed: true });
    vi.mocked(endTaggedProcesses).mockResolvedValue(
      cast<never>({ remaining: 2 }),
    );
    await expect(
      clean(session({ closeout: "pending" })),
    ).resolves.toMatchObject({ confirmed: false });
  });
});

describe("local scripts", () => {
  async function clean(record: Dictionary): Promise<unknown> {
    return (
      await cleanupPlanStartOwner(runOf([stepOf({ script: record })]), [])
    )[0];
  }

  it("confirms a script whose recovery confirmed the closeout", async () => {
    vi.mocked(endInterruptedScript).mockResolvedValue(
      cast<never>({
        script: { closeout: "confirmed" },
      }),
    );
    await expect(clean(session())).resolves.toEqual({
      instanceId: "session-1",
      processId: 11,
      kind: "local_script",
      confirmed: true,
    });
    expect(forceOwnedNamespace).not.toHaveBeenCalled();
  });

  it("does not confirm an unsettled script", async () => {
    vi.mocked(endInterruptedScript).mockResolvedValue(cast<never>({}));
    await expect(clean(session())).resolves.toMatchObject({ confirmed: false });
  });

  it("forces the namespace of a script first", async () => {
    vi.mocked(forceOwnedNamespace).mockResolvedValue(false);
    await expect(clean(session({ namespace: "ns" }))).resolves.toMatchObject({
      confirmed: false,
    });
    expect(endInterruptedScript).not.toHaveBeenCalled();
    vi.mocked(forceOwnedNamespace).mockResolvedValue(true);
    vi.mocked(endInterruptedScript).mockResolvedValue(
      cast<never>({
        script: { closeout: "confirmed" },
      }),
    );
    await expect(clean(session({ namespace: "ns" }))).resolves.toMatchObject({
      confirmed: true,
    });
  });
});

describe("local owners", () => {
  it("settles owners the run no longer records", async () => {
    vi.mocked(settleManagedLocalOwner).mockImplementation(
      async (instanceId: string) => instanceId === "known",
    );
    const processes = await cleanupPlanStartOwner(
      runOf([stepOf({ session: session() }), stepOf({ id: "idle" })]),
      ["session-1", "known", "unknown"],
    );
    expect(processes).toEqual([
      expect.objectContaining({ instanceId: "session-1", confirmed: false }),
      {
        instanceId: "known",
        processId: null,
        kind: "local_session",
        confirmed: true,
      },
      {
        instanceId: "unknown",
        processId: null,
        kind: "local_session",
        confirmed: false,
      },
    ]);
  });
});

/**
 * A step whose records vanish once the step was indexed.
 * @remarks
 * Only a damaged result has an identity but no record to clean up; the
 * iterable hides the records after the identity pass, and `visibleReads`
 * lets the session stay visible for that many reads afterwards.
 */
function vanishingRun(visibleReads: number): never {
  const record = session();
  const state = { hidden: false, reads: 0 };
  const step = {
    id: "step",
    get session(): Dictionary | undefined {
      if (!state.hidden) return record;
      state.reads += 1;
      return state.reads <= visibleReads ? record : undefined;
    },
    script: undefined,
  };
  function* results(): Generator<unknown> {
    yield step;
    state.hidden = true;
  }
  return cast<never>({ startedAt: "start", steps: results() });
}

describe("a step that lost its record", () => {
  it("is not reported", async () => {
    await expect(cleanupPlanStartOwner(vanishingRun(0), [])).resolves.toEqual(
      [],
    );
  });

  it("counts as clean when the session vanished meanwhile", async () => {
    await expect(cleanupPlanStartOwner(vanishingRun(6), [])).resolves.toEqual([
      expect.objectContaining({ kind: "local_session", confirmed: true }),
    ]);
  });
});

const claim = { jobId: "job", connectionId: "connection", attemptId: "a1" };

function remoteRun(steps: Dictionary[], overrides: Dictionary = {}): never {
  return runOf(steps, overrides);
}

function pass(cleanup: Dictionary): {
  readonly cleanupPass: ReturnType<typeof vi.fn>;
} {
  return { cleanupPass: vi.fn().mockResolvedValue(cleanup) };
}

function view(
  overrides: Dictionary = {},
  steps: Dictionary[] = [],
): Dictionary {
  return { run: { steps, runnerJobs: [] }, jobs: new Set(), ...overrides };
}

async function confirmed(
  steps: Dictionary[],
  remote: unknown,
  run: Dictionary = {},
): Promise<unknown[]> {
  const processes = await cleanupPlanStartOwner(
    remoteRun(steps, run),
    [],
    remote as never,
  );
  return processes.map((entry) => entry.confirmed);
}

const runnerStep = (extra: Dictionary = {}): Dictionary =>
  stepOf({
    session: session({ runnerJob: claim }),
    ...extra,
  });

describe("remote attempts", () => {
  it("is unconfirmed without a cleanup pass or after its failure", async () => {
    await expect(confirmed([runnerStep()], undefined)).resolves.toEqual([
      false,
    ]);
    await expect(confirmed([runnerStep()], {})).resolves.toEqual([false]);
    await expect(
      confirmed([runnerStep()], {
        cleanupPass: vi.fn().mockRejectedValue(new Error("down")),
      }),
    ).resolves.toEqual([false]);
  });

  it("confirms a runner job its stored claim confirmed", async () => {
    const stored = { ...claim, closeout: "confirmed" };
    const remote = pass(view({ run: { steps: [], runnerJobs: [stored] } }));
    await expect(confirmed([runnerStep()], remote)).resolves.toEqual([true]);
    for (const change of [
      { closeout: "pending" },
      { connectionId: "other" },
      { attemptId: "other" },
    ]) {
      const mismatched = pass(
        view({ run: { steps: [], runnerJobs: [{ ...stored, ...change }] } }),
      );
      await expect(confirmed([runnerStep()], mismatched)).resolves.toEqual([
        false,
      ]);
    }
  });

  it("confirms a runner job through the record of the same attempt", async () => {
    const updated = stepOf({ session: session({ runnerJob: claim }) });
    const remote = pass(view({}, [updated]));
    await expect(confirmed([runnerStep()], remote)).resolves.toEqual([true]);
    const unconfirmed = pass(view({}, [{ ...updated, unconfirmed: true }]));
    await expect(confirmed([runnerStep()], unconfirmed)).resolves.toEqual([
      false,
    ]);
    const otherJob = pass(
      view({}, [stepOf({ session: session({ runnerJob: { jobId: "x" } }) })]),
    );
    await expect(confirmed([runnerStep()], otherJob)).resolves.toEqual([false]);
    const scriptJob = pass(
      view({}, [stepOf({ script: session({ runnerJob: claim }) })]),
    );
    await expect(confirmed([runnerStep()], scriptJob)).resolves.toEqual([true]);
    await expect(confirmed([runnerStep()], pass(view()))).resolves.toEqual([
      false,
    ]);
  });

  it("proves nothing for a record without attempt identity", async () => {
    const step = stepOf({
      session: { instanceId: "", runnerJob: claim, processId: null },
    });
    await expect(confirmed([step], pass(view()))).resolves.toEqual([]);
  });

  it("settles a job of the run that no step records", async () => {
    const stored = { ...claim, closeout: "confirmed" };
    const remote = pass(view({ run: { steps: [], runnerJobs: [stored] } }));
    const processes = await cleanupPlanStartOwner(
      remoteRun([runnerStep({ id: "other" })], {
        runnerJobs: [claim, { ...claim, jobId: "orphan" }],
      }),
      [],
      remote as never,
    );
    expect(
      processes.map((entry) => [entry.instanceId, entry.confirmed]),
    ).toEqual([
      ["job", true],
      ["orphan", false],
    ]);
    expect(remote.cleanupPass).toHaveBeenCalledOnce();
  });

  it("does not settle jobs that were never recorded without a pass", async () => {
    const processes = await cleanupPlanStartOwner(
      remoteRun([], { runnerJobs: [claim] }),
      [],
    );
    expect(processes).toEqual([
      {
        instanceId: "job",
        processId: null,
        kind: "remote_attempt",
        confirmed: false,
      },
    ]);
  });
});

describe("runner-owned attempts", () => {
  const owned = (extra: Dictionary = {}): Dictionary =>
    stepOf({ session: session({ runnerOwned: true, ...extra }) });

  it("confirms an attempt whose record is settled", async () => {
    const remote = pass(view({}, [owned()]));
    await expect(confirmed([owned()], remote)).resolves.toEqual([true]);
  });

  it("also names a script as the owner", async () => {
    const script = stepOf({ script: session({ runnerOwned: true }) });
    const remote = pass(view({}, [script]));
    await expect(confirmed([script], remote)).resolves.toEqual([true]);
  });

  it("needs the record of the attempt to be settled", async () => {
    await expect(confirmed([owned()], pass(view()))).resolves.toEqual([false]);
    const unsettled = pass(view({}, [{ ...owned(), unconfirmed: true }]));
    await expect(confirmed([owned()], unsettled)).resolves.toEqual([false]);
  });

  it("lets a restored claim decide", async () => {
    const restored = stepOf({
      session: session({ runnerOwned: true, runnerJob: claim }),
    });
    const stored = { ...claim, closeout: "confirmed" };
    const remote = pass(
      view({ run: { steps: [restored], runnerJobs: [stored] } }),
    );
    // The step itself has a runner job, so the claim path decides first.
    await expect(confirmed([restored], remote)).resolves.toEqual([true]);
  });

  it("lets the claim of the updated record decide for an owned attempt", async () => {
    const stored = { ...claim, closeout: "pending" };
    const restored = stepOf({
      session: session({ runnerOwned: true, runnerJob: claim }),
    });
    const remote = pass(
      view({ run: { steps: [], runnerJobs: [stored] } }, [restored]),
    );
    await expect(confirmed([owned()], remote)).resolves.toEqual([false]);
  });

  it("lets the stored claim of the updated record confirm an owned attempt", async () => {
    const stored = { ...claim, closeout: "confirmed" };
    const restored = stepOf({
      session: session({ runnerOwned: true, runnerJob: claim }),
    });
    const remote = pass(
      view({ run: { steps: [restored], runnerJobs: [stored] } }),
    );
    await expect(confirmed([owned()], remote)).resolves.toEqual([true]);
  });
});

const remoteExecution = {
  attemptId: "attempt",
  target: { kind: "remote", connectionId: "connection" },
};
const remoteStep = (extra: Dictionary = {}): Dictionary =>
  stepOf({ execution: remoteExecution, ...extra });

describe("remote execution", () => {
  it("confirms an attempt with a recorded remote closeout", async () => {
    const recorded = remoteStep({ remote: { jobId: "remote-job" } });
    const remote = pass(
      view({ jobs: new Set(["connection/attempt"]) }, [recorded]),
    );
    await expect(confirmed([recorded], remote)).resolves.toEqual([true]);
  });

  it("confirms an attempt that no runner job is left for", async () => {
    const step = remoteStep();
    await expect(confirmed([step], pass(view({}, [step])))).resolves.toEqual([
      true,
    ]);
  });

  it("keeps an attempt with a pending runner job open", async () => {
    const step = remoteStep();
    const remote = pass(
      view({ jobs: new Set(["connection/attempt"]) }, [step]),
    );
    await expect(confirmed([step], remote)).resolves.toEqual([false]);
  });

  it("needs a settled remote record", async () => {
    const step = remoteStep();
    await expect(confirmed([step], pass(view()))).resolves.toEqual([false]);
    const unsettled = pass(view({}, [{ ...step, unconfirmed: true }]));
    await expect(confirmed([step], unsettled)).resolves.toEqual([false]);
    const local = pass(
      view({}, [stepOf({ session: session({ instanceId: "attempt" }) })]),
    );
    await expect(confirmed([step], local)).resolves.toEqual([false]);
  });

  it("identifies the attempt by the id of the node without a job", async () => {
    const legacy = stepOf({
      execution: {
        attemptId: "",
        target: { kind: "remote", connectionId: "connection" },
      },
    });
    await expect(
      cleanupPlanStartOwner(remoteRun([legacy]), []),
    ).resolves.toEqual([]);
  });
});

describe("remote execution without a recorded closeout", () => {
  it("ignores records of the view without an attempt identity", async () => {
    const step = remoteStep();
    const remote = pass(view({}, [stepOf({ id: "idle" }), step]));
    await expect(confirmed([step], remote)).resolves.toEqual([true]);
  });

  it("cannot match a remote attempt that has no attempt id", async () => {
    const withoutAttempt = {
      target: { kind: "remote", connectionId: "connection" },
    };
    const named = stepOf({
      execution: withoutAttempt,
      remote: { jobId: "remote-job" },
    });
    await expect(confirmed([named], pass(view({}, [named])))).resolves.toEqual([
      false,
    ]);
    const owned = stepOf({
      execution: withoutAttempt,
      remote: { jobId: "remote-job" },
      session: { runnerOwned: true },
    });
    const processes = await cleanupPlanStartOwner(
      remoteRun([owned]),
      [],
      pass(view({}, [owned])) as never,
    );
    expect(processes).toEqual([
      {
        instanceId: "step",
        processId: null,
        kind: "remote_attempt",
        confirmed: false,
      },
    ]);
  });

  it("falls back to the node id when the remote record vanished", async () => {
    const state = { hidden: false };
    const step = {
      id: "step",
      execution: {
        target: { kind: "remote", connectionId: "connection" },
      },
      get remote(): Dictionary | undefined {
        return state.hidden ? undefined : { jobId: "remote-job" };
      },
    };
    function* results(): Generator<unknown> {
      yield step;
      state.hidden = true;
    }
    const processes = await cleanupPlanStartOwner(
      cast<never>({ steps: results() }),
      [],
    );
    expect(processes[0]).toMatchObject({ instanceId: "step" });
  });

  it("reports the id of the remote job", async () => {
    const step = remoteStep({ remote: { jobId: "remote-job" } });
    const processes = await cleanupPlanStartOwner(remoteRun([step]), []);
    expect(processes[0]).toMatchObject({ instanceId: "remote-job" });
    const bare = await cleanupPlanStartOwner(remoteRun([remoteStep()]), []);
    expect(bare[0]).toMatchObject({ instanceId: "attempt" });
  });
});
