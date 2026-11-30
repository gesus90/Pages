import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { registerShutdownTask } from "@/backend/runtime/ProcessLifecycle";

import { checkSessionProcesses } from "./AgentPlanRecovery";
import { AgentWorkspaceCleanupService } from "./AgentWorkspaceCleanupService";
import {
  closeRecoveryScripts,
  closeRecoverySessions,
} from "./recovery/AgentPlanRecoveryScripts";

import type { Mock } from "vitest";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentWorkspaceCleanup } from "@/definition/AgentWorkspaceCleanup";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/runtime/ProcessLifecycle", () => ({
  registerShutdownTask: vi.fn(),
}));
vi.mock("./AgentPlanRecovery", () => ({ checkSessionProcesses: vi.fn() }));
vi.mock("./recovery/AgentPlanRecoveryScripts", () => ({
  closeRecoveryScripts: vi.fn(),
  closeRecoverySessions: vi.fn(),
}));

const entry = {
  runId: "run-1",
  ownerId: "user-1",
} as unknown as AgentWorkspaceCleanup;

interface RunOptions {
  readonly status?: string;
  readonly stopRequested?: boolean;
  readonly userId?: string;
  readonly remote?: unknown;
  readonly loops?: boolean;
}

function runOf(options: RunOptions = {}): AgentPlanRun {
  const step = options.remote === undefined ? {} : { remote: options.remote };
  return {
    id: "run-1",
    userId: options.userId ?? "user-1",
    status: options.status ?? "completed",
    stopRequested: options.stopRequested ?? true,
    steps: options.loops ? [] : [step],
    loops: options.loops ? [{ iterations: [{ nodes: [step] }] }] : undefined,
  } as unknown as AgentPlanRun;
}

interface Fixture {
  readonly service: AgentWorkspaceCleanupService;
  readonly obligations: Record<string, Mock>;
  readonly runs: Record<string, Mock>;
  readonly workspaceLocks: Record<string, Mock>;
  readonly engine: Record<string, Mock>;
  readonly remote: Record<string, Mock>;
}

function fixture(
  run: AgentPlanRun | null,
  options: { claim?: boolean } = {},
): Fixture {
  const obligations = {
    resetAtStartup: vi.fn(async () => {}),
    pending: vi.fn(async () => [entry]),
    failedAttempt: vi.fn(async () => {}),
    claimStop: vi.fn(async () => options.claim ?? true),
  };
  const runs = { find: vi.fn(async () => run) };
  const workspaceLocks = { release: vi.fn(async () => {}) };
  const engine = {
    stop: vi.fn(async () => {}),
    isActive: vi.fn(async () => false),
  };
  const remote = {
    stop: vi.fn(async () => {}),
    withProgress: vi.fn(async (value: AgentPlanRun) => value),
  };
  const dependencies: unknown = {
    obligations,
    runs,
    workspaceLocks,
    engine,
    remote,
  };
  const service = new AgentWorkspaceCleanupService(dependencies as never);
  return { service, obligations, runs, workspaceLocks, engine, remote };
}

function confirmProcesses(value: {
  confirmed: boolean;
  failure?: unknown;
}): void {
  vi.mocked(closeRecoveryScripts).mockImplementation(async (run) => run);
  vi.mocked(closeRecoverySessions).mockImplementation(async (run) => run);
  vi.mocked(checkSessionProcesses).mockResolvedValue(value as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentWorkspaceCleanupService.reconcile", () => {
  it("releases the locks once the processes ended", async () => {
    const { service, workspaceLocks, engine } = fixture(runOf());
    confirmProcesses({ confirmed: true });
    await service.reconcile();
    expect(workspaceLocks.release).toHaveBeenCalledWith(
      expect.anything(),
      "workspace_cleanup_confirmed",
    );
    expect(engine.stop).not.toHaveBeenCalled();
  });

  it("records a missing run and one of another owner", async () => {
    const missing = fixture(null);
    await missing.service.reconcile();
    expect(missing.obligations.failedAttempt).toHaveBeenCalledWith(
      entry,
      "owner_evidence_unavailable",
    );
    const foreign = fixture(runOf({ userId: "other" }));
    await foreign.service.reconcile();
    expect(foreign.obligations.failedAttempt).toHaveBeenCalledWith(
      entry,
      "owner_evidence_unavailable",
    );
  });

  it("stops an active run and keeps the obligation", async () => {
    const { service, engine, obligations } = fixture(
      runOf({ status: "running", stopRequested: false }),
    );
    await service.reconcile();
    expect(engine.stop).toHaveBeenCalledWith("run-1");
    expect(obligations.failedAttempt).toHaveBeenCalledWith(
      entry,
      "process_end_unconfirmed",
    );
  });

  it("stops a finished run whose stop was never requested", async () => {
    const { service, engine } = fixture(runOf({ stopRequested: false }));
    confirmProcesses({ confirmed: true });
    await service.reconcile();
    expect(engine.stop).toHaveBeenCalledWith("run-1");
  });

  it("does not stop again when the claim is lost", async () => {
    const { service, engine } = fixture(
      runOf({ status: "running", stopRequested: false }),
      { claim: false },
    );
    await service.reconcile();
    expect(engine.stop).not.toHaveBeenCalled();
  });

  it("keeps the obligation while the engine still reports the run", async () => {
    const { service, engine, obligations } = fixture(runOf());
    engine.isActive.mockResolvedValue(true);
    await service.reconcile();
    expect(obligations.failedAttempt).toHaveBeenCalledWith(
      entry,
      "process_end_unconfirmed",
    );
  });
});

describe("AgentWorkspaceCleanupService.reconcile blockers", () => {
  it("stops the remote work and reads its progress", async () => {
    const { service, remote, workspaceLocks } = fixture(
      runOf({ remote: {}, loops: true }),
    );
    confirmProcesses({ confirmed: true });
    await service.reconcile();
    expect(remote.stop).toHaveBeenCalled();
    expect(remote.withProgress).toHaveBeenCalled();
    expect(workspaceLocks.release).toHaveBeenCalled();
  });

  it.each([
    {
      name: "the reported cancellation failure",
      remoteState: { cancellation: { failure: "cancel_failed" } },
      scanFailed: false,
      blocker: "cancel_failed",
    },
    {
      name: "a failed scan",
      remoteState: {},
      scanFailed: true,
      blocker: "process_scan_unavailable",
    },
    {
      name: "a lost runner",
      remoteState: { contact: { state: "lost" } },
      scanFailed: false,
      blocker: "runner_offline",
    },
    {
      name: "nothing else",
      remoteState: { contact: { state: "ok" } },
      scanFailed: false,
      blocker: "process_end_unconfirmed",
    },
  ])("blames $name", async ({ remoteState, scanFailed, blocker }) => {
    const { service, obligations } = fixture(runOf({ remote: remoteState }));
    confirmProcesses({
      confirmed: false,
      failure: scanFailed ? new Error("scan") : undefined,
    });
    await service.reconcile();
    expect(obligations.failedAttempt).toHaveBeenCalledWith(entry, blocker);
  });

  it("records a check that throws and reuses a loaded run", async () => {
    const { service, obligations, runs } = fixture(runOf());
    obligations.pending.mockResolvedValue([entry, entry]);
    vi.mocked(closeRecoveryScripts).mockRejectedValue(new Error("boom"));
    await service.reconcile();
    expect(runs.find).toHaveBeenCalledTimes(1);
    expect(obligations.failedAttempt).toHaveBeenCalledWith(
      entry,
      "cleanup_check_failed",
    );
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("logs a failing listing", async () => {
    const { service, obligations } = fixture(runOf());
    obligations.pending.mockRejectedValue(new Error("db"));
    await service.reconcile();
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("skips a pass while another one runs", async () => {
    const { service, obligations } = fixture(runOf());
    let release: () => void = () => {};
    obligations.pending.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve([]);
      }),
    );
    const first = service.reconcile();
    await service.reconcile();
    expect(obligations.pending).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});

describe("AgentWorkspaceCleanupService.start", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resets, reconciles on a timer and cleans up at shutdown", async () => {
    const { service, obligations } = fixture(runOf());
    confirmProcesses({ confirmed: true });
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(obligations.resetAtStartup).toHaveBeenCalled();
    expect(obligations.pending).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(obligations.pending).toHaveBeenCalledTimes(2);
    const [task, options] = vi.mocked(registerShutdownTask).mock.calls[0];
    expect(options).toEqual({ step: "workspace_cleanup" });
    await task();
    await vi.advanceTimersByTimeAsync(4000);
    expect(obligations.pending).toHaveBeenCalledTimes(2);
  });

  it("logs a failing startup reset", async () => {
    const { service, obligations } = fixture(runOf());
    obligations.resetAtStartup.mockRejectedValue(new Error("db"));
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(logCaughtError).toHaveBeenCalled();
  });
});
