import { describe, expect, it } from "vitest";

import {
  evaluateLoopCondition,
  extractLoopJson,
  LOOP_RESULT_MARKER,
  readLoopBoolean,
} from "./AgentPlanLoopCondition";
import { frozenLoop } from "./AgentPlanLoopTestFixture";

import type { AgentPlanLoopValue } from "@/definition/AgentPlanLoop";

function marked(json: string): string {
  return `text\n\`\`\`${LOOP_RESULT_MARKER}\n${json}\n\`\`\`\nmore`;
}

function conditionLoop(
  expected: AgentPlanLoopValue,
  outputPath = "$.end",
  isEnabled = true,
): ReturnType<typeof frozenLoop> {
  return frozenLoop({
    condition: {
      isEnabled,
      sourceNodeId: "a",
      outputPath,
      operator: "equals",
      expected,
    },
  });
}

describe("extractLoopJson", () => {
  it("reports missing output for null, blank and non-JSON text", () => {
    expect(extractLoopJson(null)).toEqual({
      failure: "plan_loop_output_missing",
    });
    expect(extractLoopJson("  \n")).toEqual({
      failure: "plan_loop_output_missing",
    });
    expect(extractLoopJson("prose")).toEqual({
      failure: "plan_loop_output_missing",
    });
  });

  it("reads a whole-answer JSON value", () => {
    expect(extractLoopJson(' {"a":1} ')).toEqual({ value: { a: 1 } });
  });

  it("reads exactly one marked block and ignores the surrounding text", () => {
    expect(extractLoopJson(marked('{"end":true}'))).toEqual({
      value: { end: true },
    });
  });

  it("rejects several marked blocks and invalid block JSON", () => {
    const block = marked("1");
    expect(extractLoopJson(`${block}\n${block}`)).toEqual({
      failure: "plan_loop_output_ambiguous",
    });
    expect(extractLoopJson(marked("{nope"))).toEqual({
      failure: "plan_loop_output_invalid",
    });
  });
});

const outputs = (text: string | null): Map<string, string | null> =>
  new Map([["a", text]]);

describe("evaluateLoopCondition", () => {
  it("does not evaluate an expected loop or an inactive condition", () => {
    const expected: AgentPlanLoopValue = { type: "boolean", value: true };
    expect(
      evaluateLoopCondition(
        { ...conditionLoop(expected), countMode: "expected" },
        outputs("{}"),
      ),
    ).toEqual({ state: "not_evaluated", reason: "expected" });
    expect(evaluateLoopCondition(frozenLoop(), outputs("{}"))).toEqual({
      state: "not_evaluated",
      reason: "disabled",
    });
    expect(
      evaluateLoopCondition(
        conditionLoop(expected, "$.end", false),
        outputs("{}"),
      ),
    ).toEqual({ state: "not_evaluated", reason: "disabled" });
  });

  it("fails for a missing source, a bad path and unreadable output", () => {
    const expected: AgentPlanLoopValue = { type: "boolean", value: true };
    expect(evaluateLoopCondition(conditionLoop(expected), new Map())).toEqual({
      state: "failed",
      code: "plan_loop_condition_source",
    });
    expect(
      evaluateLoopCondition(conditionLoop(expected, "end"), outputs("{}")),
    ).toEqual({ state: "failed", code: "plan_loop_condition_path" });
    expect(
      evaluateLoopCondition(conditionLoop(expected), outputs(null)),
    ).toEqual({ state: "failed", code: "plan_loop_output_missing" });
  });

  it("fails for a missing field in each kind of container", () => {
    const expected: AgentPlanLoopValue = { type: "boolean", value: true };
    const cases: [string, string][] = [
      ["$.end", "{}"],
      ["$.end", "[1]"],
      ["$.end", "5"],
      ["$.list[3]", '{"list":[1]}'],
      ["$.list[0]", '{"list":{}}'],
    ];
    for (const [path, json] of cases)
      expect(
        evaluateLoopCondition(conditionLoop(expected, path), outputs(json)),
      ).toEqual({ state: "failed", code: "plan_loop_condition_field" });
  });

  it("finds a value inside an array", () => {
    const expected: AgentPlanLoopValue = { type: "boolean", value: true };
    expect(
      evaluateLoopCondition(
        conditionLoop(expected, "$.list[1].done"),
        outputs('{"list":[{},{"done":true}]}'),
      ),
    ).toMatchObject({ state: "evaluated", isMet: true });
  });
});

describe("evaluateLoopCondition values", () => {
  it("fails for a found value of another or unsupported type", () => {
    const expected: AgentPlanLoopValue = { type: "boolean", value: true };
    expect(
      evaluateLoopCondition(conditionLoop(expected), outputs('{"end":"true"}')),
    ).toEqual({ state: "failed", code: "plan_loop_condition_type" });
    expect(
      evaluateLoopCondition(conditionLoop(expected), outputs('{"end":1e999}')),
    ).toEqual({ state: "failed", code: "plan_loop_condition_type" });
    for (const json of ['{"end":[]}', '{"end":{}}'])
      expect(
        evaluateLoopCondition(conditionLoop(expected), outputs(json)),
      ).toEqual({ state: "failed", code: "plan_loop_condition_type" });
  });

  it("describes every found type and compares typed values", () => {
    const run = (
      expected: AgentPlanLoopValue,
      json: string,
    ): ReturnType<typeof evaluateLoopCondition> =>
      evaluateLoopCondition(conditionLoop(expected), outputs(json));
    expect(run({ type: "boolean", value: true }, '{"end":true}')).toEqual({
      state: "evaluated",
      isMet: true,
      found: { type: "boolean", value: true },
    });
    expect(run({ type: "number", value: 2 }, '{"end":3}')).toMatchObject({
      isMet: false,
      found: { type: "number", value: 3 },
    });
    expect(run({ type: "string", value: "x" }, '{"end":"x"}')).toMatchObject({
      isMet: true,
    });
    expect(run({ type: "null" }, '{"end":null}')).toEqual({
      state: "evaluated",
      isMet: true,
      found: { type: "null" },
    });
    expect(run({ type: "null" }, '{"end":"x"}')).toMatchObject({
      code: "plan_loop_condition_type",
    });
    expect(run({ type: "string", value: "x" }, '{"end":null}')).toMatchObject({
      code: "plan_loop_condition_type",
    });
  });
});

describe("readLoopBoolean", () => {
  it("reads a boolean at the path", () => {
    expect(readLoopBoolean('{"continue":false}', "$.continue")).toEqual({
      value: false,
    });
  });

  it("reports each way there is no boolean", () => {
    expect(readLoopBoolean("{}", "bad")).toEqual({
      failure: "plan_loop_while_invalid",
    });
    expect(readLoopBoolean(null, "$.continue")).toEqual({
      failure: "plan_loop_output_missing",
    });
    expect(readLoopBoolean("{}", "$.continue")).toEqual({
      failure: "plan_loop_condition_field",
    });
    expect(readLoopBoolean('{"continue":"yes"}', "$.continue")).toEqual({
      failure: "plan_loop_while_type",
    });
  });
});
