import { describe, expect, it, vi } from "vitest";

import {
  requireAgentAdministrator,
  requireAgentConnection,
} from "./AgentServiceAccess";

import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AccountAccess } from "@/definition/Authorization";

describe("requireAgentAdministrator", () => {
  it("accepts an agent with administrator rights", () => {
    const actor = {
      isAgent: true,
      isActive: true,
      hasAgentAdministratorRights: true,
    } as unknown as AccountAccess;
    expect(() => requireAgentAdministrator(actor)).not.toThrow();
  });

  it("rejects an agent without administrator rights", () => {
    const actor = {
      isAgent: true,
      isActive: true,
      hasAgentAdministratorRights: false,
    } as unknown as AccountAccess;
    expect(() => requireAgentAdministrator(actor)).toThrow();
  });
});

describe("requireAgentConnection", () => {
  it("returns an existing connection", async () => {
    const connection = { id: "c1" };
    const repository = {
      find: vi.fn(async () => connection),
    } as unknown as AgentConnectionRepository;
    await expect(requireAgentConnection(repository, "c1")).resolves.toBe(
      connection,
    );
  });

  it("rejects a missing connection", async () => {
    const repository = {
      find: vi.fn(async () => null),
    } as unknown as AgentConnectionRepository;
    await expect(requireAgentConnection(repository, "c1")).rejects.toThrow(
      "The connection does not exist.",
    );
  });
});
