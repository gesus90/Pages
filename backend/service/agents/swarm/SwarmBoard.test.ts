import { describe, expect, it } from "vitest";

import {
  PLAN_SWARM_RUN_TEXT,
  PLAN_SWARM_TASK_LIMIT,
  PLAN_SWARM_VIOLATION_LIMIT,
} from "@/definition/AgentPlanSwarmRun";

import { SwarmBoard, newSwarmWorkers } from "./SwarmBoard";

import type {
  AgentPlanSwarmTaskView,
  AgentPlanSwarmViolation,
} from "@/definition/AgentPlanSwarmRun";
import type { SwarmAssignRequest } from "./SwarmBoard";

const AT = "2026-01-01T00:00:00.000Z";

function taskView(
  id: string,
  changes: Partial<AgentPlanSwarmTaskView> = {},
): AgentPlanSwarmTaskView {
  return {
    id,
    workerId: null,
    requestedWorkerId: null,
    instruction: "work",
    scope: [],
    status: "queued",
    attempts: 1,
    result: null,
    error: null,
    startedAt: null,
    endedAt: null,
    ...changes,
  };
}

function request(
  changes: Partial<SwarmAssignRequest> = {},
): SwarmAssignRequest {
  return {
    instruction: "do it",
    workerId: null,
    scope: [],
    taskId: null,
    ...changes,
  };
}

function violation(label: string): AgentPlanSwarmViolation {
  return { kind: "head", taskId: null, workerIds: [], files: [label], at: AT };
}

function board(tasks: readonly AgentPlanSwarmTaskView[] = []): SwarmBoard {
  return new SwarmBoard({
    tasks,
    workers: newSwarmWorkers([
      { provider: "codex", model: "m", access: "read_only" },
      { provider: "claude", model: "n", access: "yolo" },
    ]),
    violations: [],
  });
}

describe("newSwarmWorkers", () => {
  it("labels free helpers in order", () => {
    const workers = newSwarmWorkers([
      { provider: "codex", model: "m", access: "read_only" },
    ]);
    expect(workers).toEqual([
      {
        id: "H1",
        provider: "codex",
        model: "m",
        access: "read_only",
        status: "idle",
        taskId: null,
        reason: null,
        locks: [],
        todos: [],
      },
    ]);
  });
});

describe("SwarmBoard assignment", () => {
  it("numbers new subtasks after the stored ones", () => {
    const subject = board([taskView("T4"), taskView("Tx")]);
    const outcome = subject.assign(request({ workerId: "H2" }));
    expect(outcome).toMatchObject({
      status: "assigned",
      task: { id: "T5", requestedWorkerId: "H2", attempts: 1 },
    });
    expect(subject.queued().map((task) => task.id)).toEqual(["T4", "Tx", "T5"]);
  });

  it("clips long instructions", () => {
    const outcome = board().assign(
      request({ instruction: "x".repeat(PLAN_SWARM_RUN_TEXT + 5) }),
    );
    expect(
      outcome.status === "assigned" && outcome.task.instruction,
    ).toHaveLength(PLAN_SWARM_RUN_TEXT);
  });

  it("refuses an unknown helper", () => {
    expect(board().assign(request({ workerId: "H9" }))).toEqual({
      status: "refused",
      code: "swarm_worker_unknown",
    });
  });

  it("refuses an overlapping area but not that of the task handed out again", () => {
    const subject = board([
      taskView("T1", { scope: ["src"] }),
      taskView("T2", { scope: ["lib"], status: "failed" }),
    ]);
    expect(subject.assign(request({ scope: ["src/a"] }))).toMatchObject({
      code: "swarm_scope_overlap",
    });
    expect(
      subject.assign(request({ scope: ["lib"], taskId: "T2" })).status,
    ).toBe("assigned");
  });

  it("refuses beyond the task limit", () => {
    const tasks = Array.from({ length: PLAN_SWARM_TASK_LIMIT }, (_, index) =>
      taskView(`T${String(index + 1)}`, { status: "done" }),
    );
    expect(board(tasks).assign(request())).toEqual({
      status: "refused",
      code: "swarm_task_limit",
    });
  });

  it("hands a failed subtask out again", () => {
    const subject = board([taskView("T1", { status: "failed", error: "e" })]);
    const kept = subject.assign(request({ instruction: "", taskId: "T1" }));
    expect(kept).toMatchObject({
      status: "assigned",
      task: { instruction: "work", attempts: 2, status: "queued", error: null },
    });
    subject.finish("T1", {
      status: "failed",
      result: null,
      error: "e",
      at: AT,
    });
    const changed = subject.assign(
      request({ instruction: "new", taskId: "T1" }),
    );
    expect(changed).toMatchObject({
      task: { instruction: "new", attempts: 3 },
    });
    expect(subject.task("T1")?.attempts).toBe(3);
  });

  it.each([
    ["T9", "failed", 1, "swarm_task_unknown"],
    ["T1", "done", 1, "swarm_task_done"],
    ["T1", "running", 1, "swarm_task_active"],
    ["T1", "cancelled", 4, "swarm_reassign_limit"],
  ] as const)("refuses to hand out %s as %s", (id, status, attempts, code) => {
    const subject = board([taskView("T1", { status, attempts })]);
    expect(subject.assign(request({ taskId: id }))).toEqual({
      status: "refused",
      code,
    });
  });
});

describe("SwarmBoard progress", () => {
  it("runs and finishes a subtask and frees the helper", () => {
    const subject = board([taskView("T1")]);
    subject.starting("H1", "T1");
    expect(subject.worker("H1")?.status).toBe("starting");
    subject.start("T1", "H1", AT);
    expect(subject.active()).toHaveLength(1);
    expect(subject.freeWorkers().map((worker) => worker.id)).toEqual(["H2"]);
    subject.showLocks("H1", ["a"]);
    subject.showTodos("H1", [
      { id: "1", text: "t", status: "open", updatedAt: AT },
    ]);
    subject.showSession("H1", undefined);
    subject.finish("T1", {
      status: "done",
      result: "r".repeat(PLAN_SWARM_RUN_TEXT + 1),
      error: null,
      at: AT,
    });
    expect(subject.task("T1")?.result).toHaveLength(PLAN_SWARM_RUN_TEXT);
    expect(subject.worker("H1")).toMatchObject({
      status: "idle",
      taskId: null,
      reason: null,
      locks: [],
    });
  });

  it("marks the helper failed and keeps a null result", () => {
    const subject = board([taskView("T1")]);
    subject.start("T1", "H1", AT);
    subject.finish("T1", {
      status: "failed",
      result: null,
      error: "boom",
      at: AT,
    });
    expect(subject.task("T1")?.result).toBeNull();
    expect(subject.worker("H1")).toMatchObject({
      status: "failed",
      reason: "boom",
    });
    expect(subject.freeWorkers()).toHaveLength(2);
  });

  it("finishes a subtask without a helper and ignores finished or unknown ones", () => {
    const subject = board([taskView("T1"), taskView("T2", { status: "done" })]);
    subject.finish("T1", {
      status: "cancelled",
      result: null,
      error: null,
      at: AT,
    });
    expect(subject.task("T1")?.status).toBe("cancelled");
    subject.finish("T2", {
      status: "failed",
      result: null,
      error: null,
      at: AT,
    });
    subject.finish("T7", {
      status: "failed",
      result: null,
      error: null,
      at: AT,
    });
    expect(subject.task("T2")?.status).toBe("done");
  });

  it("records a helper that did not start", () => {
    const subject = board([taskView("T1", { attempts: 1 })]);
    subject.notStarted("H1", "T1", "x".repeat(300));
    expect(subject.worker("H1")).toMatchObject({ status: "not_started" });
    expect(subject.task("T1")).toMatchObject({ status: "failed", attempts: 0 });
    expect(subject.task("T1")?.error).toHaveLength(200);
    subject.notStarted("H2", "T9", "gone");
    expect(subject.worker("H2")?.status).toBe("not_started");
  });

  it("keeps the newest violations", () => {
    const subject = board();
    for (let index = 0; index < PLAN_SWARM_VIOLATION_LIMIT + 2; index += 1)
      subject.report(violation(String(index)));
    const stored = subject.state().violations;
    expect(stored).toHaveLength(PLAN_SWARM_VIOLATION_LIMIT);
    expect(stored.at(-1)?.files).toEqual([
      String(PLAN_SWARM_VIOLATION_LIMIT + 1),
    ]);
  });
});

describe("SwarmBoard.resumed", () => {
  it("queues running subtasks and frees every helper", () => {
    const subject = board([
      taskView("T1", { status: "running", workerId: "H1", startedAt: AT }),
      taskView("T2", { status: "done" }),
    ]);
    subject.start("T1", "H1", AT);
    subject.showLocks("H1", ["a"]);
    const resumed = SwarmBoard.resumed(subject.state());
    expect(resumed.task("T1")).toMatchObject({
      status: "queued",
      workerId: null,
      startedAt: null,
    });
    expect(resumed.task("T2")?.status).toBe("done");
    expect(resumed.worker("H1")).toMatchObject({
      status: "idle",
      taskId: null,
      locks: [],
    });
  });
});
