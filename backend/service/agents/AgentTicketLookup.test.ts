import { describe, expect, it, vi } from "vitest";

import {
  agentTicketCursorId,
  agentTicketLink,
  requireAgentTicket,
} from "./AgentTicketLookup";

import type { AgentTaskContext } from "./AgentTaskAccess";

describe("AgentTicketLookup", () => {
  it("reads by id or by key", async () => {
    const getById = vi.fn(async () => ({ id: "a" }));
    const getByKey = vi.fn(async () => ({ id: "b" }));
    const context = {
      actor: { id: "u" },
      tasks: { getById, getByKey },
    } as unknown as AgentTaskContext;

    await expect(requireAgentTicket(context, { id: "a" })).resolves.toEqual({
      id: "a",
    });
    await expect(requireAgentTicket(context, { key: "T-1" })).resolves.toEqual({
      id: "b",
    });
    expect(getById).toHaveBeenCalledWith(context.actor, "a");
    expect(getByKey).toHaveBeenCalledWith(context.actor, "T-1");
  });

  it("builds link and cursor id", () => {
    expect(agentTicketLink("T-1")).toBe("/tasks/T-1");
    expect(agentTicketCursorId({ id: "x", number: 12 })).toBe("0000000012:x");
  });
});
