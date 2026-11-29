import { describe, expect, it } from "vitest";

import { McpAgentProfileRequest } from "./McpAgentProfileRequest";

function reason(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof Error && "reason" in error ? error.reason : null;
  }
  return undefined;
}

describe("McpAgentProfileRequest.list", () => {
  it("reads filters and a numeric limit", () => {
    expect(
      McpAgentProfileRequest.list(
        new URLSearchParams("groupId=g&cursor=3&limit=10"),
      ),
    ).toEqual({ groupId: "g", cursor: "3", limit: 10 });
  });

  it("accepts an empty query without a limit", () => {
    expect(McpAgentProfileRequest.list(new URLSearchParams())).toEqual({});
  });

  it("refuses a repeated parameter", () => {
    expect(
      reason(() =>
        McpAgentProfileRequest.list(new URLSearchParams("groupId=a&groupId=b")),
      ),
    ).toBe("groupId");
  });

  it("names the refused parameter", () => {
    expect(
      reason(() =>
        McpAgentProfileRequest.list(new URLSearchParams("cursor=x")),
      ),
    ).toBe("cursor");
    expect(
      reason(() => McpAgentProfileRequest.list(new URLSearchParams("other=1"))),
    ).toBe("other");
  });

  it("refuses a limit outside 1 to 100", () => {
    expect(
      reason(() => McpAgentProfileRequest.list(new URLSearchParams("limit=0"))),
    ).toBe("limit");
    expect(
      reason(() =>
        McpAgentProfileRequest.list(new URLSearchParams("limit=101")),
      ),
    ).toBe("limit");
  });
});

describe("McpAgentProfileRequest.identifier", () => {
  it("trims a valid identifier", () => {
    expect(McpAgentProfileRequest.identifier(" a ", "agentId")).toBe("a");
  });

  it("refuses empty, missing and overlong identifiers", () => {
    for (const value of [undefined, " ", "x".repeat(101)])
      expect(
        reason(() => McpAgentProfileRequest.identifier(value, "agentId")),
      ).toBe("agentId");
  });
});
