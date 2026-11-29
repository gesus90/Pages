import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { McpWorkspaceCatalog } from "./McpWorkspaceCatalog";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

function remoteView(
  id: string,
  projectId: string,
  reason: string | null = null,
): Record<string, unknown> {
  return { id, projectId, reason };
}

function fixture(): {
  catalog: McpWorkspaceCatalog;
  local: Record<string, ReturnType<typeof vi.fn>>;
  remote: Record<string, ReturnType<typeof vi.fn>>;
  connections: Record<string, ReturnType<typeof vi.fn>>;
} {
  const local = {
    list: vi.fn(async () => [{ id: "l1" }]),
    read: vi.fn(async (userId: string, id: string) => {
      if (id !== "l1") throw new AgentError("workspace_not_found");
      return { id };
    }),
    requireProjectAccess: vi.fn(async () => undefined),
  };
  const remote = {
    list: vi.fn(async () => [
      remoteView("r1", "p1"),
      remoteView("r2", "p2"),
      remoteView("r3", "p1", "project_unavailable"),
    ]),
  };
  const connections = {
    scope: vi.fn(async () => ({ connections: [{ id: "c1" }] })),
  };
  const catalog = new McpWorkspaceCatalog(
    double({
      local,
      remote,
      connections,
    }),
  );
  return { catalog, local, remote, connections };
}

const everything = { projectId: null, kind: null } as const;

describe("McpWorkspaceCatalog.list", () => {
  it("lists local workspaces first, hiding remote ones of missing projects", async () => {
    const { catalog } = fixture();
    const listed = await catalog.list("u", everything);
    expect(listed.map((entry) => [entry.kind, entry.view.id])).toEqual([
      ["local", "l1"],
      ["remote", "r1"],
      ["remote", "r2"],
    ]);
  });

  it("narrows by kind", async () => {
    const { catalog, local, remote } = fixture();
    const onlyLocal = await catalog.list("u", {
      projectId: null,
      kind: "local",
    });
    expect(onlyLocal).toHaveLength(1);
    expect(remote.list).not.toHaveBeenCalled();
    const onlyRemote = await catalog.list("u", {
      projectId: null,
      kind: "remote",
    });
    expect(onlyRemote).toHaveLength(2);
    expect(local.list).toHaveBeenCalledTimes(1);
  });

  it("narrows by project after rechecking access", async () => {
    const { catalog, local } = fixture();
    const listed = await catalog.list("u", { projectId: "p1", kind: null });
    expect(listed.map((entry) => entry.view.id)).toEqual(["l1", "r1"]);
    expect(local.requireProjectAccess).toHaveBeenCalledWith("u", "p1");
    expect(local.list).toHaveBeenCalledWith("u", "p1");
  });

  it("answers a hidden project as not found", async () => {
    const { catalog, local } = fixture();
    local.list.mockRejectedValue(new AgentError("workspace_access_denied"));
    await expect(
      catalog.list("u", { projectId: "p", kind: "local" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("McpWorkspaceCatalog.find", () => {
  it("finds a local workspace first", async () => {
    const { catalog } = fixture();
    await expect(catalog.find("u", "l1")).resolves.toEqual({
      kind: "local",
      view: { id: "l1" },
    });
  });

  it("falls back to a listed remote workspace", async () => {
    const { catalog } = fixture();
    await expect(catalog.find("u", "r1")).resolves.toMatchObject({
      kind: "remote",
    });
    await expect(catalog.find("u", "r3")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(catalog.find("u", "zzz")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("rethrows other failures", async () => {
    const { catalog, local } = fixture();
    const other = new AgentError("workspace_access_denied");
    local.read.mockRejectedValue(other);
    await expect(catalog.find("u", "x")).rejects.toBe(other);
    const plain = new Error("boom");
    local.read.mockRejectedValue(plain);
    await expect(catalog.find("u", "x")).rejects.toBe(plain);
  });
});

describe("McpWorkspaceCatalog requirements", () => {
  it("rechecks project and connection visibility", async () => {
    const { catalog, local } = fixture();
    await expect(catalog.requireProject("u", "p")).resolves.toBeUndefined();
    local.requireProjectAccess.mockRejectedValue(
      new AgentError("workspace_access_denied"),
    );
    await expect(catalog.requireProject("u", "p")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(catalog.requireConnection("u", "c1")).resolves.toBeUndefined();
    await expect(catalog.requireConnection("u", "c2")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
