import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  endTaggedProcesses,
  findTaggedProcesses,
  readScopeSince,
} from "@/backend/agents/cli/CliProcessScan";
import { settleOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";
import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";

import { cleanupScanFailure } from "./AgentPlanCleanupFailure";
import {
  checkSessionProcesses,
  endInterruptedSession,
  hasNoSessionProcesses,
  interruptedAcpOwners,
  needsNoSessionScan,
} from "./AgentPlanRecovery";
import { endInterruptedScript } from "./AgentPlanScriptRecovery";
import { hasEndedWithReboot } from "./recovery/AgentPlanBootBoundary";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  endTaggedProcesses: vi.fn(),
  findTaggedProcesses: vi.fn(),
  readScopeSince: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  settleOwnedNamespace: vi.fn(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));
vi.mock("./AgentPlanScriptRecovery", () => ({ endInterruptedScript: vi.fn() }));
vi.mock("./AgentPlanCleanupFailure", () => ({ cleanupScanFailure: vi.fn() }));
vi.mock("./recovery/AgentPlanBootBoundary", () => ({
  hasEndedWithReboot: vi.fn(),
}));

type Parts = Record<string, unknown>;

function session(parts: Parts = {}): AgentPlanSessionRecord {
  return {
    instanceId: "inst",
    runner: "claude_code",
    mode: "interactive",
    closeout: "pending",
    processId: 1,
    resultCode: null,
    acceptance: null,
    ...parts,
  } as unknown as AgentPlanSessionRecord;
}

function step(parts: Parts = {}): AgentPlanStepResult {
  return {
    id: "s",
    status: "succeeded",
    session: session(),
    ...parts,
  } as unknown as AgentPlanStepResult;
}

function run(steps: AgentPlanStepResult[], parts: Parts = {}): AgentPlanRun {
  return {
    id: "run",
    userId: "u",
    startedAt: "t0",
    steps,
    ...parts,
  } as unknown as AgentPlanRun;
}

const namespace = { id: "ns" };

beforeEach(() => {
  for (const mock of [
    endTaggedProcesses,
    findTaggedProcesses,
    readScopeSince,
    settleOwnedNamespace,
    settleManagedLocalOwner,
    endInterruptedScript,
    cleanupScanFailure,
    hasEndedWithReboot,
  ])
    vi.mocked(mock as (...args: never[]) => unknown).mockReset();
  vi.mocked(settleManagedLocalOwner).mockResolvedValue(null);
  vi.mocked(readScopeSince).mockResolvedValue({
    scope: 1,
  } as unknown as never);
  vi.mocked(endTaggedProcesses).mockResolvedValue({
    found: 2,
    remaining: 0,
  });
  vi.mocked(findTaggedProcesses).mockResolvedValue([]);
  vi.mocked(hasEndedWithReboot).mockResolvedValue(false);
});

describe("endInterruptedSession", () => {
  it("leaves managed and remote steps alone", async () => {
    for (const parts of [
      { session: session({ runnerOwned: true }) },
      { session: session({ runnerJob: "j" }) },
      { session: undefined, script: { runnerOwned: true } },
      { session: undefined, script: { runnerJob: "j" } },
      { execution: { target: { kind: "remote" } } },
    ]) {
      const input = step(parts);
      expect(await endInterruptedSession(input, "t0")).toBe(input);
    }
  });

  it("hands scripts to the script recovery", async () => {
    const ended = step({ id: "ended" });
    vi.mocked(endInterruptedScript).mockReturnValue(ended as never);
    expect(
      await endInterruptedSession(step({ script: { instanceId: "x" } }), "t0"),
    ).toBe(ended);
  });

  it("keeps steps whose session needs no settlement", async () => {
    const none = step({ session: undefined });
    expect(await endInterruptedSession(none, "t0")).toBe(none);
    const confirmed = step({ session: session({ closeout: "confirmed" }) });
    expect(await endInterruptedSession(confirmed, "t0")).toBe(confirmed);
    const failedWithoutNamespace = step({
      session: session({ closeout: "failed" }),
    });
    expect(await endInterruptedSession(failedWithoutNamespace, "t0")).toBe(
      failedWithoutNamespace,
    );
  });

  it("settles a managed local owner", async () => {
    vi.mocked(settleManagedLocalOwner).mockResolvedValueOnce(true);
    const done = await endInterruptedSession(step(), "t0");
    expect(done.session).toMatchObject({
      closeout: "confirmed",
      leftoverProcesses: 0,
      resultCode: 0,
    });
    expect(done.session?.endedAt).toBeTypeOf("string");
    expect(done.session).not.toHaveProperty("containment");
    vi.mocked(settleManagedLocalOwner).mockResolvedValueOnce(false);
    const open = await endInterruptedSession(step(), "t0");
    expect(open.session).toMatchObject({
      closeout: "failed",
      resultCode: -1,
    });
  });
});

describe("endInterruptedSession (namespaces)", () => {
  it("settles an owned namespace and records its containment", async () => {
    vi.mocked(settleOwnedNamespace).mockResolvedValueOnce(true);
    const input = step({
      session: session({
        closeout: "failed",
        namespace,
        endedAt: "kept",
        resultCode: 4,
        acceptance: { verdict: "accepted" },
      }),
    });
    const done = await endInterruptedSession(input, "t0");
    expect(done.session).toMatchObject({
      closeout: "confirmed",
      containment: "pid_namespace",
      endedAt: "kept",
      resultCode: 4,
    });
    vi.mocked(settleOwnedNamespace).mockResolvedValueOnce(false);
    const failed = await endInterruptedSession(
      step({ session: session({ namespace }) }),
      "t0",
    );
    expect(failed.session).toMatchObject({
      closeout: "failed",
      resultCode: -1,
    });
  });

  it("ends tagged processes of a session without namespace", async () => {
    const done = await endInterruptedSession(step(), "t0");
    expect(endTaggedProcesses).toHaveBeenCalledWith("inst", { scope: 1 });
    expect(done.session).toMatchObject({ leftoverProcesses: 2 });
    const unaccepted = await endInterruptedSession(
      step({ session: session({ acceptance: { verdict: "rejected" } }) }),
      "t0",
    );
    expect(unaccepted.session?.resultCode).toBe(-1);
    const apiSession = await endInterruptedSession(
      step({ session: session({ runner: "api", namespace }) }),
      "t0",
    );
    expect(apiSession.session?.closeout).toBe("confirmed");
    const failedRun = await endInterruptedSession(
      step({ status: "failed" }),
      "t0",
    );
    expect(failedRun.session?.resultCode).toBe(-1);
  });

  it("scans unbounded when the run start cannot be read", async () => {
    vi.mocked(readScopeSince).mockRejectedValue(new Error("scope"));
    await endInterruptedSession(step(), "t0");
    expect(endTaggedProcesses).toHaveBeenCalledWith("inst", null);
  });

  it("keeps the session unconfirmed when settling fails", async () => {
    vi.mocked(settleManagedLocalOwner).mockRejectedValue(new Error("x"));
    const done = await endInterruptedSession(step(), "t0");
    expect(done.session).toMatchObject({
      closeout: "failed",
      leftoverProcesses: 0,
    });
  });
});

describe("needsNoSessionScan", () => {
  it("recognizes contained and process-free sessions", () => {
    expect(
      needsNoSessionScan(
        session({ closeout: "confirmed", containment: "pid_namespace" }),
      ),
    ).toBe(true);
    expect(
      needsNoSessionScan(
        session({
          runner: "api",
          mode: "request",
          processId: null,
          closeout: "not_needed",
        }),
      ),
    ).toBe(true);
    expect(
      needsNoSessionScan(session({ processId: null, closeout: "not_needed" })),
    ).toBe(true);
    expect(
      needsNoSessionScan(
        session({
          runner: "api",
          closeout: "confirmed",
          containment: "pid_namespace",
        }),
      ),
    ).toBe(false);
    expect(needsNoSessionScan(session({ runner: "api", mode: "chat" }))).toBe(
      false,
    );
    expect(
      needsNoSessionScan(session({ processId: 3, closeout: "not_needed" })),
    ).toBe(false);
  });
});

describe("checkSessionProcesses", () => {
  it("refuses unconfirmed runner jobs", async () => {
    const result = await checkSessionProcesses(
      run([], { runnerJobs: [{ closeout: "pending" }] }),
    );
    expect(result).toEqual({ confirmed: false, failure: null });
    expect(
      (
        await checkSessionProcesses(
          run([], { runnerJobs: [{ closeout: "confirmed" }] }),
        )
      ).confirmed,
    ).toBe(true);
  });

  it("trusts a reboot", async () => {
    vi.mocked(hasEndedWithReboot).mockResolvedValue(true);
    expect(await hasNoSessionProcesses(run([step()]))).toBe(true);
  });
});

describe("checkSessionProcesses (closeouts)", () => {
  it("refuses unconfirmed loops, sessions, scripts and remote closeouts", async () => {
    const unconfirmed = [
      run([], {
        loops: [{ id: "l", cleanup: "pending", sessions: [], iterations: [] }],
      }),
      run([step({ session: session({ closeout: "failed" }) })]),
      run([step({ session: null, script: { closeout: "failed" } })]),
      run([step({ session: undefined, remote: { closeout: "pending" } })]),
    ];
    for (const input of unconfirmed)
      expect((await checkSessionProcesses(input)).confirmed).toBe(false);
  });

  it("accepts sessions that are confirmed or need none and have no instance to scan", async () => {
    const inputs = [
      run([
        step({
          session: session({ closeout: "not_needed", processId: null }),
        }),
      ]),
      run([
        step({
          session: session({
            closeout: "confirmed",
            containment: "pid_namespace",
          }),
          script: { closeout: "confirmed", instanceId: "sc", namespace },
        }),
      ]),
      run([
        step({ session: session({ closeout: "confirmed", instanceId: "" }) }),
      ]),
      run([
        step({
          session: undefined,
          script: {
            closeout: "confirmed",
            instanceId: "sc",
            processId: null,
            endedAt: "e",
          },
          cancellation: "not_started",
        }),
      ]),
      run([
        step({
          session: undefined,
          status: "paused",
          script: {
            closeout: "confirmed",
            instanceId: "sc",
            processId: null,
            endedAt: "e",
            failure: null,
          },
        }),
      ]),
      run([
        step({
          session: undefined,
          script: { closeout: "confirmed", instanceId: "" },
        }),
      ]),
    ];
    for (const input of inputs)
      expect(await checkSessionProcesses(input)).toEqual({
        confirmed: true,
        failure: null,
      });
    expect(findTaggedProcesses).not.toHaveBeenCalled();
  });
});

describe("checkSessionProcesses (scans)", () => {
  it("scans sessions, scripts and loop sessions that were not proven ended", async () => {
    vi.mocked(findTaggedProcesses).mockImplementation(async (id) => {
      if (id === "left") return [{}] as never;
      if (id === "legacy") return null;
      return [];
    });
    const input = run(
      [
        step({
          id: "a",
          session: session({ closeout: "confirmed", instanceId: "ok" }),
        }),
        step({
          id: "b",
          session: undefined,
          script: {
            closeout: "confirmed",
            instanceId: "sc",
            processId: 1,
            endedAt: null,
          },
        }),
        step({
          id: "c",
          session: session({
            closeout: "confirmed",
            instanceId: "gone",
            runnerOwned: true,
          }),
        }),
      ],
      {
        loops: [
          {
            id: "l",
            sessions: [
              { instanceId: "left" },
              { instanceId: "legacy" },
              { instanceId: "gone" },
              {},
            ],
            cleanup: "confirmed",
            iterations: [],
          },
        ],
      },
    );
    const result = await checkSessionProcesses(input);
    expect(result.confirmed).toBe(false);
    expect(findTaggedProcesses).toHaveBeenCalledWith("ok", { scope: 1 });
    expect(findTaggedProcesses).toHaveBeenCalledWith("sc", { scope: 1 });
    expect(findTaggedProcesses).not.toHaveBeenCalledWith(
      "gone",
      expect.anything(),
    );
    expect(["processes_remaining", "scan_unavailable"]).toContain(
      result.failure?.reason,
    );
  });

  it("names the reasons of a refused scan and reports scan faults", async () => {
    vi.mocked(findTaggedProcesses).mockResolvedValue([{}] as never);
    const remaining = await checkSessionProcesses(
      run([step({ session: session({ closeout: "confirmed" }) })]),
    );
    expect(remaining.failure).toEqual({
      stepId: "s",
      kind: "local_session",
      reason: "processes_remaining",
    });
    vi.mocked(findTaggedProcesses).mockResolvedValue(null);
    expect(
      (
        await checkSessionProcesses(
          run([step({ session: session({ closeout: "confirmed" }) })]),
        )
      ).failure?.reason,
    ).toBe("scan_unavailable");
    vi.mocked(findTaggedProcesses).mockRejectedValue(new Error("scan"));
    vi.mocked(cleanupScanFailure).mockReturnValue({
      reason: "scan_failed",
    } as unknown as never);
    expect(
      (
        await checkSessionProcesses(
          run([step({ session: session({ closeout: "confirmed" }) })]),
        )
      ).failure,
    ).toEqual({ reason: "scan_failed" });
  });

  it("scans with an unbounded scope when the start is unreadable", async () => {
    vi.mocked(readScopeSince).mockRejectedValue(new Error("scope"));
    await checkSessionProcesses(
      run([step({ session: session({ closeout: "confirmed" }) })]),
    );
    expect(findTaggedProcesses).toHaveBeenCalledWith("inst", null);
  });
});

describe("interruptedAcpOwners", () => {
  const acp = (parts: Parts): AgentPlanStepResult =>
    step({
      session: session({
        runner: "claude_code",
        mode: "interactive",
        ...parts,
      }),
    });

  it("adopts pending, failed and preserved interactive sessions", () => {
    const owners = interruptedAcpOwners(
      [
        run([
          acp({ closeout: "pending", instanceId: "a" }),
          acp({ closeout: "failed", instanceId: "b" }),
          acp({ closeout: "confirmed", instanceId: "c" }),
          acp({ closeout: "confirmed", instanceId: "d" }),
          acp({ closeout: "pending", mode: "request" }),
          acp({ closeout: "pending", runner: "api" }),
          acp({ closeout: "pending", runner: "codex_cli", instanceId: "e" }),
          step({ session: undefined }),
        ]),
      ],
      new Set(["d"]),
    );
    expect(owners.map((owner) => owner.instanceId)).toEqual([
      "a",
      "b",
      "d",
      "e",
    ]);
    expect(owners[0]).toEqual({
      instanceId: "a",
      userId: "u",
      provider: "claude_code",
      runId: "run",
      stepId: "s",
    });
  });

  it("works without preserved sessions", () => {
    expect(
      interruptedAcpOwners([run([acp({ closeout: "confirmed" })])]),
    ).toEqual([]);
  });
});
