import { describe, expect, it } from "vitest";

import {
  nativePlanProgressInstructions,
  nativeProgressInstructions,
  workListLines,
} from "./AgentPlanProgressInstructions";

describe("workListLines", () => {
  const target = {
    tool: "the tool",
    failure: "Mark it failed.",
    ticketCount: 0,
  };

  it("derives the steps from the instruction without tickets", () => {
    const lines = workListLines(target);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("the tool");
    expect(lines[1]).toContain("Derive the steps from the instruction");
    expect(lines[3]).toContain("Mark it failed.");
  });

  it("builds the list from one ticket", () => {
    const [, ticketLine] = workListLines({ ...target, ticketCount: 1 });
    expect(ticketLine).toContain("Read the ticket first");
    expect(ticketLine).not.toContain("Several tickets");
  });

  it("asks for ticket keys when several tickets are bound", () => {
    const [, ticketLine] = workListLines({ ...target, ticketCount: 2 });
    expect(ticketLine).toContain("Several tickets are bound");
  });
});

describe("nativeProgressInstructions", () => {
  it("gives nothing to a provider without a native ACP runner", () => {
    expect(
      nativeProgressInstructions({ provider: "anthropic", isReadOnly: false }),
    ).toEqual({ workList: [], progress: [] });
  });

  it("gives nothing to Antigravity", () => {
    expect(
      nativeProgressInstructions({
        provider: "antigravity",
        isReadOnly: false,
      }),
    ).toEqual({ workList: [], progress: [] });
  });

  it("gives nothing to a read-only runner without a task list", () => {
    expect(
      nativeProgressInstructions({ provider: "claude_code", isReadOnly: true }),
    ).toEqual({ workList: [], progress: [] });
  });

  it("keeps the task list of Codex and OpenCode when read-only", () => {
    for (const provider of ["codex_cli", "opencode", "openrouter"] as const) {
      const { workList, progress } = nativeProgressInstructions({
        provider,
        isReadOnly: true,
      });
      expect(workList).toHaveLength(4);
      expect(progress).toHaveLength(2);
    }
  });

  it("counts the bound tickets of a writing runner", () => {
    const { workList } = nativeProgressInstructions({
      provider: "claude_code",
      isReadOnly: false,
      ticketCount: 2,
    });
    expect(workList[1]).toContain("Several tickets are bound");
  });
});

describe("nativePlanProgressInstructions", () => {
  it("joins the work list and the progress rules", () => {
    expect(
      nativePlanProgressInstructions({
        provider: "codex_cli",
        isReadOnly: false,
      }),
    ).toHaveLength(6);
  });
});
