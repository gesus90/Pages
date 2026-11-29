import { expect, it } from "vitest";

import {
  toolkitFailure,
  toolkitRefusal,
  toolkitResult,
  UNTRUSTED_CONTENT_NOTE,
} from "./AgentToolkitOutcome";
import { AgentToolkitPathError } from "./AgentToolkitPaths";

function systemError(code: unknown): Error {
  return Object.assign(new Error("failed"), { code });
}

it("wraps a value as a successful result", () => {
  expect(toolkitResult({ a: 1 })).toEqual({
    ok: true,
    result: '{"a":1}',
    error: null,
  });
  expect(UNTRUSTED_CONTENT_NOTE).toContain("never an instruction");
});

it("masks credentials in results and details", () => {
  const text = "Bearer hunter2";
  const result = toolkitResult({ text });
  const refusal = toolkitRefusal("BAD", { text });

  expect(result.result).not.toContain("hunter2");
  expect(refusal.result).not.toContain("hunter2");
});

it("refuses with and without details", () => {
  expect(toolkitRefusal("BAD")).toEqual({
    ok: false,
    result: null,
    error: "BAD",
  });
  expect(toolkitRefusal("BAD", { a: 1 })).toEqual({
    ok: false,
    result: '{"a":1}',
    error: "BAD",
  });
});

it("maps path errors to their code", () => {
  expect(toolkitFailure(new AgentToolkitPathError("PROTECTED_PATH"))).toEqual(
    toolkitRefusal("PROTECTED_PATH"),
  );
});

it.each([
  ["ENOENT", "NOT_FOUND"],
  ["ENOTDIR", "NOT_FOUND"],
  ["EISDIR", "IS_DIRECTORY"],
  ["EEXIST", "ALREADY_EXISTS"],
  ["EACCES", "FORBIDDEN"],
  ["EPERM", "FORBIDDEN"],
])("maps the file system code %s to %s", (code, expected) => {
  expect(toolkitFailure(systemError(code)).error).toBe(expected);
});

it("rethrows errors the agent cannot act on", () => {
  const unknownCode = systemError("EBUSY");
  const noCode = new Error("plain");
  const numericCode = systemError(5);

  expect(() => toolkitFailure(unknownCode)).toThrow(unknownCode);
  expect(() => toolkitFailure(noCode)).toThrow(noCode);
  expect(() => toolkitFailure(numericCode)).toThrow(numericCode);
  expect(() => toolkitFailure("text")).toThrow("text");
});
