import { describe, expect, it, vi } from "vitest";

import { RunnerDeployKeyService } from "./RunnerDeployKeyService";

import type { Mock } from "vitest";
import type { AgentWorkspaceService } from "@/backend/service/agents/AgentWorkspaceService";
import type { RemoteConnectionService } from "@/backend/service/remote/RemoteConnectionService";
import type { RemoteWorkspaceService } from "@/backend/service/remote/RemoteWorkspaceService";
import type { RunnerGitHubResult } from "@/definition/RunnerGitHub";
import type { RunnerGitHubAccessReply } from "@/definition/RunnerGitHubAccess";
import type { RunnerGitHubAccessService } from "./RunnerGitHubAccessService";
import type { RunnerGitHubContext } from "./RunnerGitHubContext";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BLOB = Buffer.concat([
  Buffer.from([0, 0, 0, 11]),
  Buffer.from("ssh-ed25519"),
  Buffer.from("payload"),
]).toString("base64");
const PUBLIC_KEY = `ssh-ed25519 ${BLOB}`;

function result(
  overrides: Partial<RunnerGitHubResult> = {},
): RunnerGitHubResult {
  return {
    mode: "http",
    accessible: true,
    repository: "owner/repo",
    key: { id: "9", key: PUBLIC_KEY, title: "T" },
    ...overrides,
  };
}

interface ClientDouble {
  readonly checkAccess: Mock<() => Promise<RunnerGitHubResult>>;
  readonly createKey: Mock<() => Promise<RunnerGitHubResult>>;
  readonly checkKey: Mock<() => Promise<RunnerGitHubResult>>;
}

interface Setup {
  readonly service: RunnerDeployKeyService;
  readonly client: ClientDouble;
  readonly workspaces: {
    readonly requireManagement: Mock<() => Promise<void>>;
  };
}

function setup(clientOverrides: Partial<ClientDouble> = {}): Setup {
  const client = {
    checkAccess: vi.fn(() => Promise.resolve(result({ key: null }))),
    createKey: vi.fn(() => Promise.resolve(result())),
    checkKey: vi.fn(() => Promise.resolve(result())),
    ...clientOverrides,
  };
  const workspaces = { requireManagement: vi.fn(() => Promise.resolve()) };
  const service = new RunnerDeployKeyService(
    client,
    workspaces as unknown as AgentWorkspaceService,
  );
  return { service, client, workspaces };
}

describe("RunnerDeployKeyService.register", () => {
  it("registers a normalized key and verifies it", async () => {
    const { service, client, workspaces } = setup();

    const registered = await service.register("u1", {
      projectId: PROJECT_ID,
      title: " Runner ",
      key: `${PUBLIC_KEY} user@host`,
    });

    expect(workspaces.requireManagement).toHaveBeenCalledWith("u1", PROJECT_ID);
    expect(client.createKey).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      title: "Runner",
      key: PUBLIC_KEY,
    });
    expect(client.checkKey).toHaveBeenCalledWith(PROJECT_ID, "9");
    expect(registered.accessible).toBe(true);
  });

  it.each([
    ["an unsupported key text", { key: "not a key" }],
    ["a key that does not name its algorithm", { key: "ssh-ed25519 AAAA" }],
  ])("rejects %s", async (label, override) => {
    const { service } = setup();

    await expect(
      service.register("u1", {
        projectId: PROJECT_ID,
        title: "T",
        ...override,
      }),
    ).rejects.toThrow();
  });

  it("names the invalid key explicitly", async () => {
    const { service } = setup();

    await expect(
      service.register("u1", {
        projectId: PROJECT_ID,
        title: "T",
        key: "ssh-ed25519 AAAA",
      }),
    ).rejects.toThrow("Invalid SSH public key");
  });

  it("stops when the repository denies access", async () => {
    const { service, client } = setup({
      checkAccess: vi.fn(() => Promise.resolve(result({ accessible: false }))),
    });

    await expect(
      service.register("u1", {
        projectId: PROJECT_ID,
        title: "T",
        key: PUBLIC_KEY,
      }),
    ).rejects.toThrow("Repository access denied");
    expect(client.createKey).not.toHaveBeenCalled();
  });

  it("fails when no key was created", async () => {
    const { service } = setup({
      createKey: vi.fn(() => Promise.resolve(result({ key: null }))),
    });

    await expect(
      service.register("u1", {
        projectId: PROJECT_ID,
        title: "T",
        key: PUBLIC_KEY,
      }),
    ).rejects.toThrow("Deploy key registration failed");
  });

  it.each([
    ["missing", null],
    ["different", { id: "9", key: "ssh-ed25519 OTHER", title: "T" }],
  ])("fails when the checked key is %s", async (label, key) => {
    const { service } = setup({
      checkKey: vi.fn(() => Promise.resolve(result({ key }))),
    });

    await expect(
      service.register("u1", {
        projectId: PROJECT_ID,
        title: "T",
        key: PUBLIC_KEY,
      }),
    ).rejects.toThrow("Deploy key verification failed");
  });
});

describe("RunnerDeployKeyService.checkAccess", () => {
  it("requires management and delegates to the client", async () => {
    const { service, client, workspaces } = setup();

    await service.checkAccess("u1", PROJECT_ID);

    expect(workspaces.requireManagement).toHaveBeenCalledWith("u1", PROJECT_ID);
    expect(client.checkAccess).toHaveBeenCalledWith(PROJECT_ID);
  });
});

type Probe = RunnerGitHubAccessReply["read"];

function remoteSetup(execute: () => Promise<unknown>): {
  readonly service: RunnerDeployKeyService;
  readonly remote: {
    readonly connections: { readonly requireSetup: Mock<() => Promise<void>> };
  };
} {
  const { client, workspaces } = setup();
  const remote = {
    workspaces: {
      list: vi.fn(() =>
        Promise.resolve([
          { id: "w1", projectId: PROJECT_ID, connectionId: "c1" },
        ]),
      ),
    },
    connections: { requireSetup: vi.fn(() => Promise.resolve()) },
    access: { execute: vi.fn(execute) },
    context: { repository: vi.fn(() => Promise.resolve("owner/repo")) },
  };
  const service = new RunnerDeployKeyService(
    client,
    workspaces as unknown as AgentWorkspaceService,
    {
      workspaces: remote.workspaces as unknown as RemoteWorkspaceService,
      connections: remote.connections as unknown as RemoteConnectionService,
      access: remote.access as unknown as RunnerGitHubAccessService,
      context: remote.context as unknown as RunnerGitHubContext,
    },
  );
  return { service, remote };
}

function probes(read: Probe, write: Probe) {
  return () => Promise.resolve({ read, write });
}

const allowed: Probe = { allowed: true, reason: "verified" };
const denied: Probe = { allowed: false, reason: "denied" };
const unknown: Probe = { allowed: null, reason: "unavailable" };

describe("RunnerDeployKeyService.checkRunnerAccess", () => {
  it("is unavailable without remote support", async () => {
    await expect(setup().service.checkRunnerAccess("u1", "w1")).rejects.toThrow(
      "Remote key inspection unavailable",
    );
  });

  it("requires a known remote workspace", async () => {
    const { service } = remoteSetup(probes(allowed, allowed));

    await expect(service.checkRunnerAccess("u1", "other")).rejects.toThrow(
      "Remote workspace unavailable",
    );
  });

  it.each([
    {
      status: "read_write",
      read: allowed,
      write: allowed,
      readAccess: true,
      writeAccess: true,
    },
    {
      status: "read_only",
      read: allowed,
      write: denied,
      readAccess: true,
      writeAccess: false,
    },
    {
      status: "no_access",
      read: denied,
      write: denied,
      readAccess: false,
      writeAccess: false,
    },
    {
      status: "unverifiable",
      read: unknown,
      write: unknown,
      readAccess: null,
      writeAccess: null,
    },
    {
      status: "unverifiable",
      read: allowed,
      write: unknown,
      readAccess: true,
      writeAccess: null,
    },
  ])(
    "classifies $status",
    async ({ status, read, write, readAccess, writeAccess }) => {
      const { service, remote } = remoteSetup(probes(read, write));

      const checked = await service.checkRunnerAccess("u1", "w1");

      expect(remote.connections.requireSetup).toHaveBeenCalledWith("u1", "c1");
      expect(checked).toMatchObject({
        mode: "ssh",
        repository: "owner/repo",
        accessStatus: status,
        readAccess,
        writeAccess,
      });
    },
  );

  it("reports an unreachable runner as unverifiable", async () => {
    const { service } = remoteSetup(() => Promise.reject(new Error("offline")));

    expect(await service.checkRunnerAccess("u1", "w1")).toMatchObject({
      accessible: null,
      accessStatus: "unverifiable",
      readReason: "unavailable",
      writeReason: "unavailable",
    });
  });
});
