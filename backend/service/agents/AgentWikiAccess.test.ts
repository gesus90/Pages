import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAgentWikiAccess } from "./AgentWikiAccess";

import type { ProjectRepository } from "@/backend/database/repositories/ProjectRepository";
import type { User } from "@/definition/User";

const hoisted = vi.hoisted(() => ({
  scope: vi.fn(),
  account: vi.fn(),
  projectAccess: vi.fn<(...args: unknown[]) => void>(),
  wikiAccess: vi.fn<(...args: unknown[]) => void>(),
  permission: vi.fn<(...args: unknown[]) => void>(),
}));

interface VisibilityPort {
  workItemVisibility(user: { id: string }): Promise<unknown>;
}

vi.mock("@/backend/service/project/ProjectAccessService", () => ({
  ProjectAccessService: class {
    public scope = hoisted.scope;
    public account = hoisted.account;
    public constructor(...args: unknown[]) {
      hoisted.projectAccess(...args);
    }
  },
}));
vi.mock("@/backend/service/wiki/WikiAccess", () => ({
  WikiAccess: class {
    public constructor(...args: unknown[]) {
      hoisted.wikiAccess(...args);
    }
  },
}));
vi.mock("@/backend/auth/PermissionService", () => ({
  PermissionService: class {
    public constructor(...args: unknown[]) {
      hoisted.permission(...args);
    }
  },
}));

const actor = { id: "a" } as unknown as User;
const projects = {} as unknown as ProjectRepository;

beforeEach(() => vi.clearAllMocks());

describe("createAgentWikiAccess", () => {
  it("binds the mcp policy by default", async () => {
    createAgentWikiAccess(projects, actor);
    expect(hoisted.projectAccess.mock.calls[0]?.[2]).toBe("mcp");
    const [visibility, permissions] = hoisted.wikiAccess.mock.calls[0] ?? [];
    hoisted.scope.mockResolvedValue({ visibility: "v" });
    expect(
      await (visibility as VisibilityPort).workItemVisibility({ id: "x" }),
    ).toBe("v");
    expect(permissions).toBeDefined();
    const lookup = hoisted.permission.mock.calls[0]?.[0] as (
      id: string,
    ) => unknown;
    hoisted.account.mockReturnValue("acc");
    expect(lookup("z")).toBe("acc");
    expect(hoisted.account).toHaveBeenCalledWith({ id: "z" });
  });

  it("uses the ui policy for the chat channel", () => {
    createAgentWikiAccess(projects, actor, "chat");
    expect(hoisted.projectAccess.mock.calls[0]?.[2]).toBe("ui");
  });
});
