import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentWorkspaceOperationService } from "./AgentWorkspaceOperationService";

import type { Mock } from "vitest";
import type { StoredAgentOperation } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type { AgentErrorCode } from "@/backend/error/AgentErrors";
import type { AgentIdentity } from "@/definition/McpAuthorization";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const stored = new Map<string, StoredAgentOperation>();
const insert = vi.fn();

vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      /**
       *
       */
      public async find(
        userId: string,
        operationId: string,
      ): Promise<StoredAgentOperation | null> {
        return stored.get(`${userId}/${operationId}`) ?? null;
      }

      /**
       *
       */
      public async insert(
        userId: string,
        operationId: string,
        value: StoredAgentOperation,
      ): Promise<void> {
        insert(userId, operationId, value);
        stored.set(`${userId}/${operationId}`, value);
      }
    },
  }),
);

const identity = { userId: "user-1" } as unknown as AgentIdentity;

function view(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "w-1",
    name: "Name",
    path: "/work/a",
    projectId: "p-1",
    projectName: "Project",
    github: null,
    revision: 3,
    isUsable: true,
    reason: null,
    canManage: true,
    ...overrides,
  };
}

type Journal = (transaction: object, workspace: object) => Promise<void>;

type SaveCall = [
  string,
  string | null,
  { projectId: string; revision?: number },
  Journal,
];

interface Fixture {
  readonly service: AgentWorkspaceOperationService;
  readonly workspaces: {
    readonly read: Mock;
    readonly list: Mock;
    readonly save: Mock<(...call: SaveCall) => Promise<string>>;
    readonly remove: Mock;
    readonly requireManagement: Mock;
  };
}

function fixture(): Fixture {
  const workspaces = {
    read: vi.fn(async () => view()),
    list: vi.fn(async () => [view(), view({ id: "w-2" })]),
    save: vi.fn(async (...call: SaveCall) => {
      const [, id, input, journal] = call;
      await journal(
        {},
        {
          id: id ?? "new-id",
          projectId: input.projectId,
          revision: (input.revision ?? 0) + 1,
        },
      );
      return id ?? "new-id";
    }),
    remove: vi.fn(async (...call: [string, string, number, Journal]) => {
      const [, id, , journal] = call;
      return journal({}, { id, projectId: "p-1", revision: 4 });
    }),
    requireManagement: vi.fn(async () => {}),
  };
  const database = {
    transaction: vi.fn(async (work: (transaction: object) => unknown) =>
      work({}),
    ),
  };
  const dependencies: unknown = { database, workspaces };
  const service = new AgentWorkspaceOperationService(dependencies as never);
  return { service, workspaces };
}

const create = {
  operationId: "op-1",
  name: "New",
  path: "/work/new",
  projectId: "p-1",
};

beforeEach(() => {
  stored.clear();
  insert.mockClear();
});

describe("AgentWorkspaceOperationService reads", () => {
  it("ignores operations of other services", async () => {
    const { service } = fixture();
    expect(await service.handle(identity, "tickets.list", {})).toBeNull();
  });

  it("reads one workspace", async () => {
    const { service } = fixture();
    const response = await service.handle(identity, "workspaces.read", {
      workspaceId: "w-1",
    });
    expect(response).toMatchObject({
      result: { workspace: { id: "w-1", unavailableReason: null } },
    });
  });

  it.each<[AgentErrorCode | null, string | null]>([
    ["workspace_access_denied", "project_unavailable"],
    ["workspace_project_unsupported", "github_link_missing"],
    ["workspace_path_invalid", "path_invalid"],
    ["workspace_path_changed", "path_changed"],
    ["workspace_path_outside_roots", "path_not_allowed"],
    ["workspace_not_found", "path_unavailable"],
  ])("maps the reason %s to %s", async (reason, expected) => {
    const { service, workspaces } = fixture();
    workspaces.read.mockResolvedValue(view({ reason }));
    const response = await service.handle(identity, "workspaces.read", {
      workspaceId: "w-1",
    });
    expect(response).toMatchObject({
      result: { workspace: { unavailableReason: expected } },
    });
  });

  it("lists with defaults and pages with a cursor", async () => {
    const { service, workspaces } = fixture();
    const first = await service.handle(identity, "workspaces.list", {
      limit: 1,
    });
    expect(first).toMatchObject({ result: { total: 2 } });
    const cursor = (first as { result: { nextCursor: string } }).result
      .nextCursor;
    const second = await service.handle(identity, "workspaces.list", {
      limit: 1,
      cursor,
    });
    expect(second).toMatchObject({ result: { nextCursor: null } });
    await service.handle(identity, "workspaces.list", undefined);
    expect(workspaces.list).toHaveBeenLastCalledWith("user-1", null);
  });
});

describe("AgentWorkspaceOperationService creation", () => {
  it("creates once and replays the stored result", async () => {
    const { service, workspaces } = fixture();
    const first = await service.handle(identity, "workspaces.create", create);
    expect(first).toEqual({
      apiVersion: "1",
      result: {
        id: "new-id",
        projectId: "p-1",
        changed: true,
        revision: 1,
        removed: false,
      },
    });
    const again = await service.handle(identity, "workspaces.create", create);
    expect(again).toEqual(first);
    expect(workspaces.save).toHaveBeenCalledTimes(1);
    expect(workspaces.requireManagement).toHaveBeenCalledWith("user-1", "p-1");
  });

  it("refuses an operation ID reused for another request", async () => {
    const { service } = fixture();
    await service.handle(identity, "workspaces.create", create);
    await expect(
      service.handle(identity, "workspaces.create", {
        ...create,
        name: "Other",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses an operation ID reused for another operation", async () => {
    const { service } = fixture();
    await service.handle(identity, "workspaces.create", create);
    await expect(
      service.handle(identity, "workspaces.remove", {
        operationId: "op-1",
        workspaceId: "w-1",
        expectedRevision: 3,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it.each([
    "not json {",
    JSON.stringify(null),
    JSON.stringify({ id: 1 }),
    JSON.stringify({ id: "a", projectId: 1 }),
    JSON.stringify({ id: "a", projectId: "p", changed: "x" }),
    JSON.stringify({ id: "a", projectId: "p", changed: true }),
    JSON.stringify({
      id: "a",
      projectId: "p",
      changed: true,
      revision: "1",
    }),
    JSON.stringify({ id: "a", projectId: "p", changed: true, revision: 1 }),
    JSON.stringify({
      id: "a",
      projectId: "p",
      changed: true,
      revision: 1,
      removed: "no",
    }),
  ])("refuses the damaged stored result %s", async (resultJson) => {
    const { service } = fixture();
    await service.handle(identity, "workspaces.create", create);
    const [key, previous] = [...stored.entries()][0];
    stored.set(key, { ...previous, resultJson });
    await expect(
      service.handle(identity, "workspaces.create", create),
    ).rejects.toBeDefined();
  });
});

describe("AgentWorkspaceOperationService concurrent calls", () => {
  it("answers with the call that committed during the write", async () => {
    const { service, workspaces } = fixture();
    await service.handle(identity, "workspaces.create", create);
    const committed = [...stored.values()][0];
    stored.clear();
    workspaces.save.mockImplementation(async () => {
      stored.set("user-1/op-1", committed);
      throw new Error("conflict");
    });
    const response = await service.handle(
      identity,
      "workspaces.create",
      create,
    );
    expect(response).toMatchObject({ result: { id: "new-id" } });
  });

  it("answers with the stored result when the key was taken inside the commit", async () => {
    const { service, workspaces } = fixture();
    await service.handle(identity, "workspaces.create", create);
    const committed = [...stored.values()][0];
    stored.clear();
    workspaces.save.mockImplementation(async (...call: SaveCall) => {
      const journal = call[3];
      stored.set("user-1/op-1", committed);
      await journal({}, { id: "x", projectId: "p-1", revision: 1 });
      return "x";
    });
    const response = await service.handle(
      identity,
      "workspaces.create",
      create,
    );
    expect(response).toMatchObject({ result: { id: "new-id" } });
  });

  it("refuses a write without parameters", async () => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "workspaces.create", undefined),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("rethrows a failure nobody else completed", async () => {
    const { service, workspaces } = fixture();
    workspaces.save.mockRejectedValue(new Error("disk"));
    await expect(
      service.handle(identity, "workspaces.create", create),
    ).rejects.toThrow("disk");
  });
});

describe("AgentWorkspaceOperationService updates and removals", () => {
  const update = {
    operationId: "op-2",
    workspaceId: "w-1",
    expectedRevision: 3,
  };

  it("saves a changed workspace with its current revision", async () => {
    const { service, workspaces } = fixture();
    const response = await service.handle(identity, "workspaces.update", {
      ...update,
      name: "Renamed",
    });
    expect(workspaces.save).toHaveBeenCalledWith(
      "user-1",
      "w-1",
      expect.objectContaining({ name: "Renamed", revision: 3 }),
      expect.any(Function),
    );
    expect(response).toMatchObject({ result: { changed: true, revision: 4 } });
  });

  it("reports an unchanged update without saving", async () => {
    const { service, workspaces } = fixture();
    const response = await service.handle(identity, "workspaces.update", {
      ...update,
      name: "Name",
    });
    expect(workspaces.save).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      result: { changed: false, revision: 3, removed: false },
    });
  });

  it.each([{ path: "/other" }, { projectId: "p-9" }])(
    "saves a change of %o",
    async (changes) => {
      const { service, workspaces } = fixture();
      await service.handle(identity, "workspaces.update", {
        ...update,
        ...changes,
      });
      expect(workspaces.save).toHaveBeenCalled();
    },
  );

  it("removes a workspace", async () => {
    const { service, workspaces } = fixture();
    const response = await service.handle(
      identity,
      "workspaces.remove",
      update,
    );
    expect(workspaces.remove).toHaveBeenCalledWith(
      "user-1",
      "w-1",
      3,
      expect.any(Function),
    );
    expect(response).toMatchObject({
      result: { changed: true, revision: null, removed: true },
    });
  });

  it("refuses a person who may not manage", async () => {
    const { service, workspaces } = fixture();
    workspaces.read.mockResolvedValue(view({ canManage: false }));
    await expect(
      service.handle(identity, "workspaces.remove", update),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("reports the current revision on a stale one", async () => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "workspaces.remove", {
        ...update,
        expectedRevision: 2,
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { currentRevision: 3 },
    });
  });
});

describe("AgentWorkspaceOperationService error translation", () => {
  async function failWith(error: unknown): Promise<unknown> {
    const { service, workspaces } = fixture();
    workspaces.read.mockRejectedValue(error);
    return service
      .handle(identity, "workspaces.read", { workspaceId: "w-1" })
      .catch((caught: unknown) => caught);
  }

  it.each([
    ["workspace_not_found", "NOT_FOUND"],
    ["workspace_access_denied", "NOT_FOUND"],
    ["workspace_management_denied", "FORBIDDEN"],
    ["workspace_conflict", "CONFLICT"],
    ["workspace_running", "CONFLICT"],
    ["workspace_invalid", "INVALID_REQUEST"],
  ] as const)("translates %s to %s", async (code, expected) => {
    expect(await failWith(new AgentError(code))).toMatchObject({
      code: expected,
    });
  });

  it("passes other failures through", async () => {
    const plain = new Error("plain");
    expect(await failWith(plain)).toBe(plain);
    const foreign = new AgentError("plan_access_denied");
    expect(await failWith(foreign)).toBe(foreign);
  });
});
