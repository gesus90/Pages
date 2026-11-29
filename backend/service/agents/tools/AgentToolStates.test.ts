import { describe, expect, it, vi } from "vitest";

import { AgentToolStates, UNCHECKED_TOOL_STATE } from "./AgentToolStates";

import type { AgentToolState } from "./AgentToolStates";

function state(
  status: AgentToolState["health"]["status"],
  checkedAt: string | null,
): AgentToolState {
  return {
    location: null,
    health: { status, diagnostic: "ready", version: "1.0.0" },
    dependency: null,
    checkedAt,
  };
}

describe("AgentToolStates", () => {
  it("has no state before the first check", () => {
    const states = new AgentToolStates();
    expect(states.get("codex")).toBeUndefined();
    expect(states.lastSuccessfulCheck("codex")).toBeNull();
    expect(UNCHECKED_TOOL_STATE.health.diagnostic).toBe("not_checked");
  });

  it("replaces the state and remembers only ready checks", () => {
    const states = new AgentToolStates();
    states.set("codex", state("ready", "2026-01-01T00:00:00.000Z"));
    states.set(
      "codex",
      state("missing_dependency", "2026-01-02T00:00:00.000Z"),
    );
    expect(states.get("codex")?.health.status).toBe("missing_dependency");
    expect(states.lastSuccessfulCheck("codex")).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });

  it("ignores a ready state without a check time", () => {
    const states = new AgentToolStates();
    states.set("codex", state("ready", null));
    expect(states.lastSuccessfulCheck("codex")).toBeNull();
  });

  it("notifies the listener of every change", () => {
    const listener = vi.fn();
    const states = new AgentToolStates(listener);
    const next = state("ready", "2026-01-01T00:00:00.000Z");
    states.set("node", next);
    expect(listener).toHaveBeenCalledWith("node", next);
  });
});
