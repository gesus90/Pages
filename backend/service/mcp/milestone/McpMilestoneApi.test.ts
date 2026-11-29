import { expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { McpMilestoneApi } from "./McpMilestoneApi";

import type { Mock } from "vitest";
import type { McpMilestoneAccess } from "./McpMilestoneApi";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { User } from "@/definition/User";

/** A recorded call of a double. */
type Spy = Mock<(...args: unknown[]) => Promise<unknown>>;

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const identity: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: [],
};

interface Fixture {
  readonly api: McpMilestoneApi;
  readonly handle: Spy;
  readonly verify: Spy;
}

function fixture(
  found: User | null = stub<User>({ id: "u1", isActive: true }),
): Fixture {
  const handle = vi.fn(async () => ({ apiVersion: "1", result: { ok: true } }));
  const verify = vi.fn(async () => identity);
  const access = stub<McpMilestoneAccess>({
    devices: { authenticate: async () => ({ account: { username: "ada" } }) },
    accounts: {
      findCredentialsByUsername: async () =>
        found === null ? null : { user: found },
    },
  });
  const api = new McpMilestoneApi(
    stub({ operations: { handle }, identities: { verify } }),
    access,
  );
  return { api, handle, verify };
}

it("verifies the identity of an active account", async () => {
  const { api, verify } = fixture();
  expect(await api.authenticate("Bearer x")).toBe(identity);
  expect(verify).toHaveBeenCalledWith("u1");
});

it.each([[null], [stub<User>({ id: "u1", isActive: false })]])(
  "rejects a gone or inactive account",
  async (found) => {
    const { api } = fixture(found);
    await expect(api.authenticate("Bearer x")).rejects.toMatchObject({
      code: "invalid_token",
      status: 401,
    });
  },
);

it("runs an operation with parameters and path merged", async () => {
  const { api, handle } = fixture();
  const result = await api.run(identity, "milestones.read", {
    parameters: { a: 1 },
    path: { milestoneId: "m1" },
  });
  expect(result).toEqual({ ok: true });
  expect(handle).toHaveBeenCalledWith(identity, {
    operation: "milestones.read",
    parameters: { a: 1, milestoneId: "m1" },
  });
});

it("rejects a body that names a path parameter", async () => {
  const { api } = fixture();
  await expect(
    api.run(identity, "milestone.delete", {
      parameters: { milestoneId: "x" },
      path: { milestoneId: "m1" },
    }),
  ).rejects.toBeInstanceOf(AgentOperationError);
});

it("changes a known field through its operation", async () => {
  const { api, handle } = fixture();
  await api.changeField(identity, {
    parameters: { operationId: "o", field: "dueAt", expected: "a", value: "b" },
    path: { milestoneId: "m1" },
  });
  expect(handle).toHaveBeenCalledWith(identity, {
    operation: "milestone.setDueAt",
    parameters: {
      operationId: "o",
      milestoneId: "m1",
      expectedDueAt: "a",
      dueAt: "b",
    },
  });
});

it.each([
  [{ field: "name", expected: 1, value: 2, extra: 3 }],
  [{ field: "unknown", expected: 1, value: 2 }],
  [{ field: 5, expected: 1, value: 2 }],
  [{ field: "name", value: 2 }],
  [{ field: "name", expected: 1 }],
])("rejects an invalid field change %j", async (parameters) => {
  const { api } = fixture();
  await expect(
    api.changeField(identity, { parameters, path: { milestoneId: "m1" } }),
  ).rejects.toBeInstanceOf(AgentOperationError);
});
