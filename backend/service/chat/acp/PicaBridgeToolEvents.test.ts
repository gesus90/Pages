import { expect, it } from "vitest";

import {
  boundedToolText,
  bridgeToolDetails,
  toolSummary,
} from "./PicaBridgeToolEvents";

import type { RuntimeToolDescription } from "@/backend/agents/runtime/RuntimeToolRegistry";

function catalogOf(
  ...entries: readonly { id: string; description: string }[]
): readonly RuntimeToolDescription[] {
  return entries as unknown as readonly RuntimeToolDescription[];
}

it("trims and bounds a tool text", () => {
  expect(boundedToolText("  short  ")).toBe("short");
  expect(boundedToolText("x".repeat(4_001))).toBe(`${"x".repeat(4_000)}\n[…]`);
});

it("takes the first sentence of a description", () => {
  const catalog = catalogOf(
    { id: "a", description: "Reads\n a page. And more." },
    { id: "b", description: "No end of sentence" },
    { id: "c", description: `${"w".repeat(200)}.` },
    { id: "d", description: "" },
  );
  expect(toolSummary(catalog, "a")).toBe("Reads a page.");
  expect(toolSummary(catalog, "b")).toBe("No end of sentence");
  expect(toolSummary(catalog, "c")).toBe(`${"w".repeat(159)}…`);
  expect(toolSummary(catalog, "d")).toBeNull();
  expect(toolSummary(catalog, "missing")).toBeNull();
});

it("shows only summary and timing for a privileged call", () => {
  const catalog = catalogOf({ id: "a", description: "Does it." });
  expect(
    bridgeToolDetails({
      catalog,
      durationMs: 5,
      input: { command: "secret" },
      isPrivileged: true,
      tool: "a",
    }),
  ).toEqual({ durationMs: 5, summary: "Does it." });
  expect(
    bridgeToolDetails({
      catalog: [],
      input: 1,
      isPrivileged: true,
      tool: "a",
    }),
  ).toEqual({});
});

it("renders input and output of an ordinary call", () => {
  const catalog = catalogOf({ id: "a", description: "Does it." });
  expect(
    bridgeToolDetails({
      catalog,
      durationMs: 0,
      input: { command: "ls" },
      isPrivileged: false,
      outcome: { result: '{"a":1}' },
      tool: "a",
    }),
  ).toEqual({
    durationMs: 0,
    input: "ls",
    output: '{\n  "a": 1\n}',
    summary: "Does it.",
  });
});

it("reads inputs of every shape", () => {
  const details = (
    input: unknown,
    result?: string | null,
  ): ReturnType<typeof bridgeToolDetails> =>
    bridgeToolDetails({
      catalog: [],
      input,
      isPrivileged: false,
      ...(result === undefined ? {} : { outcome: { result } }),
      tool: "a",
    });
  expect(details(undefined)).toEqual({});
  expect(details(null)).toEqual({});
  expect(details("text")).toEqual({ input: '"text"' });
  expect(details([1])).toEqual({ input: "[1]" });
  expect(details({})).toEqual({});
  expect(details({ a: 1 })).toEqual({ input: '{\n  "a": 1\n}' });
  expect(details({ command: 3 })).toEqual({ input: '{\n  "command": 3\n}' });
  expect(details({}, null)).toEqual({});
  expect(details({}, "plain words")).toEqual({ output: "plain words" });
});
