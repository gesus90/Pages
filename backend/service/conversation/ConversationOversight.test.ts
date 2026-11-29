import { expect, it, vi } from "vitest";

import { CAPABILITY } from "@/definition/Authorization";

import { ConversationOversight } from "./ConversationOversight";

import type { Mock } from "vitest";
import type { AgentConversationRecord } from "@/backend/database/repositories/conversation/ConversationAgentChatRepository";
import type { ConversationOversightDependencies } from "./ConversationOversight";
import type { AccountAccess } from "@/definition/Authorization";
import type { User } from "@/definition/User";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function accountOf(
  userId: string,
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return {
    userId,
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: userId,
    lastName: "",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

const viewer = doubleOf<User>({ id: "boss" });
const record: AgentConversationRecord = {
  id: "conv-1",
  kind: "direct",
  name: "x",
  lastActivityAt: "t",
};

type Mocked<Dependency> = {
  readonly [Key in keyof Dependency]: Dependency[Key] extends (
    ...args: infer Args
  ) => infer Result
    ? Mock<(...args: Args) => Result>
    : never;
};

type Dependencies = ConversationOversightDependencies;

interface Harness {
  readonly oversight: ConversationOversight;
  readonly chat: Mocked<Dependencies["chat"]>;
  readonly reader: Mocked<Dependencies["reader"]>;
}

function setup(
  accounts: AccountAccess[],
  members: string[] = ["bot"],
): Harness {
  const chat: Mocked<Dependencies["chat"]> = {
    listAgentOnly: vi.fn<Dependencies["chat"]["listAgentOnly"]>(async () => [
      record,
    ]),
    findAgentOnly: vi.fn<Dependencies["chat"]["findAgentOnly"]>(
      async () => record,
    ),
    projectMemberIds: vi.fn<Dependencies["chat"]["projectMemberIds"]>(
      async () => ["bot"],
    ),
  };
  const reader: Mocked<Dependencies["reader"]> = {
    inspect: vi.fn<Dependencies["reader"]["inspect"]>(async () => []),
    inspectHistory: vi.fn<Dependencies["reader"]["inspectHistory"]>(
      async () => ({
        conversationId: "conv-1",
        messages: [],
        hasMore: false,
      }),
    ),
    inspectAgentAnswer: vi.fn<Dependencies["reader"]["inspectAgentAnswer"]>(
      async () => null,
    ),
    memberIds: vi.fn<Dependencies["reader"]["memberIds"]>(async () => members),
  };
  const dependencies = doubleOf<ConversationOversightDependencies>({
    authorization: {
      snapshot: vi.fn(async () => ({ roles: [], departments: [], accounts })),
    },
    chat,
    reader,
  });
  return { oversight: new ConversationOversight(dependencies), chat, reader };
}

const admin = accountOf("boss", { isAdmin: true, mode: "admin" });
const agent = accountOf("bot", { isAgent: true, departments: ["d1"] });

it("lists everything for an administrator", async () => {
  const { oversight, chat, reader } = setup([admin, agent]);

  const options = { withMessages: () => false };

  await oversight.views(viewer, options);

  expect(chat.listAgentOnly).toHaveBeenCalledWith(null, 200);
  expect(reader.inspect).toHaveBeenCalledWith(viewer, [record], options);
});

it("lists the conversations with the default options", async () => {
  const { oversight, reader } = setup([admin, agent]);

  await oversight.views(viewer);

  expect(reader.inspect).toHaveBeenCalledWith(viewer, [record], {});
});

it("shows nothing to an unknown, inactive or agent account", async () => {
  for (const accounts of [
    [agent],
    [accountOf("boss", { isActive: false })],
    [accountOf("boss", { isAgent: true })],
  ]) {
    const { oversight, chat } = setup(accounts);

    expect(await oversight.views(viewer)).toEqual([]);
    expect(await oversight.canOversee(viewer, "conv-1")).toBe(false);
    expect(chat.listAgentOnly).not.toHaveBeenCalled();
  }
});

it("limits a department head to the agents of the department", async () => {
  const head = accountOf("boss", { managedDepartments: ["d1"] });
  const { oversight, chat } = setup([
    head,
    agent,
    accountOf("off", { isAgent: true, isActive: false, departments: ["d1"] }),
    accountOf("other", { isAgent: true, departments: ["d2"] }),
    accountOf("person", { departments: ["d1"] }),
  ]);
  chat.projectMemberIds.mockResolvedValue([]);

  await oversight.views(viewer);

  expect(chat.listAgentOnly).toHaveBeenCalledWith(["bot"], 200);
});

it("limits a project manager to the agents of the projects", async () => {
  const manager = accountOf("boss", {
    role: {
      id: "r",
      name: "r",
      rank: 1,
      departmentBound: false,
      permissions: [CAPABILITY.MANAGE_PROJECTS],
    },
  });
  const { oversight, chat } = setup([
    manager,
    accountOf("bot", { isAgent: true }),
  ]);

  await oversight.views(viewer);

  expect(chat.listAgentOnly).toHaveBeenCalledWith(["bot"], 200);
});

it("shows nothing to someone who leads no agent", async () => {
  const { oversight, chat } = setup([accountOf("boss"), agent]);
  chat.projectMemberIds.mockResolvedValue([]);

  expect(await oversight.views(viewer)).toEqual([]);
});

it("lets an administrator oversee any existing conversation", async () => {
  const { oversight, chat, reader } = setup([admin, agent]);

  expect(await oversight.canOversee(viewer, "conv-1")).toBe(true);

  expect(reader.memberIds).not.toHaveBeenCalled();
  chat.findAgentOnly.mockResolvedValue(null);
  expect(await oversight.canOversee(viewer, "conv-1")).toBe(false);
});

it("lets a leader oversee a conversation with an agent they lead", async () => {
  const head = accountOf("boss", { managedDepartments: ["d1"] });
  const led = setup([head, agent], ["bot"]);
  const foreign = setup([head, agent], ["someone"]);

  expect(await led.oversight.canOversee(viewer, "conv-1")).toBe(true);
  expect(await foreign.oversight.canOversee(viewer, "conv-1")).toBe(false);
});

it("rejects a malformed conversation ID", async () => {
  const { oversight } = setup([admin, agent]);

  await expect(oversight.canOversee(viewer, "")).rejects.toThrow("invalid");
});

it("reads a page of history of an overseen conversation", async () => {
  const { oversight, reader } = setup([admin, agent]);

  await oversight.history(viewer, "conv-1", "m5");

  expect(reader.inspectHistory).toHaveBeenCalledWith("conv-1", "m5");
});

it("answers not_found for history of a conversation not overseen", async () => {
  const { oversight } = setup([accountOf("boss")]);

  await expect(oversight.history(viewer, "conv-1", null)).rejects.toThrow(
    "not_found",
  );
});

it("reads the stored answer of an overseen message", async () => {
  const { oversight, reader } = setup([admin, agent]);

  expect(await oversight.agentAnswer(viewer, "conv-1", "m1")).toBeNull();
  expect(reader.inspectAgentAnswer).toHaveBeenCalledWith("conv-1", "m1");
});

it("answers not_found for an answer of a conversation not overseen", async () => {
  const { oversight } = setup([accountOf("boss")]);

  await expect(oversight.agentAnswer(viewer, "conv-1", "m1")).rejects.toThrow(
    "not_found",
  );
});
