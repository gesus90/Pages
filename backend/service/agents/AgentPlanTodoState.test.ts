import { describe, expect, it } from "vitest";

import {
  planTodoKey,
  readTodoState,
  retainTodoState,
  withNativeTodoState,
} from "./AgentPlanTodoState";

function loose(value: unknown): never {
  return value as never;
}

function item(id: string, text: string, extra: object = {}): never {
  return loose({ id, text, ticket: null, checked: false, ...extra });
}

function contractOf(todos: readonly unknown[]): never {
  return loose({ todos });
}

describe("planTodoKey", () => {
  it("identifies ticket work by ticket and item", () => {
    const ticket = { id: "t1", itemId: "i1" };
    expect(planTodoKey(item("T1", "x", { ticket }))).toBe('["t1","i1","x"]');
  });

  it("identifies other work by kind, id and text", () => {
    expect(planTodoKey(item("T1", "x"))).toBe('[false,"T1","x"]');
    expect(planTodoKey(item("A1", "x", { agent: true }))).toBe(
      '[true,"A1","x"]',
    );
  });
});

describe("readTodoState", () => {
  it("returns an empty state without stored progress", () => {
    expect(readTodoState(null)).toEqual({
      scope: "",
      contract: null,
      todos: [],
    });
  });

  it("reads a legacy todo array and drops invalid entries", () => {
    const stored = loose({
      todosJson: JSON.stringify([
        { id: "a", status: "open" },
        { id: "b", status: "active" },
        { id: "c", status: "failed" },
        { id: "d", status: "done" },
        { id: "e", status: "unknown" },
        { id: 5, status: "done" },
      ]),
    });
    const state = readTodoState(stored);
    expect(state.scope).toBe("");
    expect(state.todos.map((todo) => todo.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("reads an envelope with scope and tolerates a missing todo list", () => {
    const stored = loose({
      todosJson: JSON.stringify({ scope: "s1", todos: [] }),
    });
    expect(readTodoState(stored).scope).toBe("s1");
    const bare = loose({ todosJson: JSON.stringify({ scope: 3 }) });
    expect(readTodoState(bare)).toMatchObject({ scope: "", todos: [] });
  });
});

describe("retainTodoState", () => {
  it("keeps ids and completion of known work and numbers new work", () => {
    const earlier = loose({
      scope: "",
      contract: contractOf([
        item("T1", "one", { checked: true }),
        item("T4", "two"),
        item("Tx", "bad id"),
        item("T2", "open work"),
        item("A1", "agent", { agent: true }),
      ]),
      todos: [{ id: "T4", status: "done" }],
    });
    const ticket = { id: "t1", itemId: "i1" };
    const result = retainTodoState(
      contractOf([
        item("T1", "one"),
        item("T4", "two"),
        item("T2", "open work"),
        item("N", "fresh"),
        item("N", "linked", { ticket }),
      ]),
      earlier,
    );

    expect(result.todos.map((todo) => [todo.id, todo.checked])).toEqual([
      ["T1", true],
      ["T4", true],
      ["T2", false],
      ["T5", false],
      ["T6", false],
      ["A1", false],
    ]);
  });

  it("numbers work from one when nothing came before", () => {
    const result = retainTodoState(contractOf([item("N", "a")]), {
      scope: "",
      contract: null,
      todos: [],
    });
    expect(result.todos.map((todo) => todo.id)).toEqual(["T1"]);
  });
});

describe("withNativeTodoState", () => {
  it("adds agent todos once and marks them done from any source", () => {
    const base = contractOf([item("T1", "existing")]);
    const first = withNativeTodoState(
      base,
      [
        { text: "plan", status: "open" },
        { text: "plan", status: "open" },
        { text: "existing", status: "open" },
        { text: "finished", status: "done" },
      ] as never,
      new Map(),
    );
    const agents = first.todos.filter((todo) => todo.agent);
    expect(agents).toHaveLength(2);
    expect(agents.map((todo) => todo.checked)).toEqual([false, true]);
    expect(first.todos.some((todo) => todo.id === "T1")).toBe(true);
  });

  it("updates an existing agent todo and keeps it checked", () => {
    const first = withNativeTodoState(
      contractOf([]),
      [{ text: "plan", status: "open" }] as never,
      new Map(),
    );
    const id = first.todos[0]?.id ?? "";
    const viaStatus = withNativeTodoState(
      first,
      [{ text: "plan", status: "open" }] as never,
      new Map([[id, "done"]]),
    );
    expect(viaStatus.todos[0]?.checked).toBe(true);
    const kept = withNativeTodoState(
      viaStatus,
      [{ text: "plan", status: "open" }] as never,
      new Map(),
    );
    expect(kept.todos).toHaveLength(1);
    expect(kept.todos[0]?.checked).toBe(true);
  });
});
