import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";

import {
  CANCELLED_BEFORE_DISPATCH,
  dispatchRemotePlanStep,
} from "./AgentPlanRemoteDispatch";

import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import type { ActivePlanRun } from "./AgentPlanRunState";

interface ActiveOptions {
  readonly version?: number;
  readonly remote?: boolean;
  readonly noRemoteSteps?: boolean;
  readonly local?: object;
  readonly status?: string;
}

function remoteStepsOf(options: ActiveOptions): object[] | undefined {
  if (options.noRemoteSteps) return undefined;
  return options.remote ? [{ step: { id: "s" } }] : [];
}

function activeOf(options: ActiveOptions = {}): ActivePlanRun {
  return {
    snapshot: {
      runnerProtocolVersion: options.version ?? 2,
      remoteSteps: remoteStepsOf(options),
      steps: [{ step: { id: "s", ...options.local } }],
    },
    view: { status: options.status ?? "running" },
    dispatched: new Set<string>(),
  } as unknown as ActivePlanRun;
}

function serviceOf(run: ReturnType<typeof vi.fn>): AgentPlanRemoteExecution {
  return { run } as unknown as AgentPlanRemoteExecution;
}

const signal = new AbortController().signal;

describe("dispatchRemotePlanStep", () => {
  it("leaves protocol one runs to local execution", () => {
    const request = {
      service: undefined,
      active: activeOf({ version: 1 }),
      stepId: "s",
      signal,
    };
    expect(dispatchRemotePlanStep(request)).toBeNull();
  });

  it("runs a local step locally", () => {
    const request = {
      service: undefined,
      active: activeOf(),
      stepId: "s",
      signal,
    };
    expect(dispatchRemotePlanStep(request)).toBeNull();
    expect(
      dispatchRemotePlanStep({
        ...request,
        active: activeOf({ noRemoteSteps: true }),
      }),
    ).toBeNull();
  });

  it("refuses a local step that names a remote target", () => {
    const active = activeOf();
    (
      active.snapshot.steps[0] as unknown as { remoteTarget: object }
    ).remoteTarget = {};
    expect(() =>
      dispatchRemotePlanStep({
        service: undefined,
        active,
        stepId: "s",
        signal,
      }),
    ).toThrow(AgentError);
  });

  it("refuses a step with a remote execution target", () => {
    const active = activeOf({ local: { executionTarget: { kind: "remote" } } });
    expect(() =>
      dispatchRemotePlanStep({
        service: undefined,
        active,
        stepId: "s",
        signal,
      }),
    ).toThrow(AgentError);
  });
});

describe("dispatchRemotePlanStep remote steps", () => {
  it("refuses a remote step without a service", () => {
    expect(() =>
      dispatchRemotePlanStep({
        service: undefined,
        active: activeOf({ remote: true }),
        stepId: "s",
        signal,
      }),
    ).toThrow(AgentError);
  });

  it("cancels before dispatch when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = dispatchRemotePlanStep({
      service: serviceOf(vi.fn()),
      active: activeOf({ remote: true }),
      stepId: "s",
      signal: controller.signal,
    });
    await expect(result).resolves.toBe(CANCELLED_BEFORE_DISPATCH);
  });

  it("reports a pause when the run is not running", async () => {
    const result = dispatchRemotePlanStep({
      service: serviceOf(vi.fn()),
      active: activeOf({ remote: true, status: "paused" }),
      stepId: "s",
      signal,
    });
    await expect(result).resolves.toEqual({ status: "paused" });
  });

  it("dispatches, records and passes the result through", async () => {
    const run = vi.fn().mockResolvedValue({ status: "succeeded" });
    const active = activeOf({ remote: true });
    const result = dispatchRemotePlanStep({
      service: serviceOf(run),
      active,
      stepId: "s",
      signal,
    });
    await expect(result).resolves.toEqual({ status: "succeeded" });
    expect(active.dispatched.has("s")).toBe(true);
  });

  it("turns a pause error into a paused result and rethrows others", async () => {
    const request = {
      active: activeOf({ remote: true }),
      stepId: "s",
      signal,
    };
    await expect(
      dispatchRemotePlanStep({
        ...request,
        service: serviceOf(
          vi.fn().mockRejectedValue(new AgentPlanPausedError()),
        ),
      }),
    ).resolves.toEqual({ status: "paused" });
    await expect(
      dispatchRemotePlanStep({
        ...request,
        service: serviceOf(vi.fn().mockRejectedValue(new Error("boom"))),
      }),
    ).rejects.toThrow("boom");
  });
});
