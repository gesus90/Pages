import { beforeEach, describe, expect, it, vi } from "vitest";

import { controlOwnedNamespace } from "@/backend/agents/cli/CliNamespaceControl";

import { controlPlanProcesses } from "./AgentPlanProcessControl";
import { controlOwnedScript } from "./AgentPlanScriptOwner";

import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/agents/cli/CliNamespaceControl", () => ({
  controlOwnedNamespace: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanScriptOwner", () => ({
  controlOwnedScript: vi.fn(async () => {}),
}));

function runOf(steps: object[], extra: object = {}): AgentPlanRun {
  return { steps, ...extra } as unknown as AgentPlanRun;
}

const owner = (pid: number): { pid: number } => ({ pid });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("controlPlanProcesses", () => {
  it("does nothing but stop after a stop request", async () => {
    const steps = [{ session: { namespace: owner(1) } }];

    await controlPlanProcesses(runOf(steps, { stopRequested: true }), "pause");
    expect(controlOwnedNamespace).not.toHaveBeenCalled();

    await controlPlanProcesses(runOf(steps, { stopRequested: true }), "stop");
    expect(controlOwnedNamespace).toHaveBeenCalledWith(owner(1), "stop");
  });

  it("controls namespaces once per process, loop members included", async () => {
    const run = runOf(
      [
        { session: { namespace: owner(1) } },
        { script: { namespace: owner(1) } },
        { script: { namespace: owner(2) } },
      ],
      {
        loops: [
          { iterations: [{ nodes: [{ session: { namespace: owner(3) } }] }] },
        ],
      },
    );

    await controlPlanProcesses(run, "pause");

    expect(controlOwnedNamespace).toHaveBeenCalledTimes(3);
  });

  it("skips runner owned, remote and ownerless steps", async () => {
    const run = runOf([
      { session: { runnerOwned: true, namespace: owner(1) } },
      { session: { runnerJob: "job", namespace: owner(2) } },
      { script: { runnerOwned: true, namespace: owner(3) } },
      { script: { runnerJob: "job", namespace: owner(4) } },
      {
        execution: { target: { kind: "remote" } },
        session: { namespace: owner(5) },
      },
      { session: {} },
      { session: { namespace: owner(6) }, remote: {} },
      {},
    ]);

    await controlPlanProcesses(run, "resume");

    expect(controlOwnedNamespace).not.toHaveBeenCalled();
  });

  it("controls only local pending scripts without a runner", async () => {
    const run = runOf([
      {
        script: { closeout: "pending", instanceId: "i1", temporaryScope: "t" },
      },
      { script: { closeout: "confirmed", instanceId: "i2" } },
      { script: { closeout: "pending", runnerOwned: true, instanceId: "i3" } },
      { script: { closeout: "pending", runnerJob: "j", instanceId: "i4" } },
      {
        execution: { target: { kind: "remote" } },
        script: { closeout: "pending", instanceId: "i5" },
      },
      { execution: { target: { kind: "local" } } },
    ]);

    await controlPlanProcesses(run, "pause");

    expect(controlOwnedScript).toHaveBeenCalledTimes(1);
    expect(controlOwnedScript).toHaveBeenCalledWith("i1", "pause", "t");
  });

  it("skips a script that vanishes before it is controlled", async () => {
    const script = { closeout: "pending", instanceId: "i1" };
    let reads = 0;
    const step = {
      get script() {
        reads += 1;
        return reads > 6 ? undefined : script;
      },
    };

    await controlPlanProcesses(runOf([step]), "pause");

    expect(controlOwnedScript).not.toHaveBeenCalled();
  });

  it("rethrows the first namespace failure after all settled", async () => {
    vi.mocked(controlOwnedNamespace)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);
    const run = runOf([
      { session: { namespace: owner(1) } },
      { session: { namespace: owner(2) } },
    ]);

    await expect(controlPlanProcesses(run, "stop")).rejects.toThrow("boom");
    expect(controlOwnedNamespace).toHaveBeenCalledTimes(2);
  });
});
