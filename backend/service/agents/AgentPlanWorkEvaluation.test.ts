import { describe, expect, it } from "vitest";

import { planWorkIssues, planWorkScopeHash } from "./AgentPlanWorkEvaluation";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const items = double([
  { id: "a", checked: true },
  { id: "b", checked: false },
]);

function record(overrides: object = {}): never {
  return double({
    requirementsHash: "req",
    confirmed: true,
    scopeHash: planWorkScopeHash(
      items,
      double([{ itemId: "a", relevant: true, reason: "" }]),
    ),
    scope: [
      { itemId: "a", relevant: true, reason: "" },
      { itemId: "b", relevant: false, reason: "later" },
    ],
    proofs: [{ itemId: "a", evidence: "ok" }],
    checks: [
      { name: "lint", exitCode: 0, command: "pnpm lint", evidence: "ok" },
    ],
    ...overrides,
  });
}

function issues(
  overrides: object = {},
  checklist: object = { items },
): readonly string[] {
  return planWorkIssues({
    checklist: double({ ...checklist, contentHash: "h" }),
    requirementsHash: "req",
    requiredChecks: ["lint"],
    record: record(overrides),
  });
}

describe("planWorkScopeHash", () => {
  it("depends only on relevant items", () => {
    const relevant = double([{ itemId: "a", relevant: true }]);
    const both = double([
      { itemId: "a", relevant: true },
      { itemId: "b", relevant: false },
    ]);
    expect(planWorkScopeHash(items, relevant)).toBe(
      planWorkScopeHash(items, both),
    );
  });
});

describe("planWorkIssues", () => {
  it("reports a missing record", () => {
    expect(
      planWorkIssues({
        checklist: { items, contentHash: "h" },
        requirementsHash: "req",
        requiredChecks: [],
        record: null,
      }),
    ).toEqual(["work_scope_missing"]);
  });

  it("accepts complete work", () => {
    expect(issues()).toEqual([]);
  });

  it("reports changed requirements and stale confirmation", () => {
    expect(
      planWorkIssues({
        checklist: { items, contentHash: "h" },
        requirementsHash: "other",
        requiredChecks: [],
        record: record({ confirmed: false }),
      }),
    ).toEqual(["work_scope_changed", "work_confirmation_stale"]);
    expect(issues({ scopeHash: "wrong" })).toContain("work_confirmation_stale");
  });

  it("reports empty and duplicate scope and unassigned items", () => {
    const result = issues({
      scope: [
        { itemId: "a", relevant: false, reason: "x" },
        { itemId: "a", relevant: false, reason: "x" },
      ],
    });
    expect(result).toContain("work_scope_empty");
    expect(result).toContain("work_scope_duplicate");
    expect(result).toContain("work_unassigned:b");
  });

  it("reports removed items and unexplained exclusions", () => {
    const result = issues({
      scope: [
        { itemId: "gone", relevant: false, reason: " " },
        { itemId: "a", relevant: true, reason: "" },
      ],
    });
    expect(result).toContain("work_removed:gone");
    expect(result).toContain("work_exclusion_unexplained:gone");
  });

  it("reports open todos and missing proofs", () => {
    const result = issues({
      scope: [{ itemId: "b", relevant: true, reason: "" }],
      proofs: [{ itemId: "b", evidence: " " }],
    });
    expect(result).toContain("todo_open:b");
    expect(result).toContain("work_proof_missing:b");
  });

  it.each([
    [[]],
    [[{ name: "lint", exitCode: 1, command: "c", evidence: "e" }]],
    [[{ name: "lint", exitCode: 0, command: " ", evidence: "e" }]],
    [[{ name: "lint", exitCode: 0, command: "c", evidence: " " }]],
    [
      [
        { name: "lint", exitCode: 0, command: "c", evidence: "e" },
        { name: "lint", exitCode: 0, command: "c", evidence: "e" },
      ],
    ],
  ])("reports an invalid check %j", (checks) => {
    expect(issues({ checks })).toContain("work_check_missing:lint");
  });
});
