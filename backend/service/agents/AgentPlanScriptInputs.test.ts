import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { scriptInputJson } from "./AgentPlanScriptInputs";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanScriptSnapshot } from "./AgentPlanScriptPreparation";

vi.mock("@/definition/AgentPlanScript", () => ({
  PLAN_SCRIPT_BYTES: { input: 40 },
}));
vi.mock("./invocation/AgentPlanPortText", () => ({
  portText: vi.fn(() => "from port"),
}));

function scriptOf(
  names: readonly string[],
  bindings: object,
  inputs: Record<string, string>,
): AgentPlanScriptSnapshot {
  return {
    step: { inputs: names.map((name) => ({ name })), bindings },
    inputs,
  } as unknown as AgentPlanScriptSnapshot;
}

function runOf(
  steps: readonly { id: string; status: string; output?: string | null }[],
): AgentPlanRun {
  return { steps } as unknown as AgentPlanRun;
}

describe("scriptInputJson", () => {
  it("serializes explicit values and empty text for missing inputs", () => {
    const script = scriptOf(["a", "b"], {}, { a: "x" });
    expect(scriptInputJson(runOf([]), script)).toBe('{"a":"x","b":""}');
  });

  it("takes the output of a succeeded result binding", () => {
    const script = scriptOf(
      ["a", "b", "c"],
      {
        a: { kind: "result", stepId: "s1" },
        b: { kind: "result", stepId: "s2" },
        c: { kind: "result", stepId: "s3" },
      },
      {},
    );
    const run = runOf([
      { id: "s1", status: "succeeded", output: "out" },
      { id: "s2", status: "failed", output: "no" },
      { id: "s3", status: "succeeded", output: null },
    ]);
    expect(scriptInputJson(run, script)).toBe('{"a":"out","b":"","c":""}');
  });

  it("takes the text of a port binding", () => {
    const script = scriptOf(["a"], { a: { kind: "port" } }, {});
    expect(scriptInputJson(runOf([]), script)).toBe('{"a":"from port"}');
  });

  it("refuses an oversized input", () => {
    const script = scriptOf(["a"], {}, { a: "x".repeat(60) });
    expect(() => scriptInputJson(runOf([]), script)).toThrow(AgentError);
  });
});
