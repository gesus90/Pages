import { beforeEach, describe, expect, it, vi } from "vitest";

import { Database } from "@/backend/database/Database";
import { WorkItemNotFoundError } from "@/backend/error/WorkItemErrors";

import { AgentAssignmentTargetService } from "./AgentAssignmentTargetService";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentDirectory } from "./AgentDirectoryService";

const mocks = vi.hoisted(() => ({
  createContext: vi.fn(),
  readDirectory: vi.fn(),
  findEligible: vi.fn(),
  departmentChoices: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentDirectoryService", () => ({
  readAgentDirectory: mocks.readDirectory,
}));
vi.mock(import("./AgentReadContext"), async (importOriginal) => ({
  ...(await importOriginal()),
  createAgentReadContext: mocks.createContext,
}));

const IDENTITY: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: ["write"],
};

const DIRECTORY: AgentDirectory = {
  people: [
    {
      id: "p1",
      displayName: "Ann Lee",
      departments: [{ id: "d1", name: "Sales" }],
      groups: [{ id: "g1", name: "Team Ann" }],
    },
    { id: "p2", displayName: "Bob", departments: [], groups: [] },
  ],
  groups: [
    { id: "g1", name: "Team Ann", memberIds: ["p1"] },
    { id: "g2", name: "Ops", memberIds: [] },
  ],
  departments: [
    { id: "d1", name: "Sales" },
    { id: "d2", name: "Annex" },
  ],
};

function databaseFake(): Database {
  return Object.create(Database.prototype);
}

const service = new AgentAssignmentTargetService({
  database: databaseFake(),
  users: { getById: async () => null },
});

async function targetsOf(parameters: unknown): Promise<readonly string[]> {
  const response = await service.search(IDENTITY, parameters);
  const targets: unknown = Reflect.get(response.result, "targets");
  if (!Array.isArray(targets)) throw new Error("The response has no targets.");
  return targets.map(
    (target: unknown) =>
      `${String(Reflect.get(Object(target), "targetType"))}:${String(Reflect.get(Object(target), "id"))}`,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createContext.mockResolvedValue({
    tasks: {
      findEligibleAssignees: mocks.findEligible,
      departmentChoices: mocks.departmentChoices,
    },
  });
  mocks.readDirectory.mockResolvedValue(DIRECTORY);
  mocks.departmentChoices.mockResolvedValue({
    available: [{ id: "d1" }, { id: "d2" }],
  });
});

describe("search", () => {
  it("lists every visible target without a filter", async () => {
    await expect(targetsOf({})).resolves.toEqual([
      "department:d1",
      "department:d2",
      "group:g1",
      "group:g2",
      "person:p1",
      "person:p2",
    ]);
  });

  it("matches names by part of the text, ignoring case", async () => {
    await expect(targetsOf({ text: "ANN" })).resolves.toEqual([
      "department:d2",
      "group:g1",
      "person:p1",
    ]);
  });

  it("marks only exact name matches", async () => {
    const partial = await service.search(IDENTITY, { text: "Ann" });
    expect(partial.result).toMatchObject({
      targets: [
        { id: "d2", isExactMatch: false },
        { id: "g1", isExactMatch: false },
        { id: "p1", isExactMatch: false },
      ],
    });
    const exact = await service.search(IDENTITY, { text: "ann lee" });
    expect(exact.result).toMatchObject({
      targets: [{ id: "p1", isExactMatch: true, departments: [{ id: "d1" }] }],
    });
  });

  it.each(["person", "group", "department"] as const)(
    "limits the search to %s targets",
    async (targetType) => {
      const ids = await targetsOf({ targetType });
      expect(ids.every((id) => id.startsWith(targetType))).toBe(true);
      expect(ids.length).toBeGreaterThan(0);
    },
  );

  it("lists only people who may be assigned in the project", async () => {
    mocks.findEligible.mockResolvedValue([{ id: "p2" }]);
    await expect(
      targetsOf({ targetType: "person", projectId: "project" }),
    ).resolves.toEqual(["person:p2"]);
    expect(mocks.findEligible).toHaveBeenCalledTimes(1);
  });

  it("lists only departments the account may select", async () => {
    mocks.departmentChoices.mockResolvedValue({ available: [{ id: "d2" }] });
    await expect(targetsOf({ targetType: "department" })).resolves.toEqual([
      "department:d2",
    ]);
  });

  it("answers with a continuation for a long list", async () => {
    const response = await service.search(IDENTITY, { limit: 1 });
    expect(response.result).toMatchObject({ total: 6 });
    expect(Reflect.get(response.result, "nextCursor")).toEqual(
      expect.any(String),
    );
  });

  it("translates a domain error", async () => {
    mocks.readDirectory.mockRejectedValue(new WorkItemNotFoundError());
    await expect(service.search(IDENTITY, {})).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("rejects invalid parameters", async () => {
    await expect(
      service.search(IDENTITY, { targetType: "team" }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});
