import { describe, expect, it } from "vitest";

import {
  PLAN_OUTPUT_LIMIT,
  sanitizeArtifactText,
  sanitizePlanOutput,
} from "./AgentPlanOutput";

describe("sanitizePlanOutput", () => {
  it("masks private keys, token shapes, assignments and bearer tokens", () => {
    const text = [
      "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
      "sk-abcdefghijklmnop1234",
      'password: "hunter22"',
      "Bearer abc.def-123",
    ].join("\n");
    const result = sanitizePlanOutput(text);
    expect(result).not.toContain("abcdefghijklmnop1234");
    expect(result).not.toContain("hunter22");
    expect(result).not.toContain("abc.def-123");
    expect(result).toContain("[redacted]");
  });

  it("cuts the text at the output limit", () => {
    expect(sanitizePlanOutput("x".repeat(PLAN_OUTPUT_LIMIT + 10))).toHaveLength(
      PLAN_OUTPUT_LIMIT,
    );
  });
});

describe("sanitizeArtifactText", () => {
  it("keeps short text unchanged", () => {
    expect(sanitizeArtifactText("plain")).toBe("plain");
  });

  it("notes a cut at the length limit", () => {
    const result = sanitizeArtifactText("x".repeat(PLAN_OUTPUT_LIMIT + 1));
    expect(result.endsWith("\n[truncated]")).toBe(true);
  });
});
