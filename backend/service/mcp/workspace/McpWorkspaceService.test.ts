import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { McpWorkspaceService } from "./McpWorkspaceService";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

function localView(): Record<string, unknown> {
  return {
    id: "l1",
    name: "Local",
    path: "/l",
    projectId: "p1",
    projectName: "P",
    github: null,
    isUsable: true,
    reason: null,
    revision: 2,
    canManage: true,
  };
}

function remoteView(): Record<string, unknown> {
  return {
    id: "r1",
    name: "Remote",
    path: "/r",
    projectId: "p1",
    projectName: "P",
    connectionId: "c1",
    connectionName: "Conn",
    github: null,
    check: null,
    isCheckOutdated: false,
    isUsable: true,
    reason: null,
    revision: 4,
    canManage: true,
  };
}

function fixture(): {
  service: McpWorkspaceService;
  local: Record<string, ReturnType<typeof vi.fn>>;
  remote: Record<string, ReturnType<typeof vi.fn>>;
} {
  const local = {
    list: vi.fn(async () => [localView()]),
    read: vi.fn(async (userId: string, id: string) => {
      if (id !== "l1") throw new AgentError("workspace_not_found");
      return localView();
    }),
    requireProjectAccess: vi.fn(async () => undefined),
    save: vi.fn(async () => "l1"),
    usages: vi.fn(async () => [{ kind: "agent", id: "a", name: "A" }]),
    remove: vi.fn(async () => undefined),
    folders: vi.fn(async () => ({
      path: null,
      breadcrumbs: [],
      hasSeveralRoots: false,
      folders: [],
      isTruncated: false,
      selectionIssue: null,
    })),
  };
  const remote = {
    list: vi.fn(async () => [remoteView()]),
    save: vi.fn(async () => "r1"),
    check: vi.fn(async () => undefined),
    usages: vi.fn(async () => [{ kind: "run", id: null, name: null }]),
    remove: vi.fn(async () => undefined),
  };
  const connections = {
    scope: vi.fn(async () => ({ connections: [{ id: "c1" }] })),
  };
  const service = new McpWorkspaceService(
    double({
      local,
      remote,
      connections,
    }),
  );
  return { service, local, remote };
}

describe("McpWorkspaceService reading", () => {
  it("lists with and without a filter", async () => {
    const { service, local } = fixture();
    const { workspaces } = await service.list("u", {});
    expect(workspaces.map((entry) => entry.id)).toEqual(["l1", "r1"]);
    await service.list("u", { projectId: "p1", kind: "local" });
    expect(local.list).toHaveBeenLastCalledWith("u", "p1");
  });

  it("reads one workspace", async () => {
    const { service } = fixture();
    await expect(service.read("u", "r1")).resolves.toMatchObject({
      workspace: { kind: "remote" },
    });
  });
});

describe("McpWorkspaceService.create", () => {
  it("creates a local workspace", async () => {
    const { service, local } = fixture();
    await expect(
      service.create("u", {
        kind: "local",
        name: "n",
        path: "/p",
        projectId: "p1",
      }),
    ).resolves.toMatchObject({ workspace: { id: "l1" } });
    expect(local.save).toHaveBeenCalledWith("u", null, {
      name: "n",
      path: "/p",
      projectId: "p1",
    });
  });

  it("creates a remote workspace after rechecking project and connection", async () => {
    const { service, remote, local } = fixture();
    await expect(
      service.create("u", {
        kind: "remote",
        name: "n",
        path: "/p",
        projectId: "p1",
        connectionId: "c1",
      }),
    ).resolves.toMatchObject({ workspace: { id: "r1" } });
    expect(local.requireProjectAccess).toHaveBeenCalledWith("u", "p1");
    expect(remote.save).toHaveBeenCalledWith("u", null, {
      name: "n",
      connectionId: "c1",
      path: "/p",
      projectId: "p1",
    });
    await expect(
      service.create("u", {
        kind: "remote",
        name: "n",
        path: "/p",
        projectId: "p1",
        connectionId: "zz",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("McpWorkspaceService.update", () => {
  it("rejects a stale revision", async () => {
    const { service } = fixture();
    await expect(
      service.update("u", "l1", { revision: 1, name: "x" }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("keeps stored values of a local workspace", async () => {
    const { service, local } = fixture();
    await service.update("u", "l1", { revision: 2, name: "New" });
    expect(local.save).toHaveBeenCalledWith("u", "l1", {
      name: "New",
      path: "/l",
      projectId: "p1",
      revision: 2,
    });
    expect(local.requireProjectAccess).not.toHaveBeenCalled();
  });

  it("rechecks a new project and refuses a connection on a local workspace", async () => {
    const { service, local } = fixture();
    await service.update("u", "l1", {
      revision: 2,
      path: "/n",
      projectId: "p2",
    });
    expect(local.requireProjectAccess).toHaveBeenCalledWith("u", "p2");
    await expect(
      service.update("u", "l1", { revision: 2, connectionId: "c1" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("saves a remote workspace on its own connection only", async () => {
    const { service, remote } = fixture();
    await service.update("u", "r1", { revision: 4, name: "N" });
    expect(remote.save).toHaveBeenCalledWith("u", "r1", {
      name: "N",
      path: "/r",
      projectId: "p1",
      revision: 4,
      connectionId: "c1",
    });
    await service.update("u", "r1", { revision: 4, connectionId: "c1" });
    await expect(
      service.update("u", "r1", { revision: 4, connectionId: "c2" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("McpWorkspaceService.check and usages", () => {
  it("checks a remote workspace only", async () => {
    const { service, remote } = fixture();
    await service.check("u", "r1");
    expect(remote.check).toHaveBeenCalledWith("u", "r1");
    await expect(service.check("u", "l1")).rejects.toMatchObject({
      code: "invalid_request",
    });
  });

  it("lists usages of either kind", async () => {
    const { service } = fixture();
    await expect(service.usages("u", "l1")).resolves.toEqual({
      usages: [{ kind: "agent", id: "a", name: "A" }],
    });
    await expect(service.usages("u", "r1")).resolves.toEqual({
      usages: [{ kind: "run", id: null, name: null }],
    });
  });
});

describe("McpWorkspaceService.remove", () => {
  it("asks first with the usages and checks the revision", async () => {
    const { service, local } = fixture();
    await expect(service.remove("u", "l1", { revision: 2 })).resolves.toEqual({
      confirmationRequired: true,
      workspace: { id: "l1", name: "Local", path: "/l" },
      usages: [{ kind: "agent", id: "a", name: "A" }],
    });
    expect(local.remove).not.toHaveBeenCalled();
    await expect(
      service.remove("u", "l1", { revision: 1 }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("removes a workspace of either kind once confirmed", async () => {
    const { service, local, remote } = fixture();
    await expect(
      service.remove("u", "l1", { revision: 2, confirmed: true }),
    ).resolves.toEqual({ removed: true });
    expect(local.remove).toHaveBeenCalledWith("u", "l1", 2);
    await service.remove("u", "r1", { revision: 4, confirmed: true });
    expect(remote.remove).toHaveBeenCalledWith("u", "r1", 4);
  });
});

describe("McpWorkspaceService.folders", () => {
  it("lists a level with the hidden-directory flag", async () => {
    const { service, local } = fixture();
    await service.folders("u", {});
    expect(local.folders).toHaveBeenLastCalledWith("u", {
      path: null,
      showHidden: false,
    });
    await service.folders("u", { path: "/a", showHidden: "1" });
    expect(local.folders).toHaveBeenLastCalledWith("u", {
      path: "/a",
      showHidden: true,
    });
  });

  it("refuses an overlong path", async () => {
    const { service } = fixture();
    await expect(
      service.folders("u", { path: "/".repeat(4097) }),
    ).rejects.toMatchObject({ code: "path_invalid", detail: "invalid" });
  });
});
