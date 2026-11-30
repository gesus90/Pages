import { beforeEach, describe, expect, it, vi } from "vitest";

import { setNamespacePaused } from "@/backend/agents/cli/CliNamespacePause";

import {
  forgetScriptRunPause,
  isScriptRunPaused,
  registerScriptPause,
  setScriptRunPaused,
} from "./AgentPlanScriptPause";

vi.mock("@/backend/agents/cli/CliNamespacePause", () => ({
  setNamespacePaused: vi.fn(),
}));

function loose(value: unknown): never {
  return value as never;
}

const namespace = loose({ uid: 1000 });

type Stub = ReturnType<typeof vi.fn>;

function deadline(): { pause: Stub; resume: Stub } {
  return { pause: vi.fn(), resume: vi.fn() };
}

describe("AgentPlanScriptPause", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    forgetScriptRunPause("run-1");
  });

  it("freezes and thaws a registered process and its deadline", async () => {
    const clock = deadline();
    const release = await registerScriptPause({
      runId: "run-1",
      namespace,
      deadline: clock as never,
    });

    await setScriptRunPaused("run-1", true);
    expect(isScriptRunPaused("run-1")).toBe(true);
    expect(clock.pause).toHaveBeenCalledTimes(1);
    expect(setNamespacePaused).toHaveBeenLastCalledWith(namespace, true);

    await setScriptRunPaused("run-1", false);
    expect(isScriptRunPaused("run-1")).toBe(false);
    expect(clock.resume).toHaveBeenCalledTimes(1);
    expect(setNamespacePaused).toHaveBeenLastCalledWith(namespace, false);

    release();
    release();
    await setScriptRunPaused("run-1", true);
    expect(clock.pause).toHaveBeenCalledTimes(1);
  });

  it("tracks several processes of one run", async () => {
    const first = await registerScriptPause({
      runId: "run-1",
      namespace,
      deadline: deadline() as never,
    });
    const second = await registerScriptPause({
      runId: "run-1",
      namespace,
      deadline: deadline() as never,
    });
    await setScriptRunPaused("run-1", false);
    expect(setNamespacePaused).toHaveBeenCalledTimes(2);
    first();
    second();
  });

  it("resumes the deadline when freezing fails", async () => {
    const clock = deadline();
    const release = await registerScriptPause({
      runId: "run-1",
      namespace,
      deadline: clock as never,
    });
    vi.mocked(setNamespacePaused).mockRejectedValueOnce(new Error("busy"));

    await expect(setScriptRunPaused("run-1", true)).rejects.toThrow("busy");
    expect(clock.resume).toHaveBeenCalledTimes(1);
    release();
  });

  it("does not resume the deadline when thawing fails", async () => {
    const clock = deadline();
    const release = await registerScriptPause({
      runId: "run-1",
      namespace,
      deadline: clock as never,
    });
    vi.mocked(setNamespacePaused).mockRejectedValueOnce(new Error("busy"));

    await expect(setScriptRunPaused("run-1", false)).rejects.toThrow("busy");
    expect(clock.resume).not.toHaveBeenCalled();
    release();
  });

  it("freezes a process that registers while its run is paused", async () => {
    await setScriptRunPaused("run-1", true);
    const clock = deadline();
    const release = await registerScriptPause({
      runId: "run-1",
      namespace,
      deadline: clock as never,
    });
    expect(clock.pause).toHaveBeenCalledTimes(1);
    release();
  });

  it("unregisters a process whose first freeze fails", async () => {
    await setScriptRunPaused("run-1", true);
    vi.mocked(setNamespacePaused).mockRejectedValueOnce(new Error("busy"));

    await expect(
      registerScriptPause({
        runId: "run-1",
        namespace,
        deadline: deadline() as never,
      }),
    ).rejects.toThrow("busy");
    await expect(setScriptRunPaused("run-1", false)).resolves.toBeUndefined();
  });
});
