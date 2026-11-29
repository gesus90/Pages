import { describe, expect, it } from "vitest";

import { recoveredPlanBranching } from "./AgentPlanRecoveredBranching";
import { runOf, savedPlan, stepResult } from "./AgentPlanRecoveryTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";

const EVENT_EDGE = {
  from: "source",
  to: "target",
  fromPort: "value-out",
  toPort: "event-in",
};
const FLOW_EDGE = {
  from: "source",
  to: "target",
  fromPort: "flow-out",
  toPort: "flow-in",
};

interface StoredState {
  readonly queued: readonly string[];
  readonly prompts: readonly (readonly [string, string])[];
}

function recovered(
  steps: readonly AgentPlanStepResult[],
  stored: unknown = null,
  edges = [EVENT_EDGE],
): StoredState {
  const state = recoveredPlanBranching(
    runOf({ steps }),
    savedPlan({ edges }),
    stored,
  );
  return JSON.parse(JSON.stringify(state));
}

function triggered(
  sources: readonly { stepId: string; activation: number }[],
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return stepResult({
    id: "target",
    status: "failed",
    trigger: { kind: "event", sources, promptLength: 0 },
    ...overrides,
  });
}

describe("recoveredPlanBranching queue", () => {
  it("queues the result of a succeeded event source with its activation", () => {
    const plain = stepResult({ id: "source", status: "succeeded" });
    const second = stepResult({
      id: "source",
      status: "succeeded",
      activation: 2,
    });

    expect(recovered([plain]).queued).toEqual(["source#1>target"]);
    expect(recovered([second]).queued).toEqual(["source#2>target"]);
  });

  it("ignores edges that are no event, missing sources and unfinished sources", () => {
    const unfinished = stepResult({ id: "source", status: "running" });
    const succeeded = stepResult({ id: "source", status: "succeeded" });

    expect(recovered([succeeded], null, [FLOW_EDGE]).queued).toEqual([]);
    expect(recovered([]).queued).toEqual([]);
    expect(recovered([unfinished]).queued).toEqual([]);
  });

  it("keeps what the stored state had already queued", () => {
    const stored = {
      pending: [],
      queued: ["old#1>target"],
      consumed: [],
      prompts: [["target", "kept prompt"]],
    };
    const source = stepResult({ id: "source", status: "succeeded" });

    const state = recovered([source], stored);

    expect(state.queued).toEqual(["old#1>target", "source#1>target"]);
    expect(state.prompts).toEqual([["target", "kept prompt"]]);
  });
});

describe("recoveredPlanBranching prompts", () => {
  it("restores the prompt from the current output of the source", () => {
    const source = stepResult({
      id: "source",
      name: "Source name",
      status: "succeeded",
      activation: 1,
      output: "Result text",
    });
    const target = triggered([{ stepId: "source", activation: 1 }]);

    expect(recovered([source, target]).prompts).toEqual([
      ["target", '### New information from "Source name"\n\nResult text'],
    ]);
  });

  it("falls back to the history of the source for an earlier activation", () => {
    const source = stepResult({
      id: "source",
      name: "Source",
      status: "succeeded",
      activation: 2,
      output: "newer",
      history: [
        {
          activation: 1,
          status: "succeeded",
          output: "older",
          error: null,
          startedAt: null,
          endedAt: null,
        },
      ],
    });
    const target = triggered([
      { stepId: "source", activation: 1 },
      { stepId: "source", activation: 3 },
    ]);

    expect(recovered([source, target]).prompts[0]?.[1]).toBe(
      '### New information from "Source"\n\nolder\n\n### New information from "Source"\n\n',
    );
  });

  it("names a vanished source by its id", () => {
    const target = triggered([{ stepId: "gone", activation: 1 }]);

    expect(recovered([target]).prompts).toEqual([
      ["target", '### New information from "gone"\n\n'],
    ]);
  });

  it("skips steps that need no prompt", () => {
    const untriggered = stepResult({ id: "plain", status: "failed" });
    const succeeded = triggered([], { id: "done", status: "succeeded" });
    const stored = {
      pending: [],
      queued: [],
      consumed: [],
      prompts: [["has-prompt", "existing"]],
    };
    const existing = triggered([], { id: "has-prompt" });

    expect(
      recovered([untriggered, succeeded, existing], stored).prompts,
    ).toEqual([["has-prompt", "existing"]]);
  });
});
