import { expect, it, vi } from "vitest";

import { AgentProfileReadService } from "./AgentProfileReadService";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const mocks = vi.hoisted(() => ({
  canRead: vi.fn((id: string) => id !== "secret"),
  access: { isAdministrator: true, hiddenFields: ["f"] },
  accessInput: vi.fn(),
  repository: doubleOf<Record<string, unknown>>({}),
}));

vi.mock("@/backend/database/repositories/AuthorizationRepository", () => ({
  AuthorizationRepository: class {
    public constructor() {
      Object.assign(this, mocks.repository);
    }
  },
}));
vi.mock("@/backend/service/agents/AgentTransactionScope", () => ({
  agentTransactionScope: (transaction: unknown) => transaction,
}));
vi.mock("./AgentProfileAccess", () => ({
  AgentProfileAccess: class {
    public readonly hiddenFields = mocks.access.hiddenFields;
    public constructor(input: unknown, channel: string) {
      mocks.accessInput(input, channel);
    }
    public get isAdministrator(): boolean {
      return mocks.access.isAdministrator;
    }
    /** Delegates to the test double. */
    public canRead(id: string): boolean {
      return mocks.canRead(id);
    }
  },
}));
vi.mock("./AgentProfileText", () => ({
  readableDocument: (text: string) => `doc:${text}`,
  summarizeInstructions: (text: string) => `sum:${text}`,
}));

const users = [
  { id: "b", displayName: "Bea", isAgent: true },
  { id: "a", displayName: "Ann", isAgent: true },
  { id: "a2", displayName: "Ann", isAgent: true },
  { id: "human", displayName: "Hans" },
  { id: "secret", displayName: "Hidden", isAgent: true },
  { id: "noaccount", displayName: "Zed", isAgent: true },
];
const employees = ["a", "a2", "b", "secret", "noaccount"].map((userId) => ({
  userId,
  instructions: `i-${userId}`,
  soul: `s-${userId}`,
  connectionId: "c",
  model: "m",
  reasoningEffort: "low",
  access: "yolo",
}));
const accounts = [
  { userId: "reader", departments: [] },
  { userId: "a", departments: ["d1"], role: { name: "Role" } },
  { userId: "a2", departments: [], role: null },
  { userId: "b", departments: ["d2"], role: undefined },
  { userId: "secret", departments: [] },
];
const groups = [
  {
    id: "g1",
    name: "G1",
    memberIds: ["a", "reader", "gone"],
    leaderIds: ["a"],
  },
  { id: "g2", name: "G2", memberIds: ["b"] },
];

function arrange(isAdministrator = true): AgentProfileReadService {
  mocks.access.isAdministrator = isAdministrator;
  mocks.canRead.mockImplementation(
    (id: string) => id !== "secret" && id !== "noaccount",
  );
  const profileLoads = {
    projectsByUser: async () =>
      new Map([
        ["a", [{ id: "p1" }]],
        ["b", [{ id: "p2" }]],
      ]),
    activeChats: async () => new Map([["a", 2]]),
    runningSteps: async () => new Map([["a", [{ id: "step" }]]]),
    openTicketCounts: async () => new Map([["a", 3]]),
    lastActivity: async () => new Map([["a", "2026-01-01"]]),
    openTickets: async () => [{ key: "t" }],
  };
  mocks.repository["snapshot"] = async () => ({
    accounts,
    departments: [
      { id: "d1", name: "Dept" },
      { id: "d3", name: "Other" },
    ],
  });
  mocks.repository["users"] = () => ({ findAll: async () => users });
  mocks.repository["groups"] = () => ({ findAll: async () => groups });
  mocks.repository["employees"] = () => ({
    employees: () => ({ list: async () => employees }),
    identities: () => ({ jobTitles: async () => new Map([["b", "Title"]]) }),
    profileLoads: () => profileLoads,
  });
  const database = {
    readTransaction: async (work: (transaction: unknown) => Promise<unknown>) =>
      work({}),
  };
  const describe = vi.fn(async () => ({ provider: "claude_code" }));
  return new AgentProfileReadService(
    doubleOf<never>({
      database,
      models: { describe },
    }),
  );
}

it("lists readable agents sorted and paged", async () => {
  const service = arrange();

  const first = await service.list("reader", { limit: 1 });
  const second = await service.list("reader", { cursor: "1", limit: 1 });
  const all = await service.list("reader", {});

  expect(first).toMatchObject({ total: 3, nextCursor: "1" });
  expect(first.agents[0]).toMatchObject({
    id: "a",
    role: "Role",
    summary: "sum:i-a",
    activeChats: 2,
    runningSteps: 1,
    openTickets: 3,
    hiddenFields: ["f"],
    departments: [{ id: "d1", name: "Dept" }],
    groups: [{ id: "g1", name: "G1" }],
    model: { provider: "claude_code", model: "m" },
  });
  expect(second.agents[0]).toMatchObject({
    id: "a2",
    role: null,
    activeChats: 0,
    runningSteps: 0,
    openTickets: 0,
  });
  expect(all.nextCursor).toBeNull();
  expect(all.agents.map((agent) => agent.id)).toEqual(["a", "a2", "b"]);
});

it("filters by group, department and project", async () => {
  const service = arrange();

  const ids = async (
    query: Parameters<typeof service.list>[1],
  ): Promise<string[]> =>
    (await service.list("reader", query)).agents.map((agent) => agent.id);

  expect(await ids({ groupId: "g1" })).toEqual(["a"]);
  expect(await ids({ departmentId: "d2" })).toEqual(["b"]);
  expect(await ids({ projectId: "p2" })).toEqual(["b"]);
  expect(await ids({ projectId: "none" })).toEqual([]);
});

it("rejects bad cursors and limits", async () => {
  const service = arrange();

  await expect(service.list("reader", { cursor: "x" })).rejects.toMatchObject({
    code: "invalid_request",
  });
  await expect(service.list("reader", { limit: 0 })).rejects.toMatchObject({
    code: "invalid_request",
  });
  await expect(service.list("reader", { limit: 1.5 })).rejects.toMatchObject({
    code: "invalid_request",
  });
  await expect(
    service.list("reader", { limit: 100_000 }),
  ).rejects.toMatchObject({ code: "invalid_request" });
});

it("refuses an unknown reader", async () => {
  await expect(arrange().list("nobody", {})).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("reads one agent in detail", async () => {
  const service = arrange();

  const detail = await service.read("reader", "a");
  const bare = await service.read("reader", "b");

  expect(detail).toMatchObject({
    id: "a",
    agentMd: "doc:i-a",
    soulMd: "doc:s-a",
    projects: [{ id: "p1" }],
    accessLevel: "yolo",
    voice: null,
    load: {
      activeChats: 2,
      runningSteps: [{ id: "step" }],
      openTickets: [{ key: "t" }],
    },
    lastActiveAt: "2026-01-01",
  });
  expect(bare).toMatchObject({
    role: "Title",
    lastActiveAt: null,
    load: { activeChats: 0, runningSteps: [] },
  });
  expect((await service.read("reader", "a2")).projects).toEqual([]);
});

it("refuses to read unknown, hidden or incomplete agents", async () => {
  const service = arrange();

  await expect(service.read("reader", "human")).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.read("reader", "secret")).rejects.toMatchObject({
    code: "forbidden",
  });
  mocks.canRead.mockReturnValue(true);
  await expect(service.read("reader", "noaccount")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("reads a group", async () => {
  const service = arrange();

  expect(await service.group("reader", "g1")).toEqual({
    id: "g1",
    name: "G1",
    leaders: [{ id: "a", displayName: "Ann" }],
    members: [{ id: "a", displayName: "Ann", isAgent: true }],
  });
  expect((await service.group("reader", "g2")).leaders).toEqual([]);
});

it("guards groups for non-administrators", async () => {
  const service = arrange(false);

  await expect(service.group("reader", "nope")).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.group("reader", "g2")).rejects.toMatchObject({
    code: "forbidden",
  });
  expect((await service.group("reader", "g1")).id).toBe("g1");
});

it("lists the agents of a group for leaders and administrators", async () => {
  const admin = arrange();
  expect(
    (await admin.groupAgents("reader", "g1")).agents.map((agent) => agent.id),
  ).toEqual(["a"]);
  await expect(admin.groupAgents("reader", "nope")).rejects.toMatchObject({
    code: "not_found",
  });

  const person = arrange(false);
  await expect(person.groupAgents("reader", "g1")).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(person.groupAgents("reader", "g2")).rejects.toMatchObject({
    code: "forbidden",
  });
  expect((await person.groupAgents("a", "g1")).total).toBe(1);
});

it("passes the channel to the access rules", async () => {
  const service = arrange().forChannel("mcp");

  await service.list("reader", {});

  expect(mocks.accessInput).toHaveBeenLastCalledWith(expect.anything(), "mcp");
});
