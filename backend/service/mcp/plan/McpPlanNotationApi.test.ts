import { describe, expect, it } from "vitest";

import { McpPlanNotationApi } from "./McpPlanNotationApi";
import { McpPlanNotationError } from "./McpPlanNotationError";
import { McpPlanNotationRequest } from "./McpPlanNotationRequest";

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

function api(account: { isActive: boolean } | null): McpPlanNotationApi {
  return new McpPlanNotationApi(double({}), {
    devices: {
      authenticate: async () => double({ account: { username: "ada" } }),
    },
    accounts: {
      findCredentialsByUsername: async () =>
        account === null ? null : double({ user: { id: "u", ...account } }),
    },
  });
}

describe("McpPlanNotationApi.authenticate", () => {
  it("returns an active account", async () => {
    await expect(api({ isActive: true }).authenticate("t")).resolves.toEqual({
      id: "u",
      isActive: true,
    });
  });

  it.each([null, { isActive: false }])("refuses %j", async (account) => {
    await expect(api(account).authenticate("t")).rejects.toMatchObject({
      code: "invalid_token",
    });
  });
});

describe("McpPlanNotationError", () => {
  it("builds the body from the detail", () => {
    expect(new McpPlanNotationError("not_found").body()).toEqual({
      error: "not_found",
    });
    const issue = { line: 1, column: 1, nodeId: null, code: "syntax" } as const;
    const error = new McpPlanNotationError("conflict", {
      issues: [issue],
      currentRevision: 4,
    });
    expect(error.status).toBe(409);
    expect(error.body()).toEqual({
      error: "conflict",
      issues: [issue],
      currentRevision: 4,
    });
  });
});

describe("McpPlanNotationRequest", () => {
  it("reads valid bodies", () => {
    expect(
      McpPlanNotationRequest.check({ notation: "a", planId: "p" }),
    ).toEqual({ notation: "a", planId: "p" });
    expect(
      McpPlanNotationRequest.create({ notation: "n", operationId: "o" }),
    ).toBe("n");
    expect(
      McpPlanNotationRequest.replace({ notation: "n", expectedRevision: 2 }),
    ).toEqual({ notation: "n", expectedRevision: 2 });
    expect(
      McpPlanNotationRequest.layout({ expectedRevision: 1, rankdir: "LR" }),
    ).toEqual({ expectedRevision: 1, rankdir: "LR" });
    expect(McpPlanNotationRequest.planId("plan")).toBe("plan");
  });

  it("refuses strange bodies", () => {
    expect(() => McpPlanNotationRequest.check({ notation: 1 })).toThrow(
      McpPlanNotationError,
    );
    expect(() =>
      McpPlanNotationRequest.layout({ expectedRevision: 0 }),
    ).toThrow(McpPlanNotationError);
    expect(() =>
      McpPlanNotationRequest.create({ notation: "n", extra: 1 }),
    ).toThrow(McpPlanNotationError);
  });

  it("answers not_found for a bad plan identifier", () => {
    for (const value of [undefined, "", "a\nb"])
      expect(() => McpPlanNotationRequest.planId(value)).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
  });
});
