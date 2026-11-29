import { expect, it, vi } from "vitest";

import {
  AgentAutomationTarget,
  AutomationTargetError,
} from "./AgentAutomationTarget";

import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { User } from "@/definition/User";

const agent = {
  id: "a1",
  displayName: "Pia",
  username: "pia",
  isAgent: true,
} as unknown as User;
const owner = {
  id: "o1",
  displayName: "Olaf",
  username: "olaf",
} as unknown as User;
const robot = {
  id: "o2",
  displayName: "Bot",
  username: "bot",
  isAgent: true,
} as unknown as User;

function setup(group: string | null): {
  target: AgentAutomationTarget;
  byName: ReturnType<typeof vi.fn>;
  shared: ReturnType<typeof vi.fn>;
} {
  const byName = vi.fn().mockResolvedValue(group);
  const shared = vi.fn().mockResolvedValue(group);
  const store = {
    conversations: () => ({ findGroupByName: byName, findSharedGroup: shared }),
  } as unknown as EmployeeStore;
  return { target: new AgentAutomationTarget(store), byName, shared };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof AutomationTargetError) return error.code;
  }
  return "none";
}

it("resolves the direct chat without a target", async () => {
  const { target } = setup(null);

  expect(await target.resolve({ agent, owner, chat: undefined })).toEqual({
    kind: "direct",
    person: owner,
  });
  expect(await target.resolve({ agent, owner, chat: "  " })).toEqual({
    kind: "direct",
    person: owner,
  });
});

it("uses an own session for owners that are no person", async () => {
  const { target } = setup(null);

  expect(await target.resolve({ agent, owner: null, chat: null })).toEqual({
    kind: "own",
  });
  expect(await target.resolve({ agent, owner: robot, chat: null })).toEqual({
    kind: "own",
  });
});

it("accepts the agent name as mention", async () => {
  const { target } = setup(null);

  expect(await target.resolve({ agent, owner, chat: "@ PIA" })).toEqual({
    kind: "direct",
    person: owner,
  });
  expect(await target.resolve({ agent, owner, chat: "@pia" })).toEqual({
    kind: "direct",
    person: owner,
  });
  expect(await codeOf(target.resolve({ agent, owner, chat: "@other" }))).toBe(
    "target_chat_invalid",
  );
});

it("resolves a group by name", async () => {
  const { target, byName } = setup("c1");

  expect(await target.resolve({ agent, owner, chat: "[[ Team ]]" })).toEqual({
    kind: "group",
    conversationId: "c1",
    name: "Team",
    person: owner,
  });
  expect(byName).toHaveBeenCalledWith("Team", ["a1", "o1"]);
  await target.resolve({ agent, owner: null, chat: "[[Team]]" });
  expect(byName).toHaveBeenLastCalledWith("Team", ["a1"]);
});

it("rejects unknown groups and malformed targets", async () => {
  const { target } = setup(null);

  expect(await codeOf(target.resolve({ agent, owner, chat: "[[Team]]" }))).toBe(
    "target_chat_not_found",
  );
  expect(await codeOf(target.resolve({ agent, owner, chat: "nonsense" }))).toBe(
    "target_chat_invalid",
  );
});

it("resolves the bound group while both still belong to it", async () => {
  const { target, shared } = setup("Team");

  expect(
    await target.resolve({ agent, owner, chat: "@x", conversationId: "c9" }),
  ).toEqual({
    kind: "group",
    conversationId: "c9",
    name: "Team",
    person: owner,
  });
  await target.resolve({
    agent,
    owner: null,
    chat: null,
    conversationId: "c9",
  });
  expect(shared).toHaveBeenLastCalledWith("c9", ["a1"]);
});

it("rejects a bound group that is no longer shared", async () => {
  const { target } = setup(null);

  expect(
    await codeOf(
      target.resolve({ agent, owner, chat: null, conversationId: "c9" }),
    ),
  ).toBe("target_chat_not_found");
});
