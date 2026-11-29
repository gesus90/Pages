import { expect, it, vi } from "vitest";

import { McpProjectApi } from "./McpProjectApi";
import { McpProjectContext } from "./McpProjectContext";
import { McpProjectError } from "./McpProjectError";

import type { McpProjectAccess } from "./McpProjectApi";
import type { McpProjectDependencies } from "./McpProjectContext";

/** Stands in for a value whose other members the test never reaches. */
function double<Target>(value: unknown): Target {
  return value as Target;
}

const services = double<McpProjectDependencies>({});
const account = { id: "u1", username: "alice", isActive: true };

function createApi(credentials: { user: Record<string, unknown> } | null): {
  api: McpProjectApi;
  lookup: ReturnType<typeof vi.fn>;
} {
  const lookup = vi.fn(async () => credentials);
  const access = double<McpProjectAccess>({
    devices: { authenticate: vi.fn(async () => ({ account })) },
    accounts: { findCredentialsByUsername: lookup },
  });
  return { api: new McpProjectApi(services, access), lookup };
}

it("opens the context of the paired active account", async () => {
  const { api, lookup } = createApi({ user: account });

  const context = await api.authenticate("Bearer token");

  expect(context).toBeInstanceOf(McpProjectContext);
  expect(context.actor).toBe(account);
  expect(context.services).toBe(services);
  expect(lookup).toHaveBeenCalledWith("alice");
});

it("rejects an account that is gone", async () => {
  const { api } = createApi(null);

  await expect(api.authenticate("Bearer token")).rejects.toEqual(
    new McpProjectError("invalid_token"),
  );
});

it("rejects a deactivated account", async () => {
  const { api } = createApi({ user: { ...account, isActive: false } });

  await expect(api.authenticate("Bearer token")).rejects.toMatchObject({
    code: "invalid_token",
  });
});
