import { describe, expect, it, vi } from "vitest";

import { readPlanSessionRecord } from "@/backend/agents/AgentPlanSessionInput";
import {
  AgentPlanAgentTodoService,
  withAgentTodos,
} from "./AgentPlanAgentTodoService";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanAgentTodoList } from "@/definition/AgentPlanAgentTodos";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { StoredAgentTodoList } from "@/backend/database/repositories/agent/AgentPlanAgentTodoRepository";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function stored(attemptId: string, todosJson: string): StoredAgentTodoList {
  return {
    runId: "run",
    stepId: "step",
    attemptId,
    todosJson,
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

describe("AgentPlanAgentTodoService.listForRun", () => {
  it("maps rows by attempt, redacts text and leaves out unreadable rows", async () => {
    const entries = JSON.stringify([
      {
        id: "1",
        text: "use password=hunter2 now",
        status: "open",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    const service = new AgentPlanAgentTodoService({
      listForRun: async () => [stored("a", entries), stored("b", "{not json")],
    });
    const lists = await service.listForRun("run");
    expect([...lists.keys()]).toEqual(["a"]);
    const entry = lists.get("a");
    expect(entry?.updatedAt).toBe("2026-01-01T00:00:00Z");
    expect(entry?.todos[0]?.text).toContain("[redacted]");
    expect(entry?.todos[0]?.text).not.toContain("hunter2");
  });
});

function session(
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  const base = readPlanSessionRecord({
    runner: "codex_cli",
    mode: "one_shot",
    instanceId: "instance",
    closeout: "confirmed",
    resultCode: 0,
    requested: {
      runner: "codex_cli",
      connectionId: "connection",
      connectionName: "Codex",
      model: "model",
      unattended: "yolo",
      mcp: true,
    },
    events: [],
  });
  if (!base) throw new Error("Expected a session");
  return { ...base, ...overrides };
}

function step(
  id: string,
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "succeeded",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...overrides,
  };
}

function todoList(attemptId: string): AgentPlanAgentTodoList {
  return { attemptId, todos: [], updatedAt: "2026-01-01T00:00:00Z" };
}

const baseRun: AgentPlanRun = {
  id: "run",
  planId: "plan",
  planName: "Plan",
  planRevision: 1,
  userId: "user",
  startedAt: "2026-01-01T00:00:00Z",
  status: "running",
  stopRequested: false,
  steps: [],
};

describe("withAgentTodos", () => {
  it("returns the run unchanged without lists", () => {
    const run = { ...baseRun, steps: [step("a")] };
    expect(withAgentTodos(run, new Map())).toBe(run);
  });

  it("attaches lists by session attempt, session instance and execution attempt", () => {
    const run: AgentPlanRun = {
      ...baseRun,
      steps: [
        step("a", { session: session({ attemptId: "att-a" }) }),
        step("b", { session: session({}) }),
        step("c", {
          execution: {
            schemaVersion: 1,
            planId: "plan",
            runId: "run",
            stepId: "c",
            attemptId: "att-c",
            planRevision: 1,
            target: { kind: "local" },
            workspace: { id: "w", path: "/w", revision: 1 },
            modelAccess: {
              connectionId: null,
              connectionName: "",
              provider: "p",
              model: "m",
              reasoningEffort: null,
            },
          },
        }),
        step("d"),
        step("e", { session: session({ attemptId: "other" }) }),
      ],
    };
    const lists = new Map([
      ["att-a", todoList("att-a")],
      ["instance:b", todoList("instance:b")],
      ["att-c", todoList("att-c")],
    ]);
    const result = withAgentTodos(run, lists);
    expect(result.steps.map((entry) => entry.agentTodos?.attemptId)).toEqual([
      "att-a",
      "instance:b",
      "att-c",
      undefined,
      undefined,
    ]);
    expect(result.loops).toBeUndefined();
  });

  it("attaches lists to loop members", () => {
    const run: AgentPlanRun = {
      ...baseRun,
      loops: [
        {
          id: "loop",
          name: "Loop",
          status: "running",
          count: null,
          sessionPolicy: "fresh",
          condition: null,
          sessions: [],
          completion: null,
          cleanup: "not_needed",
          startedAt: null,
          endedAt: null,
          error: null,
          iterations: [
            {
              id: "it",
              number: 1,
              status: "running",
              startedAt: "2026-01-01T00:00:00Z",
              endedAt: null,
              condition: { state: "not_evaluated", reason: "disabled" },
              error: null,
              nodes: [step("m", { session: session({ attemptId: "m1" }) })],
            },
          ],
        },
      ],
    };
    const result = withAgentTodos(run, new Map([["m1", todoList("m1")]]));
    expect(
      result.loops?.[0]?.iterations[0]?.nodes[0]?.agentTodos?.attemptId,
    ).toBe("m1");
  });
});
