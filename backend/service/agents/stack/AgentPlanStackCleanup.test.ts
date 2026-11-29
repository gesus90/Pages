import { describe, expect, it, vi } from "vitest";

import {
  processedTicketEntries,
  withoutProcessedTicketEntries,
} from "./AgentPlanStackCleanup";

import type { AgentPlan, AgentPlanRun } from "@/definition/AgentPlan";

const processedIds = vi.hoisted(() => ({ ids: new Set<string>() }));

vi.mock("@/definition/AgentPlanStackOutcome", () => ({
  processedPlanStackEntryIds: () => processedIds.ids,
}));

const STACK = {
  id: "stack",
  type: "stack",
  name: "Stack",
  x: 0,
  y: 0,
  entries: [
    { id: "a", type: "task", taskId: "t1" },
    { id: "b", type: "task", taskId: "t2" },
    {
      id: "c",
      type: "parameter",
      name: "p",
      format: "text",
      value: { type: "text", text: "x" },
    },
  ],
};

const PLAN = { nodes: [STACK, { id: "agent", type: "agent" }], edges: [] };
const RUN = {} as unknown as AgentPlanRun;

describe("processedTicketEntries", () => {
  it("lists only processed ticket entries", () => {
    processedIds.ids = new Set(["a", "c"]);

    expect(
      processedTicketEntries(PLAN as unknown as AgentPlan, RUN),
    ).toStrictEqual([{ stackId: "stack", entryId: "a", taskId: "t1" }]);
  });
});

describe("withoutProcessedTicketEntries", () => {
  const processed = [{ stackId: "stack", entryId: "a", taskId: "t1" }];

  it("removes a matching entry and keeps the rest of the plan", () => {
    const stored = JSON.stringify({ name: "p", nodes: [STACK] });

    const result = withoutProcessedTicketEntries(stored, processed);

    expect(JSON.parse(result ?? "")).toMatchObject({
      name: "p",
      nodes: [{ entries: [{ id: "b" }, { id: "c" }] }],
    });
  });

  it("returns null when the ticket of the entry changed", () => {
    const stored = JSON.stringify({ nodes: [STACK] });

    expect(
      withoutProcessedTicketEntries(stored, [
        { stackId: "stack", entryId: "a", taskId: "other" },
      ]),
    ).toBeNull();
  });

  it("returns null for the wrong stack, non-stack nodes and bad entries", () => {
    const stored = JSON.stringify({
      nodes: [
        { id: "x", type: "agent" },
        { id: "stack", type: "stack", entries: "none" },
        { id: "stack", type: "stack", entries: [null, 5] },
      ],
    });

    expect(withoutProcessedTicketEntries(stored, processed)).toBeNull();
  });

  it("treats a plan without nodes as unchanged", () => {
    expect(withoutProcessedTicketEntries("{}", processed)).toBeNull();
  });
});
