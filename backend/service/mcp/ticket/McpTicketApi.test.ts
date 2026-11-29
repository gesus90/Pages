import { expect, it } from "vitest";

import { McpTicketApi } from "./McpTicketApi";
import { McpTicketContext } from "./McpTicketContext";
import type { McpTicketAccess } from "./McpTicketApi";
import type { McpTicketDependencies } from "./McpTicketContext";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const services = stub<McpTicketDependencies>({});

function user(isActive: boolean): User {
  return stub<User>({ id: "u1", username: "ada", isActive });
}

function access(found: User | null): McpTicketAccess {
  return stub<McpTicketAccess>({
    devices: { authenticate: async () => ({ account: { username: "ada" } }) },
    accounts: {
      findCredentialsByUsername: async () =>
        found === null ? null : { user: found },
    },
  });
}

it("opens a context for the paired active account", async () => {
  const api = new McpTicketApi(services, access(user(true)));
  const context = await api.authenticate("Bearer token");
  expect(context).toBeInstanceOf(McpTicketContext);
  expect(context.actor.id).toBe("u1");
});

it.each([[null], [user(false)]])(
  "rejects a gone or inactive account",
  async (found) => {
    const api = new McpTicketApi(services, access(found));
    await expect(api.authenticate("Bearer token")).rejects.toMatchObject({
      code: "invalid_token",
      status: 401,
    });
  },
);
