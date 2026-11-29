import { beforeEach, describe, expect, it, vi } from "vitest";

import { planBindings } from "../AgentPlanBindings";
import {
  presentValues,
  resolveNodeValues,
} from "./AgentPlanInvocationBindings";

vi.mock("../AgentPlanBindings", () => ({ planBindings: vi.fn() }));

const text = (
  value: string,
): { readonly type: "text"; readonly text: string } => ({
  type: "text",
  text: value,
});
const declared = [
  { name: "a", type: "text" },
  { name: "n", type: "number" },
] as never;

function active(steps: object[] = []): never {
  return stub<never>({ view: { steps }, snapshot: { plan: { id: "plan" } } });
}

const code = (value: string): unknown =>
  expect.objectContaining({ code: value });

describe("resolveNodeValues (1)", () => {
  beforeEach(() => {
    vi.mocked(planBindings).mockReset();
  });

  it("reads result bindings of succeeded steps only", () => {
    const values = resolveNodeValues(
      active([
        { id: "s1", status: "succeeded", output: "out" },
        { id: "s2", status: "succeeded", output: null },
        { id: "s3", status: "failed", output: "x" },
      ]),
      [
        { name: "a", type: "text" },
        { name: "b", type: "text" },
        { name: "c", type: "text" },
        { name: "d", type: "text" },
      ] as never,
      {
        a: { kind: "result", stepId: "s1" },
        b: { kind: "result", stepId: "s2" },
        c: { kind: "result", stepId: "s3" },
        d: { kind: "result", stepId: "none" },
      },
    );

    expect(values).toEqual({ a: text("out"), b: text(""), c: null, d: null });
  });

  it("reads port bindings of succeeded steps only", () => {
    const steps = [
      { id: "j", status: "succeeded", jumpOutputs: { p: text("v") } },
      { id: "k", status: "failed", jumpOutputs: { p: text("v") } },
      { id: "l", status: "succeeded" },
    ];
    const port = (
      nodeId: string,
      name = "p",
    ): { kind: "port"; nodeId: string; port: string } => ({
      kind: "port" as const,
      nodeId,
      port: name,
    });

    const values = resolveNodeValues(
      active(steps),
      [
        { name: "a", type: "text" },
        { name: "b", type: "text" },
        { name: "c", type: "text" },
        { name: "d", type: "text" },
      ] as never,
      { a: port("j"), b: port("k"), c: port("l"), d: port("j", "q") },
    );

    expect(values).toEqual({ a: text("v"), b: null, c: null, d: null });
  });

  it("reads other bindings from the frozen plan", () => {
    vi.mocked(planBindings).mockReturnValue({ a: text("lit") });

    const values = resolveNodeValues(active(), declared, {
      a: stub<never>({ kind: "literal", value: text("lit") }),
    });

    expect(values).toEqual({ a: text("lit") });
    expect(planBindings).toHaveBeenCalledWith(
      { id: "plan" },
      { bindings: { a: { kind: "literal", value: text("lit") } } },
      [],
      [expect.objectContaining({ name: "a", type: "text", isRequired: false })],
    );
  });

  it("treats a binding the plan reads as nothing as absent", () => {
    vi.mocked(planBindings).mockReturnValue({});

    expect(
      resolveNodeValues(active(), declared, {
        a: stub<never>({ kind: "literal", value: text("x") }),
      }),
    ).toEqual({ a: null });
  });

  it.each(["previous", "stack"])("rejects a %s binding", (kind) => {
    expect(() =>
      resolveNodeValues(active(), declared, { a: stub<never>({ kind }) }),
    ).toThrowError(code("plan_jump_input_invalid"));
  });
});

describe("resolveNodeValues (2)", () => {
  beforeEach(() => {
    vi.mocked(planBindings).mockReset();
  });

  it("rejects a value of another type and an undeclared name", () => {
    expect(() =>
      resolveNodeValues(
        active([{ id: "s", status: "succeeded", output: "1" }]),
        declared,
        { n: { kind: "result", stepId: "s" } },
      ),
    ).toThrowError(code("plan_jump_input_invalid"));
    expect(() =>
      resolveNodeValues(active(), declared, {
        zzz: { kind: "result", stepId: "s" },
      }),
    ).toThrowError(code("plan_jump_interface_changed"));
  });

  it("rejects values that are too large", () => {
    expect(() =>
      resolveNodeValues(
        active([{ id: "s", status: "succeeded", output: "x".repeat(200_001) }]),
        declared,
        { a: { kind: "result", stepId: "s" } },
      ),
    ).toThrowError(code("plan_jump_payload_limit"));
  });
});

describe("presentValues", () => {
  it("drops missing values", () => {
    expect(presentValues({ a: text("x"), b: null })).toEqual({ a: text("x") });
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
