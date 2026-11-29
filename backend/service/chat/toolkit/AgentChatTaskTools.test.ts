import { expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentChatTaskError } from "@/backend/error/AgentChatTaskError";

import {
  AGENT_TASK_CREATE_TOOL,
  AGENT_TASK_DELETE_TOOL,
  AGENT_TASK_LIST_TOOL,
  AGENT_TASK_UPDATE_TOOL,
  AGENT_TASK_WRITE_TOOLS,
  registerAgentChatTaskTools,
} from "./AgentChatTaskTools";

import type { AgentChatTaskToolParts } from "./AgentChatTaskTools";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { AgentChatTasks } from "@/definition/AgentChatTask";
import type { AgentToolGroupMode } from "@/definition/AgentToolGroups";
import type { PicaToolOutcome } from "../PicaToolSchemas";

interface Registered {
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<PicaToolOutcome>;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({
  signal: new AbortController().signal,
});

const receipt = {
  when: "Morgen, 9:00 Uhr",
  task: {
    id: "t1",
    kind: "reminder",
    request: "r",
    instruction: "i",
    isActive: true,
    nextRunAt: "2026-01-01T09:00:00Z",
    requesterName: "Ann",
  },
};

interface Fixture {
  readonly tasks: {
    readonly create: Mock;
    readonly list: Mock;
    readonly update: Mock;
    readonly remove: Mock;
  };
  readonly tools: Map<string, Registered>;
  readonly run: (id: string, input: unknown) => Promise<PicaToolOutcome>;
}

function setup(
  mode: AgentToolGroupMode,
  overrides: {
    readonly isAdmitted?: boolean;
    readonly approval?: PicaToolOutcome | null;
  } = {},
): Fixture {
  const tools = new Map<string, Registered>();
  const registry = doubleOf<RuntimeToolRegistry>({
    register: (definition: Registered & { id: string }) =>
      tools.set(definition.id, definition),
  });
  const tasks = {
    create: vi.fn(async () => receipt),
    list: vi.fn(async () => [receipt]),
    update: vi.fn(async () => receipt),
    remove: vi.fn(async () => undefined),
  };
  const parts: AgentChatTaskToolParts = {
    tasks: doubleOf<AgentChatTasks>(tasks),
    mode,
    admit: vi.fn(async () => overrides.isAdmitted ?? true),
    requireApproval: vi.fn(() => overrides.approval ?? null),
  };
  registerAgentChatTaskTools(registry, parts);
  const run = (id: string, input: unknown): Promise<PicaToolOutcome> => {
    const found = tools.get(id);
    if (!found) throw new Error(`missing ${id}`);
    return found.execute(input, context);
  };
  return { tasks, tools, run };
}

const schedule = { type: "once", at: "2026-01-01T09:00" };

it("lists the write tools", () => {
  expect(AGENT_TASK_WRITE_TOOLS).toEqual([
    AGENT_TASK_CREATE_TOOL,
    AGENT_TASK_UPDATE_TOOL,
    AGENT_TASK_DELETE_TOOL,
  ]);
});

it("registers nothing when the group is off", () => {
  expect(setup("off").tools.size).toBe(0);
});

it("registers only the list in read mode and lists the tasks", async () => {
  const { tools, run } = setup("read");
  expect([...tools.keys()]).toEqual([AGENT_TASK_LIST_TOOL]);
  const outcome = await run(AGENT_TASK_LIST_TOOL, {});
  expect(JSON.parse(outcome.result ?? "")).toEqual({
    tasks: [
      {
        taskId: "t1",
        kind: "reminder",
        request: "r",
        instruction: "i",
        when: "Morgen, 9:00 Uhr",
        isActive: true,
        nextRunAt: "2026-01-01T09:00:00Z",
        requestedBy: "Ann",
      },
    ],
  });
});

it("plans a task with the request as default instruction", async () => {
  const { tasks, run } = setup("full");
  const outcome = await run(AGENT_TASK_CREATE_TOOL, {
    kind: "reminder",
    request: "r",
    schedule,
  });
  expect(tasks.create).toHaveBeenCalledWith({
    kind: "reminder",
    request: "r",
    instruction: "r",
    schedule,
  });
  expect(outcome.ok).toBe(true);
  await run(AGENT_TASK_CREATE_TOOL, {
    kind: "task",
    request: "r",
    instruction: "do",
    schedule,
  });
  expect(tasks.create).toHaveBeenLastCalledWith(
    expect.objectContaining({ instruction: "do" }),
  );
});

it("updates with and without schedule and activity", async () => {
  const { tasks, run } = setup("full");
  await run(AGENT_TASK_UPDATE_TOOL, { taskId: "t1", request: "n" });
  expect(tasks.update).toHaveBeenLastCalledWith("t1", { request: "n" });
  await run(AGENT_TASK_UPDATE_TOOL, {
    taskId: "t1",
    schedule,
    active: false,
  });
  expect(tasks.update).toHaveBeenLastCalledWith("t1", {
    schedule,
    isActive: false,
  });
});

it("deletes after approval and returns the prompt before", async () => {
  const prompt: PicaToolOutcome = {
    ok: false,
    result: null,
    error: "CONFIRMATION_REQUIRED",
  };
  const held = setup("full", { approval: prompt });
  await expect(deleteTask(held, { taskId: "t1" })).resolves.toBe(prompt);
  expect(held.tasks.remove).not.toHaveBeenCalled();
  const open = setup("full");
  await expect(deleteTask(open, { taskId: "t1" })).resolves.toMatchObject({
    ok: true,
  });
  expect(open.tasks.remove).toHaveBeenCalledWith("t1");
});

function deleteTask(
  fixture: Fixture,
  input: unknown,
): Promise<PicaToolOutcome> {
  return fixture.run(AGENT_TASK_DELETE_TOOL, input);
}

it("refuses beyond the step budget", async () => {
  const { run: call } = setup("full", { isAdmitted: false });
  await expect(call(AGENT_TASK_LIST_TOOL, {})).resolves.toEqual({
    ok: false,
    result: null,
    error: "STEP_LIMIT",
  });
});

it.each([
  ["not_found", "NOT_FOUND", false],
  ["forbidden", "FORBIDDEN", true],
  ["limit_reached", "LIMIT_REACHED", true],
  ["time_in_past", "TIME_IN_PAST", true],
  ["invalid", "INVALID_REQUEST", false],
  ["run_active", "RUN_ACTIVE", false],
] as const)("maps %s to %s", async (code, error, hasReason) => {
  const { tasks, run: call } = setup("full");
  tasks.list.mockRejectedValue(new AgentChatTaskError(code));
  const outcome = await call(AGENT_TASK_LIST_TOOL, {});
  expect(outcome.error).toBe(error);
  expect(outcome.result !== null).toBe(hasReason);
});

it("rethrows an unexpected error", async () => {
  const { tasks, run: call } = setup("full");
  tasks.list.mockRejectedValue(new Error("boom"));
  await expect(call(AGENT_TASK_LIST_TOOL, {})).rejects.toThrow("boom");
});
