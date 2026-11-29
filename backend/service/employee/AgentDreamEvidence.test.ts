import { expect, it } from "vitest";

import { digestToolUses } from "./AgentDreamEvidence";

import type { StoredAgentToolUse } from "@/backend/database/repositories/employee/AgentToolUseRepository";

function use(
  tool: string,
  overrides: Partial<StoredAgentToolUse> = {},
): StoredAgentToolUse {
  return {
    id: 1,
    at: "2026-01-01 00:00:00",
    tool,
    input: "in",
    output: "out",
    isOk: true,
    error: null,
    ...overrides,
  };
}

it("digests an empty history", () => {
  expect(digestToolUses([])).toEqual({
    tools: [],
    repeated: [],
    failures: [],
    trace: [],
  });
});

it("counts calls and failures per tool, the busiest first", () => {
  const digest = digestToolUses([
    use("a"),
    use("b"),
    use("b", { isOk: false, error: "boom" }),
  ]);

  expect(digest.tools).toEqual([
    { tool: "b", calls: 2, failures: 1 },
    { tool: "a", calls: 1, failures: 0 },
  ]);
});

it("lists calls repeated with the same input", () => {
  const digest = digestToolUses([
    use("a"),
    use("a"),
    use("a"),
    use("b"),
    use("b"),
    use("c"),
  ]);

  expect(digest.repeated.map((entry) => [entry.tool, entry.calls])).toEqual([
    ["a", 3],
    ["b", 2],
  ]);
});

it("keeps one failure per distinct error and the newest ones", () => {
  const failed = (error: string | null, input = "in"): StoredAgentToolUse =>
    use("a", { isOk: false, error, input });
  const digest = digestToolUses([failed("x"), failed("x"), failed(null)]);

  expect(digest.failures).toEqual([
    { tool: "a", input: "in", output: "out", error: "x" },
    { tool: "a", input: "in", output: "out", error: null },
  ]);

  const many = Array.from({ length: 20 }, (_, index) =>
    failed("e", `input-${index}`),
  );
  const limited = digestToolUses(many).failures;

  expect(limited).toHaveLength(15);
  expect(limited[14]?.input).toBe("input-19");
});

it("limits the listed tools and repeated calls", () => {
  const uses = Array.from({ length: 25 }, (_, index) => use(`t${index}`));
  const twice = uses.flatMap((entry) => [entry, entry]);

  const digest = digestToolUses(twice);

  expect(digest.tools).toHaveLength(20);
  expect(digest.repeated).toHaveLength(15);
});

it("traces ok and failed calls with cut texts", () => {
  const long = "x".repeat(100);
  const digest = digestToolUses([
    use("ok", { input: "short", output: "fine" }),
    use("long", { input: long, output: long }),
    use("bad", { isOk: false, error: "boom", output: "ignored" }),
    use("worse", { isOk: false, error: null }),
  ]);

  expect(digest.trace).toEqual([
    "ok short → ok → fine",
    `long ${"x".repeat(90)}… → ok → ${"x".repeat(60)}…`,
    "bad in → FEHLER boom",
    "worse in → FEHLER",
  ]);
});

it("traces only the newest calls", () => {
  const uses = Array.from({ length: 85 }, (_, index) =>
    use("t", { input: `i${index}` }),
  );

  const { trace } = digestToolUses(uses);

  expect(trace).toHaveLength(80);
  expect(trace[0]).toContain("i5 ");
});
