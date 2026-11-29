import { describe, expect, it } from "vitest";

import {
  applyEntryContract,
  redactInvocationValues,
  requireInvocationValuesWithinLimit,
} from "./AgentPlanInvocationValues";

import type { AgentPlanEntryInput } from "@/definition/AgentPlanJump";

function input(
  overrides: Partial<AgentPlanEntryInput> = {},
): AgentPlanEntryInput {
  return stub<AgentPlanEntryInput>({
    name: "in",
    type: "text",
    isRequired: false,
    defaultValue: null,
    ...overrides,
  });
}

const text = (
  value: string,
): { readonly type: "text"; readonly text: string } => ({
  type: "text",
  text: value,
});

describe("requireInvocationValuesWithinLimit", () => {
  it("accepts small values and rejects large ones", () => {
    expect(() =>
      requireInvocationValuesWithinLimit({ a: text("x") }),
    ).not.toThrow();
    expect(() =>
      requireInvocationValuesWithinLimit({ a: text("x".repeat(200_001)) }),
    ).toThrowError(
      expect.objectContaining({ code: "plan_jump_payload_limit" }),
    );
  });
});

describe("redactInvocationValues", () => {
  it("masks text and keeps other values", () => {
    const number = { type: "number", number: 1 } as const;

    const result = redactInvocationValues({
      a: text("token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"),
      b: number,
    });

    expect(result.b).toBe(number);
    expect(JSON.stringify(result.a)).not.toContain(
      "abcdefghijklmnopqrstuvwxyz0123456789",
    );
  });
});

describe("applyEntryContract", () => {
  const failure = (code: string): unknown => expect.objectContaining({ code });

  it("takes provided values and falls back to defaults", () => {
    const result = applyEntryContract(
      [
        input({ name: "a" }),
        input({ name: "b", defaultValue: text("d") }),
        input({ name: "c" }),
      ],
      { a: text("given"), c: null },
    );

    expect(result).toEqual({ a: text("given"), b: text("d") });
  });

  it("rejects a value the entry does not declare", () => {
    expect(() =>
      applyEntryContract([input()], { other: text("x") }),
    ).toThrowError(failure("plan_jump_interface_changed"));
    expect(() => applyEntryContract([input()], { other: null })).not.toThrow();
  });

  it("rejects a missing required input", () => {
    expect(() =>
      applyEntryContract([input({ isRequired: true })], {}),
    ).toThrowError(failure("plan_jump_input_invalid"));
  });

  it.each([
    ["a wrong type", input(), { type: "number", number: 1 }],
    [
      "a number that is not finite",
      input(stub<never>({ type: "number" })),
      { type: "number", number: Number.NaN },
    ],
    [
      "an empty reference",
      input(stub<never>({ type: "ticket" })),
      { type: "ticket", ticketId: " " },
    ],
    ["an empty required text", input({ isRequired: true }), text("  ")],
  ])("rejects %s", (label, declared, value) => {
    expect(() =>
      applyEntryContract([declared], { in: value as never }),
    ).toThrowError(failure("plan_jump_input_invalid"));
  });

  it("accepts numbers and references", () => {
    const result = applyEntryContract(
      [
        input(stub<never>({ name: "n", type: "number" })),
        input(stub<never>({ name: "t", type: "ticket" })),
      ],
      {
        n: { type: "number", number: 2 },
        t: stub<never>({ type: "ticket", ticketId: "T" }),
      },
    );

    expect(Object.keys(result)).toEqual(["n", "t"]);
  });

  it("rejects values that are too large", () => {
    expect(() =>
      applyEntryContract([input()], { in: text("x".repeat(200_001)) }),
    ).toThrowError(failure("plan_jump_payload_limit"));
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
