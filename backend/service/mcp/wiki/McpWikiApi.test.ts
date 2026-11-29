import { describe, expect, it } from "vitest";

import { McpWikiApi } from "./McpWikiApi";
import { McpWikiContext } from "./McpWikiContext";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

function apiFor(user: { id: string; isActive: boolean } | null): McpWikiApi {
  return new McpWikiApi(double({}), {
    devices: {
      authenticate: async () => double({ account: { username: "ann" } }),
    },
    accounts: {
      findCredentialsByUsername: async () =>
        user === null ? null : double({ user }),
    },
  });
}

describe("McpWikiApi", () => {
  it("opens a context for an active account", async () => {
    const context = await apiFor({ id: "u1", isActive: true }).authenticate(
      "Bearer x",
    );
    expect(context).toBeInstanceOf(McpWikiContext);
    expect(context.actor).toMatchObject({ id: "u1" });
  });

  it("rejects a missing or deactivated account", async () => {
    await expect(apiFor(null).authenticate("Bearer x")).rejects.toMatchObject({
      code: "invalid_token",
    });
    await expect(
      apiFor({ id: "u1", isActive: false }).authenticate(null),
    ).rejects.toMatchObject({ code: "invalid_token" });
  });
});
