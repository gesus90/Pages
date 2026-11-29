import { expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { ROLE } from "@/definition/Role";

import { McpSearchApi, readMcpSearchQuery } from "./McpSearchApi";

import type { McpSearchAccess, McpSearchServices } from "./McpSearchApi";
import type { UserCredentials } from "@/backend/database/repositories/UserRepository";
import type { AgentIdentity } from "@/definition/McpAuthorization";

const identity: AgentIdentity = {
  userId: "user-1",
  isAdmin: false,
  permissions: [],
};

function credentials(isActive: boolean): UserCredentials {
  return {
    passwordHash: "hash",
    user: {
      id: "user-1",
      username: "ada",
      displayName: "Ada",
      role: ROLE.EMPLOYEE,
      isActive,
      mustChangePassword: false,
    },
  };
}

function fixture(found: UserCredentials | null): {
  api: McpSearchApi;
  handle: ReturnType<typeof vi.fn<McpSearchServices["operations"]["handle"]>>;
  verify: ReturnType<typeof vi.fn<McpSearchServices["identities"]["verify"]>>;
} {
  const handle = vi.fn<McpSearchServices["operations"]["handle"]>(async () => ({
    apiVersion: "1",
    result: { planId: "plan", revision: 1, releasedRunId: "run" },
  }));
  const verify = vi.fn<McpSearchServices["identities"]["verify"]>(
    async () => identity,
  );
  const access: McpSearchAccess = {
    devices: {
      authenticate: async () => ({
        apiVersion: "1",
        deviceId: "device",
        deviceName: "Laptop",
        pairedAt: 1,
        account: { displayName: "Ada", username: "ada" },
      }),
    },
    accounts: { findCredentialsByUsername: async () => found },
  };
  return {
    api: new McpSearchApi(
      { operations: { handle }, identities: { verify } },
      access,
    ),
    handle,
    verify,
  };
}

it("reads numbers, lists and plain text from the query", () => {
  const query = new URLSearchParams(
    "question=hi&limit=5&sourceTypes=a,b&cursor=x&limit2=3",
  );
  expect(readMcpSearchQuery(query)).toEqual({
    question: "hi",
    limit: 5,
    sourceTypes: ["a", "b"],
    cursor: "x",
    limit2: "3",
  });
});

it("keeps a limit that is no number as text for the operation to refuse", () => {
  expect(readMcpSearchQuery(new URLSearchParams("limit=abc"))).toEqual({
    limit: "abc",
  });
});

it("refuses a parameter named twice", () => {
  expect(() =>
    readMcpSearchQuery(new URLSearchParams("question=a&question=b")),
  ).toThrow(AgentOperationError);
});

it("authenticates an active account and verifies its identity", async () => {
  const { api, verify } = fixture(credentials(true));
  await expect(api.authenticate("Bearer token")).resolves.toBe(identity);
  expect(verify).toHaveBeenCalledWith("user-1");
});

it.each([null, credentials(false)])(
  "refuses a missing or deactivated account",
  async (found) => {
    const { api } = fixture(found);
    await expect(api.authenticate("Bearer token")).rejects.toBeInstanceOf(
      McpAuthorizationError,
    );
  },
);

it("runs search.sources and answers its result unchanged", async () => {
  const { api, handle } = fixture(null);
  await expect(api.search(identity, { question: "q" })).resolves.toEqual({
    planId: "plan",
    revision: 1,
    releasedRunId: "run",
  });
  expect(handle).toHaveBeenCalledWith(identity, {
    operation: "search.sources",
    parameters: { question: "q" },
  });
});
