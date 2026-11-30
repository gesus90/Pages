import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  engineOf,
  engineSpies,
  pump,
  resetEngineMocks,
  scenario,
  startRun,
  viewOf,
} from "./AgentPlanRunEngineTestFixture";
import { logCaughtError } from "@/backend/logging/Logger";
import { isPlanWriterWaitActive } from "@/definition/AgentPlanRunState";
import { adoptLocalPlanRun } from "./AgentPlanEngineAdoption";
import {
  drainPlanExecutions,
  shutdownPlanEngine,
} from "./AgentPlanEngineShutdown";
import { runPlanInstruction } from "./AgentPlanInstructionControl";
import type { AgentPlanRunEngine } from "./AgentPlanRunEngine";
import { canDetachLocalRunnerRun } from "./AgentPlanRunnerDetach";
import type { Dictionary } from "./AgentPlanRunEngineTestFixture";

beforeEach(resetEngineMocks);

describe("adopt", () => {
  it("does not adopt while the server stops", async () => {
    const engine = engineOf();
    await engine.shutdown();
    await expect(engine.adopt(scenario.view as never)).resolves.toBe(false);
  });

  it("schedules after an adoption and wires the node work", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    active.view = viewOf({ steps: [{ id: "n", activation: 4 }] });
    const aborted: AbortController[] = [];
    vi.mocked(adoptLocalPlanRun).mockImplementation((async (
      run: unknown,
      input: Record<string, (...arguments_: unknown[]) => unknown>,
    ) => {
      await input.start(active, { id: "n" }, new AbortController());
      await input.start(active, { id: "missing" }, new AbortController());
      const running = new AbortController();
      (active.controllers as Map<string, AbortController>).set("late", running);
      await input.track(active, Promise.reject(new Error("lost")));
      aborted.push(running);
      await input.pump();
      vi.mocked(runPlanInstruction).mockReturnValue(
        Promise.resolve("turn") as never,
      );
      await expect(input.instruction(active, "work")).resolves.toBe("turn");
      return true;
    }) as never);
    await expect(engine.adopt(scenario.view as never)).resolves.toBe(true);
    await vi.waitFor(() => expect(logCaughtError).toHaveBeenCalled());
    expect(active.hasPersistenceFailure).toBe(true);
    expect(aborted[0]?.signal.aborted).toBe(true);
  });

  it("does not schedule when nothing was adopted", async () => {
    const engine = engineOf();
    vi.mocked(adoptLocalPlanRun).mockResolvedValue(false);
    await expect(engine.adopt(scenario.view as never)).resolves.toBe(false);
  });
});

describe("instructions", () => {
  it("settles the pump after an instruction and ignores its failure for tracking", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    vi.mocked(adoptLocalPlanRun).mockImplementation((async (
      run: unknown,
      input: Record<string, (...arguments_: unknown[]) => unknown>,
    ) => {
      vi.mocked(runPlanInstruction).mockReturnValue(
        Promise.reject(new Error("turn failed")),
      );
      await expect(input.instruction(active, "work")).rejects.toThrow(
        "turn failed",
      );
      const options = vi.mocked(runPlanInstruction).mock.calls[0]?.[1];
      await options?.settled();
      return false;
    }) as never);
    await engine.adopt(scenario.view as never);
  });
});

describe("stopProject", () => {
  it("stops and drains the runs of the project", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    const execution = Promise.resolve();
    (active.executions as Set<Promise<void>>).add(execution);
    await expect(engine.stopProject("project")).resolves.toBe(true);
    expect(engineSpies.commands.stop).toHaveBeenCalledWith("run", undefined);
    expect(vi.mocked(drainPlanExecutions).mock.calls[0]?.[0]).toEqual(
      new Set([execution]),
    );
  });

  it("leaves the runs of other projects alone", async () => {
    const engine = engineOf();
    await startRun(engine);
    await engine.stopProject("other");
    expect(engineSpies.commands.stop).not.toHaveBeenCalled();
  });
});

describe("shutdown", () => {
  async function started(extra: Dictionary = {}): Promise<{
    readonly engine: AgentPlanRunEngine;
    readonly active: Dictionary;
  }> {
    const engine = engineOf(extra);
    return { engine, active: await startRun(engine) };
  }

  it("detaches a runner run and aborts its nodes", async () => {
    const { engine, active } = await started();
    const controller = new AbortController();
    (active.controllers as Map<string, AbortController>).set("n", controller);
    vi.mocked(canDetachLocalRunnerRun).mockReturnValue(true);
    await engine.shutdown();
    expect(controller.signal.aborted).toBe(true);
    expect(engine.isActive("run")).toBe(false);
    expect(engine.isShuttingDown()).toBe(true);
  });

  it("keeps a running run whose sessions cannot be detached", async () => {
    const detachRun = vi.fn().mockReturnValue(false);
    const { engine } = await started({
      localSessions: { detachAll: vi.fn(), detachRun },
    });
    await engine.shutdown();
    expect(detachRun).toHaveBeenCalledWith("run");
    expect(engine.isActive("run")).toBe(true);
  });

  it("detaches a run whose sessions detach and forgets its executions", async () => {
    const detachRun = vi.fn().mockReturnValue(true);
    const detachAll = vi.fn();
    const { engine, active } = await started({
      localSessions: { detachAll, detachRun },
    });
    (active.executions as Set<Promise<void>>).add(Promise.resolve());
    await engine.shutdown();
    expect(detachAll).toHaveBeenCalled();
    expect(engine.isActive("run")).toBe(false);
  });

  it("drops a paused run without asking the sessions", async () => {
    const { engine, active } = await started();
    (active.view as Dictionary).status = "paused";
    await engine.shutdown();
    expect(engine.isActive("run")).toBe(false);
  });

  it("closes the engine and clears the resource timer", async () => {
    vi.useFakeTimers();
    try {
      const { engine } = await started();
      vi.mocked(isPlanWriterWaitActive).mockReturnValue(true);
      await pump(engine);
      vi.mocked(isPlanWriterWaitActive).mockReturnValue(false);
      await engine.shutdown();
      const input = vi.mocked(shutdownPlanEngine).mock.calls[0]?.[0];
      await input?.interrupt("run");
      await input?.pump();
      expect(engineSpies.commands.interrupt).toHaveBeenCalledWith("run");
    } finally {
      vi.useRealTimers();
    }
  });
});
