import { describe, expect, it, vi } from "vitest";

import { McpConnectionService } from "./McpConnectionService";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const KEY = { algorithm: "ssh-ed25519", key: "KEY", fingerprint: "SHA256:ok" };

function viewOf(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "c1",
    name: "Conn",
    host: "host.test",
    port: 22,
    username: "bob",
    authMethod: "password",
    departmentId: "d1",
    departmentName: "Dep",
    hostKey: null,
    allowedRoots: ["/srv"],
    lastCheck: null,
    isChecking: false,
    session: {
      status: "idle",
      attempts: 0,
      maximumAttempts: 10,
      nextAttemptAt: null,
      cause: null,
      connectedAt: null,
    },
    workspaceCount: 0,
    revision: 3,
    canManage: true,
    canOpenConsole: false,
    storedSecrets: null,
    ...overrides,
  };
}

function testResult(presented: unknown): unknown {
  const step = { state: "passed", code: null };
  return {
    reachability: step,
    hostKey: step,
    authentication: step,
    presentedHostKey: presented,
    testedAt: "t",
  };
}

function fixture(view: unknown = viewOf()): {
  service: McpConnectionService;
  connections: Record<string, ReturnType<typeof vi.fn>>;
  remote: Record<string, ReturnType<typeof vi.fn>>;
} {
  const connections = {
    scope: vi.fn(async () => ({
      canManage: true,
      connections: [view],
      departments: [{ id: "d1", name: "Dep", extra: 1 }],
    })),
    test: vi.fn(async () => testResult(KEY)),
    requireManagement: vi.fn(async () => undefined),
    create: vi.fn(async () => "c1"),
    update: vi.fn(async () => undefined),
    testStored: vi.fn(async () => undefined),
    reconnect: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  };
  const remote = {
    list: vi.fn(async () => [
      {
        id: "w1",
        name: "W",
        path: "/other",
        projectId: "p",
        projectName: "P",
        connectionId: "c1",
      },
      {
        id: "w2",
        name: "W2",
        path: "/srv/a",
        projectId: "p",
        projectName: "P",
        connectionId: "c1",
      },
      {
        id: "w3",
        name: "W3",
        path: "/other",
        projectId: "p",
        projectName: "P",
        connectionId: "c9",
      },
    ]),
  };
  const service = new McpConnectionService(
    double({
      connections,
      remote,
      local: {},
    }),
  );
  return { service, connections, remote };
}

const testRequest = {
  host: "h",
  port: 22,
  username: "u",
  authMethod: "password",
} as const;

describe("McpConnectionService reading", () => {
  it("lists connections and departments", async () => {
    const { service } = fixture();
    await expect(service.list("u")).resolves.toMatchObject({
      canManage: true,
      connections: [{ id: "c1" }],
      departments: [{ id: "d1", name: "Dep" }],
    });
  });

  it("reads one connection or reports it as not found", async () => {
    const { service } = fixture();
    await expect(service.read("u", "c1")).resolves.toMatchObject({
      connection: { id: "c1" },
    });
    await expect(service.read("u", "zz")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("McpConnectionService.test", () => {
  it("tests directly without a fingerprint", async () => {
    const { service, connections } = fixture();
    const { test } = await service.test("u", testRequest);
    expect(test.presentedHostKey).toEqual({
      algorithm: KEY.algorithm,
      fingerprint: KEY.fingerprint,
    });
    expect(connections.test).toHaveBeenCalledWith("u", null, testRequest);
    expect(connections.requireManagement).not.toHaveBeenCalled();
  });

  it("pins the key of a matching fingerprint for the sign-in test", async () => {
    const { service, connections } = fixture();
    await service.test("u", {
      ...testRequest,
      connectionId: "c1",
      hostKeyFingerprint: KEY.fingerprint,
    });
    expect(connections.test).toHaveBeenLastCalledWith("u", "c1", {
      ...testRequest,
      hostKey: "ssh-ed25519 KEY",
    });
    await service.test("u", {
      ...testRequest,
      hostKeyFingerprint: KEY.fingerprint,
    });
    expect(connections.test).toHaveBeenLastCalledWith("u", null, {
      ...testRequest,
      hostKey: "ssh-ed25519 KEY",
    });
  });

  it("refuses another key and returns the result of a machine without a key", async () => {
    const { service, connections } = fixture();
    await expect(
      service.test("u", { ...testRequest, hostKeyFingerprint: "SHA256:other" }),
    ).rejects.toMatchObject({ code: "host_key_mismatch" });
    connections.test.mockResolvedValue(testResult(null));
    await expect(
      service.test("u", { ...testRequest, hostKeyFingerprint: "SHA256:other" }),
    ).resolves.toMatchObject({ test: { presentedHostKey: null } });
  });

  it("hides an unknown connection named for the test", async () => {
    const { service } = fixture();
    await expect(
      service.test("u", {
        ...testRequest,
        connectionId: "zz",
        hostKeyFingerprint: KEY.fingerprint,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("McpConnectionService.create", () => {
  it("creates without a fingerprint", async () => {
    const { service, connections } = fixture();
    const fields = { name: "n", ...testRequest, departmentId: "d1" };
    await expect(service.create("u", fields)).resolves.toMatchObject({
      connection: { id: "c1" },
    });
    expect(connections.create).toHaveBeenCalledWith("u", fields);
    expect(connections.test).not.toHaveBeenCalled();
  });

  it("stores the confirmed key and refuses a mismatch", async () => {
    const { service, connections } = fixture();
    const fields = { name: "n", ...testRequest, departmentId: "d1" };
    await service.create("u", {
      ...fields,
      hostKeyFingerprint: KEY.fingerprint,
    });
    expect(connections.create).toHaveBeenCalledWith("u", {
      ...fields,
      hostKey: "ssh-ed25519 KEY",
    });
    await expect(
      service.create("u", { ...fields, hostKeyFingerprint: "SHA256:other" }),
    ).rejects.toMatchObject({ code: "host_key_mismatch" });
  });
});

describe("McpConnectionService.update", () => {
  it("rejects a stale revision", async () => {
    const { service } = fixture();
    await expect(
      service.update("u", "c1", { revision: 2, name: "x" }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("saves a harmless change with the stored fields filled in", async () => {
    const { service, connections } = fixture();
    await expect(
      service.update("u", "c1", { revision: 3, name: "New" }),
    ).resolves.toMatchObject({ connection: { id: "c1" } });
    expect(connections.update).toHaveBeenCalledWith(
      "u",
      "c1",
      expect.objectContaining({
        name: "New",
        host: "host.test",
        departmentId: "d1",
        allowedRoots: ["/srv"],
        revision: 3,
      }),
    );
  });

  it("asks before leaving workspaces outside the new directories", async () => {
    const { service, connections } = fixture();
    const answer = await service.update("u", "c1", {
      revision: 3,
      allowedRoots: ["/srv/a"],
    });
    expect(answer).toMatchObject({
      confirmationRequired: true,
      changes: ["allowed_roots"],
      affectedWorkspaces: [{ id: "w1" }],
    });
    expect(connections.update).not.toHaveBeenCalled();
  });

  it("applies the change once confirmed, with a pinned key", async () => {
    const { service, connections } = fixture();
    await service.update("u", "c1", {
      revision: 3,
      departmentId: "d2",
      host: "other.test",
      port: 2222,
      username: "amy",
      authMethod: "key",
      confirmed: true,
      hostKeyFingerprint: KEY.fingerprint,
    });
    expect(connections.update).toHaveBeenCalledWith(
      "u",
      "c1",
      expect.objectContaining({
        departmentId: "d2",
        host: "other.test",
        port: 2222,
        username: "amy",
        authMethod: "key",
        hostKey: "ssh-ed25519 KEY",
      }),
    );
  });
});

describe("McpConnectionService actions", () => {
  it("starts a check and a reconnect", async () => {
    const { service, connections } = fixture();
    await expect(service.check("u", "c1")).resolves.toMatchObject({
      connection: { id: "c1" },
    });
    expect(connections.testStored).toHaveBeenCalledWith("u", "c1");
    await service.reconnect("u", "c1");
    expect(connections.reconnect).toHaveBeenCalledWith("u", "c1");
    await expect(service.reconnect("u", "zz")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("McpConnectionService.remove", () => {
  it("rejects a stale revision and a connection in use", async () => {
    const { service } = fixture();
    await expect(
      service.remove("u", "c1", { revision: 1, confirmed: true }),
    ).rejects.toMatchObject({ code: "conflict" });
    const busy = fixture(viewOf({ workspaceCount: 1 }));
    await expect(
      busy.service.remove("u", "c1", { revision: 3, confirmed: true }),
    ).rejects.toMatchObject({ code: "in_use" });
  });

  it("asks first and removes after a confirmation", async () => {
    const { service, connections } = fixture();
    await expect(service.remove("u", "c1", { revision: 3 })).resolves.toEqual({
      confirmationRequired: true,
      connection: { id: "c1", name: "Conn", host: "host.test" },
    });
    expect(connections.remove).not.toHaveBeenCalled();
    await expect(
      service.remove("u", "c1", { revision: 3, confirmed: true }),
    ).resolves.toEqual({ removed: true });
    expect(connections.remove).toHaveBeenCalledWith("u", "c1", 3);
  });
});
