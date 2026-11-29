import { describe, expect, it } from "vitest";

import { checkLoopWhile } from "./AgentPlanLoopWhile";
import {
  frozenLoop,
  iterationOf,
  loopRecord,
  nodeResult,
  planNode,
} from "./AgentPlanLoopTestFixture";

const parameter = (text: string): ReturnType<typeof planNode> =>
  planNode({ id: "p", type: "parameter", value: { type: "text", text } });

const plan = (text: string): { nodes: ReturnType<typeof planNode>[] } => ({
  nodes: [parameter(text)],
});

const whileLoop = frozenLoop({
  mode: "while",
  bindings: { while: { kind: "source", nodeId: "p" } },
  while: { sourceNodeId: "m", outputPath: "$.go" },
});

describe("checkLoopWhile", () => {
  it("fails once the limit is passed", () => {
    const iterations = Array.from({ length: 999 }, (_, index) =>
      iterationOf(index + 1, []),
    );
    expect(
      checkLoopWhile(whileLoop, plan("true"), loopRecord({ iterations })),
    ).toEqual({ error: "plan_loop_while_limit" });
  });

  it("reads the bound parameter before the first iteration", () => {
    const verdict = checkLoopWhile(whileLoop, plan(" false "), loopRecord());
    expect(verdict).toMatchObject({
      check: { before: 1, source: "parameter", value: false },
    });
  });

  it("fails for a parameter that is no boolean or missing", () => {
    expect(checkLoopWhile(whileLoop, plan("maybe"), loopRecord())).toEqual({
      error: "plan_loop_while_invalid",
    });
    expect(
      checkLoopWhile(frozenLoop({ mode: "while" }), plan("true"), loopRecord()),
    ).toEqual({ error: "plan_loop_while_invalid" });
  });

  it("reads the parameter again when no member is named", () => {
    const loop = frozenLoop({
      mode: "while",
      bindings: { while: { kind: "source", nodeId: "p" } },
    });
    const record = loopRecord({ iterations: [iterationOf(1, [])] });
    expect(checkLoopWhile(loop, plan("true"), record)).toMatchObject({
      check: { before: 2, source: "parameter", value: true },
    });
  });

  it("reads the member result of the iteration that just completed", () => {
    const record = loopRecord({
      iterations: [
        iterationOf(1, [nodeResult({ id: "m", output: '{"go":true}' })]),
      ],
    });
    expect(checkLoopWhile(whileLoop, plan("true"), record)).toMatchObject({
      check: { before: 2, source: "member", value: true },
    });
  });

  it("fails when the member did not succeed or its result is unreadable", () => {
    const failed = loopRecord({
      iterations: [iterationOf(1, [nodeResult({ id: "m", status: "failed" })])],
    });
    expect(checkLoopWhile(whileLoop, plan("true"), failed)).toEqual({
      error: "plan_loop_while_invalid",
    });
    const absent = loopRecord({ iterations: [iterationOf(1, [])] });
    expect(checkLoopWhile(whileLoop, plan("true"), absent)).toEqual({
      error: "plan_loop_while_invalid",
    });
    const wrongType = loopRecord({
      iterations: [
        iterationOf(1, [nodeResult({ id: "m", output: '{"go":1}' })]),
      ],
    });
    expect(checkLoopWhile(whileLoop, plan("true"), wrongType)).toEqual({
      error: "plan_loop_while_type",
    });
  });

  it("fails for a member check when the loop lost its while settings", () => {
    const loop = { ...whileLoop, while: { sourceNodeId: "", outputPath: "" } };
    const record = loopRecord({ iterations: [iterationOf(1, [])] });
    // An empty source name reads the bound boolean again, never a member.
    expect(checkLoopWhile(loop, plan("true"), record)).toMatchObject({
      check: { source: "parameter" },
    });
  });
});
