import { describe, expect, it } from "vitest";

import { McpAgentRequest } from "./McpAgentRequest";

const model = { connectionId: "c1", modelId: "m1" };
const creation = {
  name: "Ada",
  username: "ada",
  position: "Coder",
  model,
  access: "read_only",
  roleId: "employee",
};

function code(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof Error && "code" in error ? error.code : null;
  }
  return undefined;
}

describe("McpAgentRequest bodies", () => {
  it("accepts a creation and ignores the cost limit", () => {
    expect(
      McpAgentRequest.create({ ...creation, costLimitUsdPerMonth: 5 }),
    ).toMatchObject({ name: "Ada", costLimitUsdPerMonth: 5 });
  });

  it("refuses unknown fields, the administrator role and bad access", () => {
    expect(
      code(() => McpAgentRequest.create({ ...creation, isAdmin: true })),
    ).toBe("invalid_request");
    expect(
      code(() => McpAgentRequest.create({ ...creation, roleId: "admin" })),
    ).toBe("invalid_request");
    expect(
      code(() => McpAgentRequest.create({ ...creation, access: "x" })),
    ).toBe("invalid_request");
    expect(code(() => McpAgentRequest.create(null))).toBe("invalid_request");
  });

  it("requires a field beside the revision for an update", () => {
    expect(McpAgentRequest.update({ revision: 2, name: "B" })).toEqual({
      revision: 2,
      name: "B",
    });
    expect(code(() => McpAgentRequest.update({ revision: 2 }))).toBe(
      "invalid_request",
    );
    expect(code(() => McpAgentRequest.update({ revision: 0, name: "B" }))).toBe(
      "invalid_request",
    );
  });

  it("reads image, removal and restore bodies", () => {
    expect(
      McpAgentRequest.image({ mimeType: "image/png", dataBase64: "AA" }),
    ).toEqual({ mimeType: "image/png", dataBase64: "AA" });
    expect(McpAgentRequest.removal({ revision: 1, confirmed: true })).toEqual({
      revision: 1,
      confirmed: true,
    });
    expect(McpAgentRequest.restore({ revision: 1 })).toEqual({ revision: 1 });
    expect(code(() => McpAgentRequest.image({ mimeType: "x" }))).toBe(
      "invalid_request",
    );
  });
});

describe("McpAgentRequest queries", () => {
  it("reads list, archive and activity queries", () => {
    expect(
      McpAgentRequest.list(new URLSearchParams("text=a&status=active")),
    ).toEqual({ text: "a", status: "active" });
    expect(
      McpAgentRequest.archive(new URLSearchParams("text=a&cursor=25")),
    ).toEqual({ text: "a", cursor: "25" });
    expect(McpAgentRequest.activity(new URLSearchParams("cursor=1"))).toEqual({
      cursor: "1",
    });
    expect(() => McpAgentRequest.empty(new URLSearchParams())).not.toThrow();
  });

  it("refuses repeated, unknown and malformed parameters", () => {
    expect(
      code(() => McpAgentRequest.list(new URLSearchParams("text=a&text=b"))),
    ).toBe("invalid_request");
    expect(code(() => McpAgentRequest.empty(new URLSearchParams("x=1")))).toBe(
      "invalid_request",
    );
    expect(
      code(() => McpAgentRequest.activity(new URLSearchParams("cursor=abc"))),
    ).toBe("invalid_request");
  });
});
