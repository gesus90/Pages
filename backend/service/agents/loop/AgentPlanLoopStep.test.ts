import { describe, expect, it } from "vitest";

import {
  loopRunView,
  loopScriptInput,
  loopStepInput,
} from "./AgentPlanLoopStep";
import { iterationOf, nodeResult } from "./AgentPlanLoopTestFixture";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanStepSnapshot } from "../AgentPlanSnapshot";
import type { AgentPlanScriptSnapshot } from "../AgentPlanScriptPreparation";

const bindings = {
  literal: { kind: "literal", value: null },
  earlier: { kind: "previous", stepId: "a" },
} as const;

function stepSnapshot(): AgentPlanStepSnapshot {
  return {
    step: { id: "m", bindings },
    prepared: { parameters: { values: { earlier: "x", literal: "y" } } },
  } as unknown as AgentPlanStepSnapshot;
}

function scriptSnapshot(): AgentPlanScriptSnapshot {
  return { step: { id: "m", bindings } } as unknown as AgentPlanScriptSnapshot;
}

const current = [nodeResult({ id: "c" })];

describe("loopStepInput", () => {
  it("drops a previous binding and its default value without an earlier result", () => {
    for (const previous of [
      undefined,
      iterationOf(1, []),
      iterationOf(1, [nodeResult({ id: "a", status: "failed", output: "t" })]),
      iterationOf(1, [nodeResult({ id: "a", output: null })]),
    ]) {
      const input = loopStepInput(stepSnapshot(), current, previous);
      expect(input.carried).toEqual([]);
      expect(input.results).toEqual(current);
      expect(input.step.step.bindings).toEqual({ literal: bindings.literal });
      expect(input.step.prepared.parameters.values).toEqual({ literal: "y" });
    }
  });

  it("turns a previous binding into a result binding to the single earlier result", () => {
    const previous = iterationOf(1, [
      nodeResult({ id: "a", name: "Agent", output: "out" }),
    ]);
    const input = loopStepInput(stepSnapshot(), current, previous);
    expect(input.carried).toEqual(["earlier"]);
    expect(input.step.step.bindings.earlier).toEqual({
      kind: "result",
      stepId: "previous:a",
    });
    expect(input.results).toEqual([
      ...current,
      nodeResult({ id: "previous:a", name: "Agent", output: "out" }),
    ]);
    expect(input.step.prepared.parameters.values).toEqual({
      earlier: "x",
      literal: "y",
    });
  });
});

describe("loopScriptInput", () => {
  it("leaves the input empty without a succeeded earlier result", () => {
    for (const previous of [
      undefined,
      iterationOf(1, [nodeResult({ id: "a", status: "failed", output: "t" })]),
      iterationOf(1, [nodeResult({ id: "a", output: null })]),
    ]) {
      const input = loopScriptInput(scriptSnapshot(), current, previous);
      expect(input.results).toEqual(current);
      expect(input.script.step.bindings).toEqual({ literal: bindings.literal });
    }
  });

  it("binds the single earlier result", () => {
    const previous = iterationOf(1, [nodeResult({ id: "a", output: "out" })]);
    const input = loopScriptInput(scriptSnapshot(), current, previous);
    expect(input.script.step.bindings.earlier).toEqual({
      kind: "result",
      stepId: "previous:a",
    });
    expect(input.results).toHaveLength(2);
  });
});

describe("loopRunView", () => {
  it("shows the run with this iteration's results as its steps", () => {
    const run = { id: "r", steps: [] } as unknown as AgentPlanRun;
    expect(loopRunView(run, current)).toEqual({ id: "r", steps: current });
  });
});
