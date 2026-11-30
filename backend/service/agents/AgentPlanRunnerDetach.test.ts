import { describe, expect, it } from "vitest";

import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import {
  AgentPlanRunnerDetachedError,
  canDetachLocalRunnerRun,
} from "./AgentPlanRunnerDetach";

import type { ActivePlanRun } from "./AgentPlanRunState";

function activeOf(snapshot: object, controllerIds: string[]): ActivePlanRun {
  return {
    snapshot,
    controllers: new Map(controllerIds.map((id) => [id, {}])),
  } as unknown as ActivePlanRun;
}

function remoteStep(id: string, connectionId: string): object {
  return { step: { id }, target: { connectionId } };
}

describe("canDetachLocalRunnerRun", () => {
  it("is a plain error type", () => {
    expect(new AgentPlanRunnerDetachedError("x")).toBeInstanceOf(Error);
  });

  it("detaches a run of runner protocol 1", () => {
    expect(
      canDetachLocalRunnerRun(activeOf({ runnerProtocolVersion: 1 }, ["a"])),
    ).toBe(true);
  });

  it("refuses a run without remote steps", () => {
    expect(canDetachLocalRunnerRun(activeOf({}, []))).toBe(false);
  });

  it("detaches when every controller belongs to a local runner step", () => {
    const snapshot = {
      remoteSteps: [
        remoteStep("a", LOCAL_RUNNER_CONNECTION_ID),
        remoteStep("b", "other"),
      ],
    };
    expect(canDetachLocalRunnerRun(activeOf(snapshot, ["a"]))).toBe(true);
    expect(canDetachLocalRunnerRun(activeOf(snapshot, ["a", "b"]))).toBe(false);
  });
});
