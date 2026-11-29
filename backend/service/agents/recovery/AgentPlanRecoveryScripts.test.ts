import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { endInterruptedSession } from "../AgentPlanRecovery";
import { endInterruptedScriptWithFailure } from "../AgentPlanScriptRecovery";

import { hasEndedWithReboot } from "./AgentPlanBootBoundary";
import {
  closeRecoverySessions,
  closeRecoveryScripts,
} from "./AgentPlanRecoveryScripts";
import {
  scenarioExecution,
  scenarioIteration,
  scenarioLoop,
  scenarioLoopSession,
  scenarioRun,
  scenarioScript,
  scenarioSession,
  scenarioStep,
} from "./RecoveryCleanupScenarioFixture";

import type { AgentPlanCleanupFailure } from "@/definition/AgentPlanCleanupResource";
import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type {
  AgentPlanLoopRun,
  AgentPlanLoopSession,
} from "@/definition/AgentPlanLoopRun";

vi.mock("../AgentPlanScriptRecovery", () => ({
  endInterruptedScriptWithFailure: vi.fn(),
}));
vi.mock("../AgentPlanRecovery", () => ({
  endInterruptedSession: vi.fn(),
}));
vi.mock("./AgentPlanBootBoundary", () => ({
  hasEndedWithReboot: vi.fn(),
}));

const FAILURE: AgentPlanCleanupFailure = {
  stepId: "bad",
  kind: "local_script",
  reason: "processes_remaining",
};
const NAMESPACE = { pid: 10, uid: 1000, start: 5, boot: "boot" };

beforeEach(() => {
  vi.mocked(hasEndedWithReboot).mockReset().mockResolvedValue(false);
  vi.mocked(endInterruptedScriptWithFailure)
    .mockReset()
    .mockImplementation(async (step) => step);
  vi.mocked(endInterruptedSession)
    .mockReset()
    .mockImplementation(async (step) => step);
});

describe("closeRecoveryScripts", () => {
  it("returns the run unchanged after a reboot", async () => {
    vi.mocked(hasEndedWithReboot).mockResolvedValue(true);
    const run = scenarioRun({
      steps: [scenarioStep("a", { script: scenarioScript("s") })],
    });
    expect(await closeRecoveryScripts(run)).toBe(run);
    expect(endInterruptedScriptWithFailure).not.toHaveBeenCalled();
  });

  it("rechecks only unconfirmed local scripts", async () => {
    const closed = scenarioStep("local", {
      script: scenarioScript("s1", { closeout: "confirmed" }),
    });
    const remote = scenarioStep("remote", {
      script: scenarioScript("s2"),
      execution: scenarioExecution({
        kind: "remote",
        connectionId: "c",
        connectionRevision: 1,
        connectionName: "c",
        workspaceId: "w",
        workspaceRevision: 1,
        workspaceName: "w",
        path: "/w",
      }),
    });
    const open = scenarioStep("open", { script: scenarioScript("s3") });
    const replaced = scenarioStep("open", { status: "cancelled" });
    vi.mocked(endInterruptedScriptWithFailure).mockResolvedValue(replaced);
    const run = scenarioRun({
      steps: [closed, remote, open, scenarioStep("plain")],
    });
    const result = await closeRecoveryScripts(run);
    expect(result.steps[0]).toBe(closed);
    expect(result.steps[1]).toBe(remote);
    expect(result.steps[2]).toBe(replaced);
    expect(result).not.toHaveProperty("loops");
    expect(endInterruptedScriptWithFailure).toHaveBeenCalledTimes(1);
  });

  it("checks the scripts of loop members and fails on the first failure", async () => {
    const member = scenarioStep("member", { script: scenarioScript("s4") });
    const run = scenarioRun({
      loops: [scenarioLoop("loop", [scenarioIteration(1, "failed", [member])])],
    });
    const result = await closeRecoveryScripts(run);
    expect(result.loops?.[0]?.iterations[0]?.nodes[0]).toBe(member);
    expect(endInterruptedScriptWithFailure).toHaveBeenCalledOnce();

    vi.mocked(endInterruptedScriptWithFailure).mockImplementation(
      async (step: AgentPlanStepResult, onFailure) => {
        onFailure(FAILURE);
        return step;
      },
    );
    const error: unknown = await closeRecoveryScripts(run).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AgentPlanRecoveryError);
    expect(error).toMatchObject({
      code: "cleanup_unconfirmed",
      cleanupFailure: FAILURE,
    });
    await expect(
      closeRecoveryScripts(
        scenarioRun({
          steps: [scenarioStep("a", { script: scenarioScript("s5") })],
        }),
      ),
    ).rejects.toBeInstanceOf(AgentPlanRecoveryError);
  });
});

describe("closeRecoverySessions", () => {
  it("returns the run unchanged after a reboot", async () => {
    vi.mocked(hasEndedWithReboot).mockResolvedValue(true);
    const run = scenarioRun();
    expect(await closeRecoverySessions(run)).toBe(run);
  });

  it("rechecks only native sessions with a namespace", async () => {
    const owned = scenarioStep("owned", {
      session: scenarioSession("a", { namespace: NAMESPACE }),
    });
    const replaced = scenarioStep("owned", { status: "cancelled" });
    vi.mocked(endInterruptedSession).mockResolvedValue(replaced);
    const plain = scenarioStep("plain", { session: scenarioSession("b") });
    const api = scenarioStep("api", {
      session: scenarioSession("c", { runner: "api", namespace: NAMESPACE }),
    });
    const none = scenarioStep("none");
    const result = await closeRecoverySessions(
      scenarioRun({ steps: [owned, plain, api, none] }),
    );
    expect(result.steps).toEqual([replaced, plain, api, none]);
    expect(result).not.toHaveProperty("loops");
    expect(endInterruptedSession).toHaveBeenCalledWith(
      owned,
      "2026-01-01T00:00:00.000Z",
    );
  });

  it("derives the cleanup of each loop from its sessions and members", async () => {
    const contained = scenarioStep("m", {
      session: scenarioSession("i1", {
        closeout: "confirmed",
        containment: "pid_namespace",
        namespace: NAMESPACE,
      }),
    });
    const apiNode = scenarioStep("api", {
      session: scenarioSession("i2", { runner: "api", closeout: "not_needed" }),
    });
    const pending = scenarioStep("p", { session: scenarioSession("i3") });
    const plain = scenarioStep("plain");
    const loopOf = (
      id: string,
      nodes: AgentPlanStepResult[],
      sessions: AgentPlanLoopSession[],
    ): AgentPlanLoopRun =>
      scenarioLoop(id, [scenarioIteration(1, "failed", nodes)], { sessions });
    const closedSession = (instanceId: string): AgentPlanLoopSession =>
      scenarioLoopSession(instanceId, {
        state: "closed",
        closeout: "not_needed",
      });
    const run = scenarioRun({
      loops: [
        loopOf("contained", [contained], [scenarioLoopSession("i1")]),
        loopOf("nosessions", [plain], []),
        loopOf("unknown", [plain], [scenarioLoopSession(null)]),
        loopOf(
          "failed",
          [plain],
          [scenarioLoopSession("x", { state: "closed", closeout: "failed" })],
        ),
        loopOf(
          "open",
          [plain],
          [scenarioLoopSession("y", { state: "open", closeout: "confirmed" })],
        ),
        loopOf("pendingNode", [pending], [closedSession("z")]),
        loopOf("done", [apiNode, plain], [closedSession("w")]),
      ],
    });
    const result = await closeRecoverySessions(run);
    const loops = Object.fromEntries(
      (result.loops ?? []).map((loop) => [loop.id, loop]),
    );
    expect(loops["contained"]?.sessions[0]).toMatchObject({
      state: "closed",
      closeout: "confirmed",
    });
    expect(
      Object.fromEntries(
        Object.entries(loops).map(([id, loop]) => [id, loop.cleanup]),
      ),
    ).toEqual({
      contained: "confirmed",
      nosessions: "pending",
      unknown: "pending",
      failed: "pending",
      open: "pending",
      pendingNode: "pending",
      done: "confirmed",
    });
  });
});
