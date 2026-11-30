import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isAdministrator: vi.fn(),
  canSee: vi.fn(),
  canSelect: vi.fn(),
  snapshot: vi.fn(),
  findAllGroups: vi.fn(),
  findUser: vi.fn(),
}));

vi.mock("@/backend/auth/McpActorContext", () => ({
  accountForChannel: (account: unknown) => account,
  agentChannelPolicy: () => ({ actor: "agent" }),
}));
vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public readonly isAdministrator = mocks.isAdministrator;
    public readonly canSee = mocks.canSee;
  },
}));
vi.mock("@/backend/auth/TicketDepartmentPolicy", () => ({
  TicketDepartmentPolicy: class {
    public readonly canSelect = mocks.canSelect;
  },
}));
vi.mock("@/backend/database/repositories/AuthorizationRepository", () => ({
  AuthorizationRepository: class {
    public readonly snapshot = mocks.snapshot;
    /** Mirrors the repository accessor for groups. */
    public groups(): { findAll: typeof mocks.findAllGroups } {
      return { findAll: mocks.findAllGroups };
    }
  },
}));
vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public readonly findById = mocks.findUser;
  },
}));

import { readAgentDirectory } from "./AgentDirectoryService";

import type { AgentTaskContext } from "./AgentTaskAccess";

interface TestPerson {
  readonly userId: string;
  readonly isActive: boolean;
  readonly departments: readonly string[];
}

const people: readonly TestPerson[] = [
  { userId: "self", isActive: true, departments: ["d-person"] },
  { userId: "inactive", isActive: false, departments: [] },
  { userId: "seen", isActive: true, departments: [] },
  { userId: "hidden", isActive: true, departments: [] },
  { userId: "gone", isActive: true, departments: [] },
];

const ownAccount = { departments: ["d-member"] };

const context = {
  actor: { id: "self" },
  channel: "mcp",
  database: {},
  projects: {
    authorizationFacts: async () => ({ account: ownAccount }),
    findAll: async () => [{ id: "p1" }],
  },
  tasks: {
    findAssigneesByProjects: async () => new Map([["p1", [{ id: "self" }]]]),
  },
} as unknown as AgentTaskContext;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.snapshot.mockResolvedValue({
    accounts: people,
    departments: [
      { id: "d-admin", name: "A" },
      { id: "d-member", name: "M" },
      { id: "d-select", name: "S" },
      { id: "d-person", name: "P" },
      { id: "d-none", name: "N" },
    ],
  });
  mocks.findAllGroups.mockResolvedValue([
    { id: "g1", name: "G1", memberIds: ["seen", "hidden"] },
    { id: "g2", name: "G2", memberIds: ["hidden"] },
  ]);
  mocks.canSee.mockImplementation(
    (...call: [unknown, TestPerson]) =>
      call[1].userId === "seen" || call[1].userId === "gone",
  );
  mocks.canSelect.mockImplementation(
    (...call: [unknown, string]) => call[1] === "d-select",
  );
  mocks.findUser.mockImplementation(async (id: string) =>
    id === "gone" ? null : { id, displayName: `Name ${id}` },
  );
});

describe("readAgentDirectory", () => {
  it("limits people, groups and departments to what the actor may see", async () => {
    mocks.isAdministrator.mockReturnValue(false);
    const directory = await readAgentDirectory(context);
    expect(directory.people.map(({ id }) => id)).toEqual(["self", "seen"]);
    expect(directory.people[0]?.departments).toEqual([
      { id: "d-person", name: "P" },
    ]);
    expect(directory.people[1]?.groups).toEqual([{ id: "g1", name: "G1" }]);
    expect(directory.groups).toEqual([
      { id: "g1", name: "G1", memberIds: ["seen"] },
    ]);
    expect(directory.departments.map(({ id }) => id)).toEqual([
      "d-member",
      "d-select",
      "d-person",
    ]);
  });

  it("shows every group and department to an administrator", async () => {
    mocks.isAdministrator.mockReturnValue(true);
    const directory = await readAgentDirectory(context);
    expect(directory.groups.map(({ id }) => id)).toEqual(["g1", "g2"]);
    expect(directory.groups[1]?.memberIds).toEqual([]);
    expect(directory.departments).toHaveLength(5);
  });
});
