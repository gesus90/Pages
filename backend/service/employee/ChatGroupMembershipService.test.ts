import { expect, it, vi } from "vitest";
import { z } from "zod";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import {
  ChatGroupMembershipService,
  type ChatGroupMembershipDependencies,
} from "./ChatGroupMembershipService";

import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

const at = new Date("2026-01-01T00:00:00.000Z");

function user(id: string, extra: Partial<User> = {}): User {
  return {
    id,
    displayName: `Name ${id}`,
    username: id,
    ...extra,
  } as unknown as User;
}

const viewer = user("me");
const agent = user("ag", { isAgent: true, avatarColor: "red" });
const human = user("hu", {
  avatarType: "image",
  avatarImageUrl: "/a.png",
});
const imageless = user("im", { avatarType: "image" });
const people = new Map([viewer, agent, human, imageless].map((u) => [u.id, u]));

interface Setup {
  service: ChatGroupMembershipService;
  d: {
    memberIds: string[];
    owners: Set<string>;
    stopAnswer: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    postSystemLine: ReturnType<typeof vi.fn>;
    removeMember: ReturnType<typeof vi.fn>;
    removeGroup: ReturnType<typeof vi.fn>;
    session: { sessionId: string } | null;
    models: {
      agentId: string;
      connectionId: string;
      model: string;
      reasoningEffort: string | null;
    }[];
    describe: ReturnType<typeof vi.fn>;
    groupsRemoveMember: ReturnType<typeof vi.fn>;
    controllersReplace: ReturnType<typeof vi.fn>;
    controllersRemove: ReturnType<typeof vi.fn>;
    chatModelsRemove: ReturnType<typeof vi.fn>;
    removeForChat: ReturnType<typeof vi.fn>;
    groupsRemove: ReturnType<typeof vi.fn>;
    sessionRemove: ReturnType<typeof vi.fn>;
    jobTitles: Map<string, string>;
  };
}

function setup(hasClock = true): Setup {
  const d: Setup["d"] = {
    memberIds: ["me", "ag", "hu", "im", "ghost"],
    owners: new Set(["me"]),
    stopAnswer: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    postSystemLine: vi.fn(async () => undefined),
    removeMember: vi.fn(async () => undefined),
    removeGroup: vi.fn(async () => undefined),
    session: { sessionId: "s1" },
    models: [],
    describe: vi.fn(async () => ({ modelName: "Model", provider: "unknown" })),
    groupsRemoveMember: vi.fn(async () => undefined),
    controllersReplace: vi.fn(async () => undefined),
    controllersRemove: vi.fn(async () => undefined),
    chatModelsRemove: vi.fn(async () => undefined),
    removeForChat: vi.fn(async () => undefined),
    groupsRemove: vi.fn(async () => undefined),
    sessionRemove: vi.fn(async () => undefined),
    jobTitles: new Map([["ag", "Helper"]]),
  };
  const dependencies = {
    store: {
      sessionControllers: () => ({
        list: async () => ["hu"],
        replace: d.controllersReplace,
        remove: d.controllersRemove,
      }),
      identities: () => ({ jobTitles: async () => d.jobTitles }),
      chatModels: () => ({
        forChat: async () => d.models,
        remove: d.chatModelsRemove,
        removeForChat: d.removeForChat,
      }),
      groups: () => ({
        removeMember: d.groupsRemoveMember,
        remove: d.groupsRemove,
      }),
      conversations: () => ({ find: async () => d.session }),
      chatSessions: () => ({ remove: d.sessionRemove }),
    },
    users: { findById: async (id: string) => people.get(id) ?? null },
    access: {
      isOwner: async (account: User) => d.owners.has(account.id),
      groupMembers: async () => d.memberIds,
      canControlGroup: vi.fn(),
    },
    conversations: {
      removeMember: d.removeMember,
      removeGroup: d.removeGroup,
      postSystemLine: d.postSystemLine,
    },
    lifecycle: { close: d.close },
    models: { describe: d.describe },
    stopAnswer: d.stopAnswer,
    ...(hasClock ? { now: () => at } : {}),
  } as unknown as ChatGroupMembershipDependencies;
  return { service: new ChatGroupMembershipService(dependencies), d };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof AgentEmployeeError ? error.code : "other";
  }
  return undefined;
}

it("lists members with their roles and models", async () => {
  const { service, d } = setup();
  d.models = [
    { agentId: "ag", connectionId: "c", model: "m", reasoningEffort: "low" },
  ];
  d.describe.mockResolvedValueOnce({ modelName: "Model", provider: "openai" });

  const view = await service.members(viewer, "g1");

  expect(view.groupId).toBe("g1");
  expect(view.canManage).toBe(true);
  expect(view.members.map((member) => member.id)).toEqual([
    "me",
    "ag",
    "hu",
    "im",
  ]);
  expect(view.members[1]).toMatchObject({
    kind: "agent",
    role: "Helper",
    color: "red",
    canControl: false,
    model: { name: "Model", provider: "openai", modelId: "m" },
  });
  expect(view.members[2]).toMatchObject({
    kind: "human",
    role: "",
    avatarImageUrl: "/a.png",
    canControl: true,
    color: null,
  });
  expect(view.members[3]).toMatchObject({ avatarImageUrl: null });
  expect(view.members[0]).toMatchObject({ isOwner: true, canControl: true });
});

it("names an unknown provider as null and a missing job title as empty", async () => {
  const { service, d } = setup();
  d.jobTitles = new Map();
  d.models = [
    { agentId: "ag", connectionId: "c", model: "m", reasoningEffort: null },
  ];

  const view = await service.members(viewer, "g1");

  expect(view.members[1]).toMatchObject({
    role: "",
    model: { provider: null, reasoningEffort: null },
  });
});

it("rejects a malformed group identifier", async () => {
  const { service } = setup();

  expect(await codeOf(service.members(viewer, "bad id"))).toBe("invalidInput");
  expect(await codeOf(service.members(viewer, 4))).toBe("invalidInput");
});

it("saves controllers among the human members", async () => {
  const { service, d } = setup();

  const view = await service.saveControllers(viewer, "g1", ["hu", "me", "hu"]);

  expect(d.controllersReplace).toHaveBeenCalledWith("g1", {
    userIds: ["hu"],
    at: at.toISOString(),
  });
  expect(view.groupId).toBe("g1");
});

it("refuses invalid controllers and non-owners", async () => {
  const { service, d } = setup();

  expect(await codeOf(service.saveControllers(viewer, "g1", "hu"))).toBe(
    "invalidInput",
  );
  expect(
    await codeOf(
      service.saveControllers(
        viewer,
        "g1",
        Array.from({ length: 501 }, () => "a"),
      ),
    ),
  ).toBe("invalidInput");
  expect(await codeOf(service.saveControllers(viewer, "g1", ["ag"]))).toBe(
    "invalidInput",
  );
  expect(await codeOf(service.saveControllers(viewer, "g1", ["ghost"]))).toBe(
    "invalidInput",
  );
  expect(await codeOf(service.saveControllers(viewer, "g1", ["other"]))).toBe(
    "invalidInput",
  );
  d.owners.clear();
  expect(await codeOf(service.saveControllers(viewer, "g1", []))).toBe(
    "forbidden",
  );
});

it("removes an agent with its session and announces it", async () => {
  const { service, d } = setup();

  await service.removeMember(viewer, "g1", "ag");

  expect(d.stopAnswer).toHaveBeenCalledWith(viewer, "g1", "ag");
  expect(d.chatModelsRemove).toHaveBeenCalled();
  expect(d.close).toHaveBeenCalledWith(agent, "s1", { isAborted: true });
  expect(d.groupsRemoveMember).toHaveBeenCalledWith("me", "g1", "ag");
  expect(d.controllersRemove).toHaveBeenCalledWith("g1", "ag");
  expect(d.removeMember).toHaveBeenCalled();
  expect(d.postSystemLine.mock.calls[0]?.[1].text).toContain("Name ag");
});

it("removes an unknown member by its id", async () => {
  const { service, d } = setup();

  await service.removeMember(viewer, "g1", "ghost");

  expect(d.postSystemLine.mock.calls[0]?.[1].text).toContain("ghost");
  expect(d.close).not.toHaveBeenCalled();
});

it("ignores a removal of a non-member and refuses the creator", async () => {
  const { service, d } = setup();

  await service.removeMember(viewer, "g1", "outsider");
  expect(d.groupsRemoveMember).not.toHaveBeenCalled();
  expect(await codeOf(service.removeMember(viewer, "g1", "me"))).toBe(
    "invalidInput",
  );
});

it("logs failures while closing an agent and announcing", async () => {
  const { service, d } = setup();
  d.stopAnswer.mockRejectedValueOnce(new Error("stop"));
  d.close.mockRejectedValueOnce(new Error("close"));
  d.postSystemLine.mockRejectedValueOnce(new Error("post"));

  await service.removeMember(viewer, "g1", "ag");

  expect(mocks.logged).toHaveBeenCalledTimes(3);
  expect(d.sessionRemove).toHaveBeenCalledWith("s1");
});

it("closes an agent without a session", async () => {
  const { service, d } = setup();
  d.session = null;

  await service.removeMember(viewer, "g1", "ag");

  expect(d.close).not.toHaveBeenCalled();
});

it("dissolves the group for every agent", async () => {
  const { service, d } = setup();

  await service.dissolve(viewer, "g1");

  expect(d.close).toHaveBeenCalledTimes(1);
  expect(d.removeForChat).toHaveBeenCalledWith("group", "g1");
  expect(d.groupsRemove).toHaveBeenCalledWith("me", "g1");
  expect(d.removeGroup).toHaveBeenCalledWith(viewer, "g1");
});

it("uses the system clock without an injected one", async () => {
  const { service, d } = setup(false);

  await service.saveControllers(viewer, "g1", []);

  const saved = z
    .object({ at: z.string() })
    .parse(d.controllersReplace.mock.calls[0]?.[1]);
  expect(Date.parse(saved.at)).toBeGreaterThan(at.getTime());
});
