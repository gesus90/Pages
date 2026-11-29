import { describe, expect, it } from "vitest";

import { AgentRuntimeSupervisor } from "./AgentRuntimeSupervisor";

describe("AgentRuntimeSupervisor", () => {
  it("lists the activity of the leases that pin a tool", () => {
    const supervisor = new AgentRuntimeSupervisor();
    supervisor.reserve("one", ["codex", "node"]);
    supervisor.reserve("two", ["claude"]);
    expect(supervisor.activities("codex")).toEqual([
      { instanceId: "one", processId: null, sessionId: null },
    ]);
    expect(supervisor.activities("claude")).toHaveLength(1);
    expect(supervisor.activities("python")).toEqual([]);
  });

  it("refuses a duplicate lease", () => {
    const supervisor = new AgentRuntimeSupervisor();
    supervisor.reserve("one", ["codex"]);
    expect(() => {
      supervisor.reserve("one", ["codex"]);
    }).toThrow("Duplicate tool runtime lease");
  });

  it("records process and session milestones of a known lease only", () => {
    const supervisor = new AgentRuntimeSupervisor();
    supervisor.reserve("one", ["codex"]);
    supervisor.identify("one", { processId: 42 });
    supervisor.identify("one", { sessionId: "session" });
    supervisor.identify("unknown", { processId: 1 });
    expect(supervisor.activities("codex")).toEqual([
      { instanceId: "one", processId: 42, sessionId: "session" },
    ]);
    expect(supervisor.activities("node")).toEqual([]);
  });

  it("forgets a released lease", () => {
    const supervisor = new AgentRuntimeSupervisor();
    supervisor.reserve("one", ["codex"]);
    supervisor.release("one");
    supervisor.release("one");
    expect(supervisor.activities("codex")).toEqual([]);
    expect(() => {
      supervisor.reserve("one", ["codex"]);
    }).not.toThrow();
  });
});
