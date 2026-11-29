import { describe, expect, it, vi } from "vitest";

import {
  AgentPlanSwarmRegistry,
  PROCESS_SWARM_REGISTRY,
  SwarmCallError,
  answerSwarmCall,
} from "./SwarmRegistry";

import type { AgentSwarmOperation } from "@/definition/AgentPlanSwarmOperations";
import type { SwarmCall } from "./SwarmRegistry";
import type { SwarmCoordinator } from "./SwarmCoordinator";

const MAIN = "node";
const HELPER = "node::H1";

interface Doubles {
  readonly coordinator: SwarmCoordinator;
  readonly spies: Record<string, ReturnType<typeof vi.fn>>;
  readonly memory: Record<string, ReturnType<typeof vi.fn>>;
}

function doubles(withMemory: boolean, active = true): Doubles {
  const memory = {
    read: vi.fn().mockResolvedValue({ entries: [] }),
    publish: vi.fn(),
    changes: vi.fn(),
    compact: vi.fn(),
    appended: vi.fn().mockResolvedValue(null),
  };
  const spies = {
    assign: vi.fn().mockReturnValue({ status: "assigned" }),
    version: vi.fn().mockReturnValue(3),
    view: vi.fn().mockReturnValue({ tasks: [] }),
    result: vi.fn().mockReturnValue("result"),
    cancel: vi.fn().mockReturnValue("cancel"),
    finish: vi.fn().mockReturnValue("finish"),
    lock: vi.fn().mockReturnValue("lock"),
    unlock: vi.fn().mockReturnValue("unlock"),
    listLocks: vi.fn().mockReturnValue([]),
    isWorkerActive: vi.fn().mockReturnValue(active),
    memory: vi.fn().mockReturnValue(withMemory ? memory : null),
    memoryChanged: vi.fn(),
  };
  // The coordinator is a class with private state: a structural double needs one cast.
  const coordinator = spies as unknown as SwarmCoordinator;
  return { coordinator, spies, memory };
}

function registered(
  withMemory = false,
  active = true,
): Doubles & { readonly registry: AgentPlanSwarmRegistry } {
  const registry = new AgentPlanSwarmRegistry();
  const subject = doubles(withMemory, active);
  registry.register("run", "node", subject.coordinator);
  return { ...subject, registry };
}

function call(
  stepId: string,
  operation: AgentSwarmOperation,
  parameters?: unknown,
  appendsMemory?: boolean,
): SwarmCall {
  return {
    runId: "run",
    stepId,
    operation,
    parameters,
    ...(appendsMemory === undefined ? {} : { appendsMemory }),
  };
}

async function code(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "none",
    (error: unknown) => (error instanceof SwarmCallError ? error.code : error),
  );
}

describe("AgentPlanSwarmRegistry registration", () => {
  it("finds a registered swarm until it is removed", () => {
    const registry = new AgentPlanSwarmRegistry();
    const first = doubles(false).coordinator;
    const remove = registry.register("run", "node", first);
    expect(registry.has("run", HELPER)).toBe(true);
    expect(registry.has("other", MAIN)).toBe(false);
    const second = doubles(false).coordinator;
    registry.register("run", "node", second);
    remove();
    expect(registry.has("run", MAIN)).toBe(true);
  });

  it("removes the swarm it registered", () => {
    const registry = new AgentPlanSwarmRegistry();
    registry.register("run", "node", doubles(false).coordinator)();
    expect(registry.has("run", MAIN)).toBe(false);
  });
});

describe("AgentPlanSwarmRegistry main calls", () => {
  it("assigns with defaults and with input", async () => {
    const { registry, spies } = registered();
    await registry.handle(call(MAIN, "run.swarm.assign"));
    expect(spies.assign).toHaveBeenLastCalledWith({
      instruction: "",
      workerId: null,
      scope: [],
      taskId: null,
    });
    await registry.handle(
      call(MAIN, "run.swarm.assign", {
        instruction: "i",
        workerId: "H2",
        scope: ["a"],
        taskId: "T1",
      }),
    );
    expect(spies.assign).toHaveBeenLastCalledWith({
      instruction: "i",
      workerId: "H2",
      scope: ["a"],
      taskId: "T1",
    });
  });

  it("answers status, result, cancel and finish", async () => {
    const { registry, spies } = registered();
    expect(await registry.handle(call(MAIN, "run.swarm.status", {}))).toEqual({
      version: 3,
      tasks: [],
    });
    expect(
      await registry.handle(call(MAIN, "run.swarm.result", { taskId: "T1" })),
    ).toBe("result");
    expect(
      await registry.handle(call(MAIN, "run.swarm.cancel", { taskId: "T1" })),
    ).toBe("cancel");
    expect(
      await registry.handle(
        call(MAIN, "run.swarm.finish", { status: "failed", summary: "s" }),
      ),
    ).toBe("finish");
    expect(spies.finish).toHaveBeenCalledWith({
      status: "failed",
      summary: "s",
    });
  });

  it("refuses invalid input and foreign tools", async () => {
    const { registry } = registered();
    expect(
      await code(
        registry.handle(call(MAIN, "run.swarm.result", { taskId: "x" })),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      await code(registry.handle(call(MAIN, "run.swarm.lock", { path: "a" }))),
    ).toBe("FORBIDDEN");
    expect(
      await code(registry.handle(call("missing", "run.swarm.status"))),
    ).toBe("FORBIDDEN");
    expect(await code(registry.handle(call(HELPER, "run.swarm.status")))).toBe(
      "FORBIDDEN",
    );
  });
});

describe("AgentPlanSwarmRegistry helper calls", () => {
  it("locks and unlocks", async () => {
    const { registry, spies } = registered();
    expect(
      await registry.handle(call(HELPER, "run.swarm.lock", { path: "a" })),
    ).toBe("lock");
    expect(
      await registry.handle(call(HELPER, "run.swarm.unlock", { path: "a" })),
    ).toBe("unlock");
    expect(spies.lock).toHaveBeenCalledWith("H1", "a");
    expect(spies.unlock).toHaveBeenCalledWith("H1", "a");
  });

  it("lists locks of an active helper only", async () => {
    expect(
      await registered().registry.handle(call(HELPER, "run.swarm.locks")),
    ).toEqual({ locks: [] });
    expect(
      await registered(false, false).registry.handle(
        call(HELPER, "run.swarm.locks"),
      ),
    ).toEqual({ status: "refused", code: "swarm_worker_inactive" });
  });
});

describe("AgentPlanSwarmRegistry memory", () => {
  it("answers a memory call and appends the changes of others", async () => {
    const { registry, memory, spies } = registered(true);
    memory.appended.mockResolvedValue({ entries: ["e"] });
    const answer = await registry.handle(
      call(MAIN, "run.swarm.memory.read", {}),
    );
    expect(spies.memoryChanged).toHaveBeenCalled();
    expect(memory.appended).toHaveBeenCalledWith("main");
    expect(JSON.stringify(answer)).toContain("e");
  });

  it("names the helper when it appends", async () => {
    const { registry, memory } = registered(true);
    await registry.handle(call(HELPER, "run.swarm.locks"));
    expect(memory.appended).toHaveBeenCalledWith("H1");
  });

  it("skips the changes when asked", async () => {
    const { registry, memory } = registered(true);
    await registry.handle(call(MAIN, "run.swarm.status", {}, false));
    expect(memory.appended).not.toHaveBeenCalled();
  });

  it("refuses memory tools without memory", async () => {
    const { registry } = registered(false);
    expect(
      await code(registry.handle(call(MAIN, "run.swarm.memory.read", {}))),
    ).toBe("FORBIDDEN");
  });

  it("maps invalid memory input and rethrows other errors", async () => {
    const { registry } = registered(true);
    expect(
      await code(
        registry.handle(call(MAIN, "run.swarm.memory.publish", { bogus: 1 })),
      ),
    ).toBe("INVALID_REQUEST");
    const failing = registered(true);
    failing.memory.read.mockRejectedValue(new Error("db"));
    const outcome = await code(
      failing.registry.handle(call(MAIN, "run.swarm.memory.read", {})),
    );
    expect(outcome).toBeInstanceOf(Error);
  });
});

describe("AgentPlanSwarmRegistry side guards", () => {
  // The side check of handle keeps these calls away; the switches still refuse them.
  const mainOnly = [
    "run.swarm.lock",
    "run.swarm.unlock",
    "run.swarm.locks",
    "run.swarm.memory.read",
    "run.swarm.memory.publish",
    "run.swarm.memory.changes",
    "run.swarm.memory.compact",
  ] as const;
  const helperOnly = [
    "run.swarm.assign",
    "run.swarm.status",
    "run.swarm.result",
    "run.swarm.cancel",
    "run.swarm.finish",
    "run.swarm.memory.read",
    "run.swarm.memory.publish",
    "run.swarm.memory.changes",
    "run.swarm.memory.compact",
  ] as const;

  it.each(mainOnly)("refuses %s for the main model", (operation) => {
    const { registry, coordinator } = registered();
    expect(() => registry["main"](coordinator, call(MAIN, operation))).toThrow(
      SwarmCallError,
    );
  });

  it.each(helperOnly)("refuses %s for a helper", (operation) => {
    const { registry, coordinator } = registered();
    expect(() =>
      registry["worker"](coordinator, "H1", call(HELPER, operation)),
    ).toThrow(SwarmCallError);
  });
});

describe("answerSwarmCall", () => {
  const request = {
    runId: "run",
    stepId: MAIN,
    swarmOperation: "run.swarm.status" as const,
  };

  it("wraps the result and passes the memory flag", async () => {
    const handle = vi.fn().mockResolvedValue("ok");
    expect(
      await answerSwarmCall({ ...request, appendsMemory: false }, { handle }),
    ).toEqual({
      result: "ok",
    });
    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({ appendsMemory: false }),
    );
    await answerSwarmCall({ ...request, appendsMemory: true }, { handle });
    expect(handle).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ appendsMemory: false }),
    );
  });

  it("turns a refusal into an answer and rethrows others", async () => {
    const refuse = {
      handle: vi.fn().mockRejectedValue(new SwarmCallError("FORBIDDEN")),
    };
    expect(await answerSwarmCall(request, refuse)).toEqual({
      refused: "FORBIDDEN",
    });
    const broken = { handle: vi.fn().mockRejectedValue(new Error("x")) };
    await expect(answerSwarmCall(request, broken)).rejects.toThrow("x");
  });

  it("uses the process registry by default", async () => {
    expect(await answerSwarmCall(request)).toEqual({ refused: "FORBIDDEN" });
    expect(PROCESS_SWARM_REGISTRY).toBeInstanceOf(AgentPlanSwarmRegistry);
  });
});
