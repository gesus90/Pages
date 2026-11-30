import { describe, expect, it, vi } from "vitest";

import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { createAgentTaskContext } from "./AgentTaskAccess";
import { createAgentReadContext, respondAgentRead } from "./AgentReadContext";

import type { AgentReadDependencies } from "./AgentReadContext";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { PagesAgentReadResponse } from "@/definition/PagesAgentOperations";

vi.mock("./AgentTaskAccess", () => ({ createAgentTaskContext: vi.fn() }));

const identity = { userId: "u1" } as unknown as AgentIdentity;

function dependencies(actor: unknown): AgentReadDependencies {
  return {
    database: { name: "db" },
    users: { getById: vi.fn(async () => actor) },
    channel: "mcp",
  } as unknown as AgentReadDependencies;
}

describe("createAgentReadContext", () => {
  it("binds the services to an active account", async () => {
    const actor = { isActive: true, mustChangePassword: false };
    vi.mocked(createAgentTaskContext).mockReturnValue("context" as never);
    const deps = dependencies(actor);
    await expect(createAgentReadContext(deps, identity)).resolves.toBe(
      "context",
    );
    expect(createAgentTaskContext).toHaveBeenCalledWith(
      deps.database,
      actor,
      "mcp",
    );
  });

  it.each([
    undefined,
    { isActive: false, mustChangePassword: false },
    { isActive: true, mustChangePassword: true },
  ])("rejects %j", async (actor) => {
    await expect(
      createAgentReadContext(dependencies(actor), identity),
    ).rejects.toMatchObject({ code: "invalid_token", status: 401 });
  });
});

describe("respondAgentRead", () => {
  it("wraps a result in the envelope", () => {
    const result = { items: [] } as unknown as PagesAgentReadResponse["result"];
    expect(respondAgentRead(result)).toEqual({ apiVersion: "1", result });
  });

  it("rejects an oversized response", () => {
    const result = {
      text: "x".repeat(PAGES_AGENT_LIMITS.responseBytes),
    } as unknown as PagesAgentReadResponse["result"];
    expect(() => respondAgentRead(result)).toThrow(
      expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }),
    );
  });
});
