import { beforeEach, describe, expect, it, vi } from "vitest";

import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";

import { createStructuredImportEnvironment } from "./StructuredImportEnvironment";

import type { StructuredImportScope } from "./StructuredImportEnvironment";

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public findById = mocks.findById;
  },
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {},
}));
vi.mock("@/backend/database/repositories/agents/AgentImportRepository", () => ({
  AgentImportRepository: class {},
}));
vi.mock("@/backend/database/repositories/agents/AgentAssetRepository", () => ({
  AgentAssetRepository: class {},
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: mocks.resolve }),
}));
vi.mock("./AgentTaskAccess", () => ({
  createAgentTaskContext: () => ({ context: true }),
}));

const SCOPE: StructuredImportScope = {
  execute: vi.fn(),
  query: vi.fn(),
  transaction: vi.fn(),
  readTransaction: vi.fn(),
};

describe("createStructuredImportEnvironment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolve.mockResolvedValue({ viewer: true });
  });

  it.each([
    ["missing", null],
    ["inactive", { isActive: false, mustChangePassword: false }],
    ["password change", { isActive: true, mustChangePassword: true }],
  ])("rejects an account that is %s", async (name, user) => {
    mocks.findById.mockResolvedValue(user);
    await expect(
      createStructuredImportEnvironment(SCOPE, "u1"),
    ).rejects.toBeInstanceOf(McpAuthorizationError);
  });

  it("binds services to the scope of an active account", async () => {
    const actor = { id: "u1", isActive: true, mustChangePassword: false };
    mocks.findById.mockResolvedValue(actor);
    const environment = await createStructuredImportEnvironment(SCOPE, "u1");
    expect(environment.actor).toBe(actor);
    expect(environment.viewer).toEqual({ viewer: true });
    expect(environment.tasks).toEqual({ context: true });
    expect(mocks.findById).toHaveBeenCalledWith("u1");
  });
});
