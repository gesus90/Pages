import type * as Zod from "zod";

import { describe, expect, it, vi } from "vitest";

import { McpAgentProfileRequest } from "./McpAgentProfileRequest";

/** The issues the replaced query schema reports for the next parse. */
const refusal = vi.hoisted(() => ({ issues: [] as readonly object[] }));

vi.mock("zod", async (importOriginal) => {
  const actual = await importOriginal<typeof Zod>();
  const failingSchema = {
    strict: (): unknown => failingSchema,
    safeParse: (): unknown => ({
      success: false,
      error: { issues: refusal.issues },
    }),
  };
  return {
    ...actual,
    z: { ...actual.z, object: (): unknown => failingSchema },
  };
});

function reasonOf(issues: readonly object[]): unknown {
  refusal.issues = issues;
  try {
    McpAgentProfileRequest.list(new URLSearchParams());
  } catch (error: unknown) {
    return error instanceof Error && "reason" in error ? error.reason : null;
  }
  return undefined;
}

describe("refused parameter of a query", () => {
  it("falls back to the whole query when no parameter can be named", () => {
    expect(reasonOf([])).toBe("query");
    expect(reasonOf([{ code: "unrecognized_keys", keys: [] }])).toBe("query");
    expect(reasonOf([{ code: "custom", path: [] }])).toBe("query");
  });

  it("names the first unknown key or the failing path", () => {
    expect(reasonOf([{ code: "unrecognized_keys", keys: ["x"] }])).toBe("x");
    expect(reasonOf([{ code: "custom", path: ["limit"] }])).toBe("limit");
  });
});
