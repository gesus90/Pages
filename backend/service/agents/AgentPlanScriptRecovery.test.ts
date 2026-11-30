import { beforeEach, describe, expect, it, vi } from "vitest";

import { hasEndedOwnedNamespace } from "@/backend/agents/cli/CliOwnedNamespace";
import {
  endTaggedProcesses,
  readScopeSince,
} from "@/backend/agents/cli/CliProcessScan";
import { logCaughtError } from "@/backend/logging/Logger";

import { cleanupScanFailure } from "./AgentPlanCleanupFailure";
import { settleUnstartedScript } from "./AgentPlanScriptOwner";
import {
  endInterruptedScript,
  endInterruptedScriptWithFailure,
} from "./AgentPlanScriptRecovery";
import { removeScriptResources } from "./AgentPlanScriptResources";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  endTaggedProcesses: vi.fn(async () => ({ remaining: 0 })),
  readScopeSince: vi.fn(async () => "scope"),
}));
vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  hasEndedOwnedNamespace: vi.fn(async () => true),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanScriptResources", () => ({
  removeScriptResources: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanScriptOwner", () => ({
  settleUnstartedScript: vi.fn(),
}));
vi.mock("./AgentPlanCleanupFailure", () => ({
  cleanupScanFailure: vi.fn(() => ({ reason: "scan" })),
}));

function stepOf(script: object | undefined): AgentPlanStepResult {
  return { id: "step", script } as unknown as AgentPlanStepResult;
}

const started = {
  closeout: "pending",
  processId: 7,
  instanceId: "instance",
  temporaryScope: "tmp",
  startedAt: "t0",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(true);
  vi.mocked(endTaggedProcesses).mockResolvedValue(double({ remaining: 0 }));
  vi.mocked(removeScriptResources).mockResolvedValue(undefined);
});

describe("endInterruptedScript without a started process", () => {
  it("returns steps that need no recovery", async () => {
    const steps = [
      stepOf(undefined),
      stepOf({ ...started, runnerOwned: true }),
      stepOf({ ...started, runnerJob: "job" }),
      stepOf({ ...started, closeout: "confirmed" }),
    ];

    for (const step of steps)
      expect(await endInterruptedScript(step)).toBe(step);
  });

  it("settles an attempt that never got a process", async () => {
    const onFailure = vi.fn();
    vi.mocked(settleUnstartedScript).mockResolvedValue(
      double({
        closeout: "confirmed",
      }),
    );

    const result = await endInterruptedScriptWithFailure(
      stepOf({ closeout: "pending", processId: null, instanceId: "i" }),
      onFailure,
    );

    expect(result.script).toEqual({ closeout: "confirmed" });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("settles without a failure callback", async () => {
    vi.mocked(settleUnstartedScript).mockResolvedValue(
      double({
        closeout: "failed",
      }),
    );

    const result = await endInterruptedScript(
      stepOf({ closeout: "pending", processId: null, instanceId: "i" }),
    );

    expect(result.script).toEqual({ closeout: "failed" });
  });

  it("reports a failed settlement", async () => {
    const onFailure = vi.fn();
    vi.mocked(settleUnstartedScript).mockResolvedValue(
      double({
        closeout: "failed",
      }),
    );

    await endInterruptedScriptWithFailure(
      stepOf({ closeout: "pending", processId: null, instanceId: "i" }),
      onFailure,
    );

    expect(onFailure).toHaveBeenCalledWith({
      stepId: "step",
      kind: "local_script",
      reason: "resource_cleanup_failed",
    });
  });

  it("falls back to the scan when the settlement stays pending or throws", async () => {
    vi.mocked(settleUnstartedScript).mockResolvedValueOnce(
      double({
        closeout: "pending",
      }),
    );
    const pending = await endInterruptedScript(
      stepOf({ ...started, processId: null }),
    );
    const error = new Error("settle");
    vi.mocked(settleUnstartedScript).mockRejectedValueOnce(error);
    const thrown = await endInterruptedScript(
      stepOf({ ...started, processId: null }),
    );

    expect(pending.script?.closeout).toBe("confirmed");
    expect(thrown.script?.closeout).toBe("confirmed");
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanScriptRecovery",
      error,
    );
  });

  it("scans a pending script with a namespace", async () => {
    const result = await endInterruptedScript(
      stepOf({ ...started, processId: null, namespace: { pid: 1 } }),
    );

    expect(settleUnstartedScript).not.toHaveBeenCalled();
    expect(hasEndedOwnedNamespace).toHaveBeenCalledWith({ pid: 1 });
    expect(result.script?.closeout).toBe("confirmed");
  });

  it("scans a failed closeout in full", async () => {
    await endInterruptedScript(stepOf({ ...started, closeout: "failed" }));

    expect(settleUnstartedScript).not.toHaveBeenCalled();
  });
});

describe("endInterruptedScript with a started process", () => {
  it("confirms an ended namespace and removes the resources", async () => {
    const result = await endInterruptedScript(
      stepOf({ ...started, namespace: { pid: 1 } }),
    );

    expect(removeScriptResources).toHaveBeenCalledWith("instance", "tmp");
    expect(result.script).toMatchObject({
      closeout: "confirmed",
      failure: "interrupted",
    });
  });

  it("keeps an earlier failure and handles a missing temporary scope", async () => {
    const result = await endInterruptedScript(
      stepOf({ ...started, temporaryScope: null, failure: "timeout" }),
    );

    expect(removeScriptResources).toHaveBeenCalledWith("instance", undefined);
    expect(endTaggedProcesses).toHaveBeenCalledWith("instance", "scope");
    expect(readScopeSince).toHaveBeenCalledWith("t0");
    expect(result.script?.failure).toBe("timeout");
  });

  it("reports remaining processes", async () => {
    const onFailure = vi.fn();
    vi.mocked(endTaggedProcesses).mockResolvedValue(double({ remaining: 2 }));

    const result = await endInterruptedScriptWithFailure(
      stepOf(started),
      onFailure,
    );

    expect(onFailure).toHaveBeenCalledWith({
      stepId: "step",
      kind: "local_script",
      reason: "processes_remaining",
    });
    expect(removeScriptResources).not.toHaveBeenCalled();
    expect(result.script).toMatchObject({
      closeout: "failed",
      failure: "cleanup",
    });
  });

  it("stays unconfirmed without a failure callback", async () => {
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(false);

    const result = await endInterruptedScript(
      stepOf({ ...started, namespace: { pid: 1 } }),
    );

    expect(result.script?.closeout).toBe("failed");
  });

  it("reports a failing scan", async () => {
    const onFailure = vi.fn();
    vi.mocked(endTaggedProcesses).mockRejectedValue(new Error("scan"));

    await endInterruptedScriptWithFailure(stepOf(started), onFailure);
    await endInterruptedScript(stepOf(started));

    expect(cleanupScanFailure).toHaveBeenCalledWith(
      "step",
      "local_script",
      expect.any(Error),
    );
    expect(onFailure).toHaveBeenCalledWith({ reason: "scan" });
  });

  it("reports failing resource removal", async () => {
    const onFailure = vi.fn();
    vi.mocked(removeScriptResources).mockRejectedValue(new Error("rm"));

    const result = await endInterruptedScriptWithFailure(
      stepOf(started),
      onFailure,
    );
    const quiet = await endInterruptedScript(stepOf(started));

    expect(onFailure).toHaveBeenCalledWith({
      stepId: "step",
      kind: "local_script",
      reason: "resource_cleanup_failed",
    });
    expect(result.script?.closeout).toBe("failed");
    expect(quiet.script?.failure).toBe("cleanup");
  });
});
