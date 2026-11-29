import { describe, expect, it } from "vitest";

import {
  projectConnection,
  projectFolders,
  projectTest,
  projectUsage,
  projectWorkspace,
} from "./McpWorkspaceProjection";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const github = { repoUrl: "https://example.test/r", repoName: "r", extra: 1 };

const localView = {
  id: "l",
  name: "Local",
  path: "/p",
  projectId: "pr",
  projectName: "Pr",
  github,
  isUsable: false,
  reason: "workspace_path_denied",
  revision: 2,
  canManage: true,
  console: "secret",
};

const remoteView = {
  id: "r",
  name: "Remote",
  path: "/q",
  projectId: "pr",
  projectName: "Pr",
  connectionId: "c",
  connectionName: "Conn",
  github: null,
  check: { checkedAt: "t", issue: "not_ssh", extra: 1 },
  isCheckOutdated: true,
  isUsable: true,
  reason: null,
  revision: 3,
  canManage: false,
  consoleAddress: "secret",
};

describe("projectWorkspace", () => {
  it("shapes a local workspace and strips the reason prefix", () => {
    expect(
      projectWorkspace(double({ kind: "local", view: localView })),
    ).toEqual({
      id: "l",
      kind: "local",
      name: "Local",
      path: "/p",
      project: { id: "pr", name: "Pr" },
      github: { repoUrl: github.repoUrl, repoName: "r" },
      connection: null,
      check: null,
      isCheckOutdated: false,
      isUsable: false,
      reason: "path_denied",
      revision: 2,
      canManage: true,
    });
    expect(
      projectWorkspace(
        double({
          kind: "local",
          view: { ...localView, reason: null, github: null },
        }),
      ),
    ).toMatchObject({ reason: null, github: null });
  });

  it("shapes a remote workspace without its console address", () => {
    const projected = projectWorkspace(
      double({
        kind: "remote",
        view: remoteView,
      }),
    );
    expect(projected).toMatchObject({
      kind: "remote",
      connection: { id: "c", name: "Conn" },
      check: { checkedAt: "t", issue: "not_ssh" },
      isCheckOutdated: true,
    });
    expect(JSON.stringify(projected)).not.toContain("secret");
    expect(
      projectWorkspace(
        double({
          kind: "remote",
          view: { ...remoteView, check: null },
        }),
      ).check,
    ).toBeNull();
  });
});

describe("other projections", () => {
  it("projects usages", () => {
    expect(projectUsage({ kind: "plan", id: "i", name: null })).toEqual({
      kind: "plan",
      id: "i",
      name: null,
    });
  });

  it("projects the folder browser", () => {
    const listing = double({
      path: "/a",
      breadcrumbs: [{ name: "a", path: "/a", extra: 1 }],
      hasSeveralRoots: true,
      folders: [{ name: "b", path: "/a/b", extra: 1 }],
      isTruncated: false,
      selectionIssue: "workspace_path_outside_roots",
    });
    expect(projectFolders(listing)).toEqual({
      path: "/a",
      breadcrumbs: [{ name: "a", path: "/a" }],
      hasSeveralRoots: true,
      folders: [{ name: "b", path: "/a/b" }],
      isTruncated: false,
      selectionIssue: "path_outside_roots",
    });
    expect(
      projectFolders(double({ ...(listing as object), selectionIssue: null }))
        .selectionIssue,
    ).toBeNull();
  });
});

const connectionView = {
  id: "c",
  name: "Conn",
  host: "h",
  port: 22,
  username: "bob",
  authMethod: "password",
  departmentId: "d",
  departmentName: null,
  hostKey: { algorithm: "ssh-ed25519", key: "KEY", fingerprint: "SHA256:x" },
  allowedRoots: [],
  lastCheck: { checkedAt: "t", stage: "host_key", code: "host_key_changed" },
  isChecking: true,
  session: {
    status: "connected",
    attempts: 1,
    maximumAttempts: 10,
    nextAttemptAt: null,
    cause: null,
    connectedAt: "t",
  },
  workspaceCount: 2,
  revision: 4,
  canManage: true,
  canOpenConsole: true,
  storedSecrets: { password: true, privateKey: false, passphrase: false },
};

describe("projectConnection", () => {
  it("never carries the key itself and resolves the effective roots", () => {
    const projected = projectConnection(connectionView as never);
    expect(projected.hostKey).toEqual({
      algorithm: "ssh-ed25519",
      fingerprint: "SHA256:x",
    });
    expect(projected.effectiveRoots).toEqual(["/home/bob"]);
    expect(projected.department).toEqual({ id: "d", name: null });
    expect(projected.lastCheck).toEqual({
      checkedAt: "t",
      stage: "host_key",
      code: "host_key_changed",
    });
    expect(projected.storedSecrets).toEqual(connectionView.storedSecrets);
    expect(projected).not.toHaveProperty("canOpenConsole");
  });

  it("handles a connection without key, check or secrets", () => {
    const projected = projectConnection(
      double({
        ...connectionView,
        hostKey: null,
        lastCheck: null,
        storedSecrets: null,
        allowedRoots: ["/x"],
      }),
    );
    expect(projected).toMatchObject({
      hostKey: null,
      lastCheck: null,
      storedSecrets: null,
      effectiveRoots: ["/x"],
    });
  });
});

describe("projectTest", () => {
  const step = { state: "passed", code: null } as const;

  it("reduces the presented key to algorithm and fingerprint", () => {
    const result = double({
      reachability: step,
      hostKey: step,
      authentication: { state: "failed", code: "password_rejected" },
      presentedHostKey: { algorithm: "a", key: "K", fingerprint: "F" },
      testedAt: "t",
    });
    expect(projectTest(result)).toEqual({
      reachability: step,
      hostKey: step,
      authentication: { state: "failed", code: "password_rejected" },
      presentedHostKey: { algorithm: "a", fingerprint: "F" },
      testedAt: "t",
    });
    expect(
      projectTest(double({ ...(result as object), presentedHostKey: null }))
        .presentedHostKey,
    ).toBeNull();
  });
});
