import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentChatAccess, readAgentChatTarget } from "./AgentChatAccess";

import type { User } from "@/definition/User";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

function person(id: string, isAgent = false): User {
  return { id, isAgent } as unknown as User;
}

function setup(
  options: {
    agent?: User | null;
    employee?: object | null;
    kind?: string;
    members?: string[];
    createdBy?: string | null;
    allowed?: string[];
    session?: { sessionId: string } | null;
  } = {},
): { access: AgentChatAccess; find: ReturnType<typeof vi.fn> } {
  const find = vi.fn(async () => options.session ?? null);
  const store = {
    employees: () => ({
      find: async () =>
        options.employee === undefined ? { userId: "a" } : options.employee,
    }),
    conversations: () => ({ find }),
    sessionControllers: () => ({ list: async () => options.allowed ?? [] }),
  };
  const users = {
    findById: async () =>
      options.agent === undefined ? person("a", true) : options.agent,
  };
  const conversations = {
    findForMember: async () => ({ kind: options.kind ?? "group" }),
    createdBy: async () => options.createdBy ?? null,
    memberIds: async () => new Map([["g", options.members ?? ["v", "a"]]]),
  };
  const access = new AgentChatAccess({
    store: double(store),
    users,
    conversations: double(conversations),
  });
  return { access, find };
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof AgentEmployeeError ? error.code : "other";
  }
}

it("reads a direct target", () => {
  expect(readAgentChatTarget({ kind: "direct", agentId: "a-1" })).toEqual({
    kind: "direct",
    agentId: "a-1",
  });
});

it("reads a group target", () => {
  expect(
    readAgentChatTarget({ kind: "group", agentId: "a", conversationId: "g" }),
  ).toEqual({ kind: "group", agentId: "a", conversationId: "g" });
});

it("rejects malformed targets", () => {
  expect(() => readAgentChatTarget({ kind: "direct", agentId: 3 })).toThrow(
    AgentEmployeeError,
  );
  expect(() => readAgentChatTarget({ kind: "direct", agentId: "a b" })).toThrow(
    AgentEmployeeError,
  );
  expect(() => readAgentChatTarget({ kind: "other", agentId: "a" })).toThrow(
    AgentEmployeeError,
  );
  expect(() => readAgentChatTarget({ kind: "group", agentId: "a" })).toThrow(
    AgentEmployeeError,
  );
});

it("hides a user that is no agent", async () => {
  const { access } = setup({ agent: person("a", false) });

  expect(
    await codeOf(access.scope(person("v"), { kind: "direct", agentId: "a" })),
  ).toBe("notFound");
});

it("hides a missing user and a missing employee", async () => {
  const target = { kind: "direct", agentId: "a" } as const;

  expect(
    await codeOf(setup({ agent: null }).access.scope(person("v"), target)),
  ).toBe("notFound");
  expect(
    await codeOf(setup({ employee: null }).access.scope(person("v"), target)),
  ).toBe("notFound");
});

it("scopes a direct chat with its session", async () => {
  const { access, find } = setup({ session: { sessionId: "s" } });

  const scope = await access.scope(person("v"), {
    kind: "direct",
    agentId: "a",
  });

  expect(scope).toMatchObject({
    kind: "direct",
    chatId: "v",
    sessionId: "s",
    canControl: true,
  });
  expect(find).toHaveBeenCalledWith("a", "v", "chat");
});

it("scopes a direct chat before its first message", async () => {
  const scope = await setup().access.scope(person("v"), {
    kind: "direct",
    agentId: "a",
  });

  expect(scope.sessionId).toBeNull();
});

it("refuses a direct chat for an agent viewer", async () => {
  expect(
    await codeOf(
      setup().access.scope(person("x", true), { kind: "direct", agentId: "a" }),
    ),
  ).toBe("notFound");
});

it("scopes a group the creator controls", async () => {
  const { access, find } = setup({
    createdBy: "v",
    session: { sessionId: "s" },
  });

  const scope = await access.scope(person("v"), {
    kind: "group",
    agentId: "a",
    conversationId: "g",
  });

  expect(scope).toMatchObject({
    kind: "group",
    chatId: "g",
    sessionId: "s",
    canControl: true,
  });
  expect(find).toHaveBeenCalledWith("a", "g", "conversation");
});

it("scopes a group without a session and without control", async () => {
  const scope = await setup().access.scope(person("v"), {
    kind: "group",
    agentId: "a",
    conversationId: "g",
  });

  expect(scope).toMatchObject({ sessionId: null, canControl: false });
});

it("treats a group target without conversation as unknown", async () => {
  expect(
    await codeOf(
      setup({ kind: "direct" }).access.scope(person("v"), {
        kind: "group",
        agentId: "a",
      }),
    ),
  ).toBe("notFound");
});

it("refuses a group the agent is no member of", async () => {
  expect(
    await codeOf(
      setup({ members: ["v"] }).access.scope(person("v"), {
        kind: "group",
        agentId: "a",
        conversationId: "g",
      }),
    ),
  ).toBe("notFound");
});

it("refuses a group whose member list is missing", async () => {
  const access = new AgentChatAccess({
    store: double({
      employees: () => ({ find: async () => ({}) }),
      conversations: () => ({ find: async () => null }),
    }),
    users: { findById: async () => person("a", true) },
    conversations: double({
      findForMember: async () => ({ kind: "group" }),
      memberIds: async () => new Map(),
    }),
  });

  expect(
    await codeOf(
      access.scope(person("v"), {
        kind: "group",
        agentId: "a",
        conversationId: "g",
      }),
    ),
  ).toBe("notFound");
});

it("lets an allowed member control a group", async () => {
  const { access } = setup({ createdBy: "o", allowed: ["v"] });

  expect(await access.canControlGroup(person("v"), "g")).toBe(true);
  expect(await access.canControlGroup(person("w"), "g")).toBe(false);
});

it("never lets an agent control or own a group", async () => {
  const { access } = setup({ createdBy: "x", allowed: ["x"] });

  expect(await access.canControlGroup(person("x", true), "g")).toBe(false);
  expect(await access.isOwner(person("x", true), "g")).toBe(false);
});

it("lists the members of a group", async () => {
  const { access } = setup();

  expect(await access.groupMembers(person("v"), "g")).toEqual(["v", "a"]);
  expect(await access.groupMembers(person("v"), "other")).toEqual([]);
});

it("hides a conversation that is no group", async () => {
  expect(
    await codeOf(
      setup({ kind: "direct" }).access.groupMembers(person("v"), "g"),
    ),
  ).toBe("notFound");
});

it("refuses a group check without people", async () => {
  const { access } = setup();
  const check = (
    access as unknown as {
      requireGroupMembers: (id: string, ids: string[]) => Promise<void>;
    }
  ).requireGroupMembers("g", []);

  expect(await codeOf(check)).toBe("notFound");
});
