import { describe, expect, it } from "vitest";

import {
  hiddenContentFields,
  hideRunContent,
  hideStepContent,
  RUN_CONTENT_FIELDS,
} from "./RunRedaction";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

function step(overrides: object = {}): AgentPlanStepResult {
  return {
    id: "s1",
    name: "Secret ticket title",
    status: "done",
    output: "text",
    report: "report",
    progress: "p",
    verdict: "v",
    stack: "st",
    resourceAccess: "ra",
    assetFailure: "af",
    jumpOutputs: {},
    returned: "r",
    ...overrides,
  } as unknown as AgentPlanStepResult;
}

describe("hideStepContent", () => {
  it("removes content and keeps status", () => {
    const hidden = hideStepContent(step());

    expect(hidden).toMatchObject({
      id: "s1",
      name: "Secret ticket title",
      status: "done",
      output: null,
      isDisplayFiltered: true,
    });
    for (const key of ["report", "progress", "verdict", "stack", "returned"])
      expect(hidden).not.toHaveProperty(key);
  });

  it("names a ticket step after its identifier", () => {
    expect(hideStepContent(step(), new Set(["s1"])).name).toBe("s1");
  });

  it("empties session, script and history", () => {
    const hidden = hideStepContent(
      step({
        session: {
          activity: "a",
          events: [1],
          contract: "c",
          acceptance: "x",
          attemptId: "at",
        },
        script: { stdout: "o", stderr: "e", attemptId: "sc" },
        history: [{ output: "o", verdict: "v", n: 1 }],
      }),
    ) as unknown as Record<string, Record<string, unknown>>;

    expect(hidden.session).toEqual({
      attemptId: "at",
      events: [],
      contract: null,
      acceptance: null,
    });
    expect(hidden.script).toEqual({
      attemptId: "sc",
      stdout: null,
      stderr: "",
    });
    expect(hidden.history).toEqual([{ output: null, n: 1 }]);
  });
});

describe("hideRunContent", () => {
  it("hides steps and loop members and drops stacks and the invocation", () => {
    const run = {
      id: "r",
      stacks: [1],
      invocation: { runId: "x" },
      steps: [step()],
      loops: [
        { id: "l", iterations: [{ number: 1, nodes: [step({ id: "n" })] }] },
      ],
    } as unknown as AgentPlanRun;

    const hidden = hideRunContent(run, new Set(["n"])) as unknown as {
      steps: { output: unknown }[];
      loops: { iterations: { nodes: { name: string }[] }[] }[];
    };

    expect(hidden).not.toHaveProperty("stacks");
    expect(hidden).not.toHaveProperty("invocation");
    expect(hidden.steps[0]?.output).toBeNull();
    expect(hidden.loops[0]?.iterations[0]?.nodes[0]?.name).toBe("n");
  });

  it("works for a run without loops", () => {
    const hidden = hideRunContent({
      id: "r",
      steps: [],
    } as unknown as AgentPlanRun);

    expect(hidden).not.toHaveProperty("loops");
  });
});

describe("hiddenContentFields", () => {
  it("adds the step names when tickets hide them", () => {
    expect(hiddenContentFields(new Set())).toBe(RUN_CONTENT_FIELDS);
    expect(hiddenContentFields(new Set(["s"]))).toEqual([
      ...RUN_CONTENT_FIELDS,
      "steps.name",
    ]);
  });
});
