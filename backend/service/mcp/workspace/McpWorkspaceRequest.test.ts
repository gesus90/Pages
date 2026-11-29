import { describe, expect, it } from "vitest";

import { McpWorkspaceRequest } from "./McpWorkspaceRequest";

const FINGERPRINT = `SHA256:${"a".repeat(43)}`;

function rejects(work: () => unknown): void {
  expect(work).toThrow(expect.objectContaining({ code: "invalid_request" }));
}

const endpoint = {
  host: "h",
  port: 22,
  username: "u",
  authMethod: "password",
} as const;

describe("McpWorkspaceRequest queries", () => {
  it("parses list and folder queries", () => {
    expect(
      McpWorkspaceRequest.workspaceList(
        new URLSearchParams("projectId=p&kind=local"),
      ),
    ).toEqual({ projectId: "p", kind: "local" });
    expect(
      McpWorkspaceRequest.folders(new URLSearchParams("path=/a&showHidden=1")),
    ).toEqual({ path: "/a", showHidden: "1" });
  });

  it("rejects a repeated or unknown parameter", () => {
    rejects(() =>
      McpWorkspaceRequest.workspaceList(new URLSearchParams("kind=a&kind=b")),
    );
    rejects(() =>
      McpWorkspaceRequest.folders(new URLSearchParams("showHidden=0")),
    );
  });
});

describe("McpWorkspaceRequest workspace bodies", () => {
  it("accepts local and remote creation and rejects a mixture", () => {
    expect(
      McpWorkspaceRequest.workspaceCreate({
        kind: "local",
        name: "n",
        path: "/p",
        projectId: "x",
      }),
    ).toMatchObject({ kind: "local" });
    expect(
      McpWorkspaceRequest.workspaceCreate({
        kind: "remote",
        name: "n",
        path: "/p",
        projectId: "x",
        connectionId: "c",
      }),
    ).toMatchObject({ kind: "remote" });
    rejects(() =>
      McpWorkspaceRequest.workspaceCreate({
        kind: "local",
        name: "n",
        path: "/p",
        projectId: "x",
        connectionId: "c",
      }),
    );
  });

  it("requires a changed field for an update", () => {
    expect(
      McpWorkspaceRequest.workspaceUpdate({ revision: 1, name: "n" }),
    ).toEqual({ revision: 1, name: "n" });
    rejects(() => McpWorkspaceRequest.workspaceUpdate({ revision: 1 }));
  });

  it("parses removals and the empty body", () => {
    expect(
      McpWorkspaceRequest.removal({ revision: 2, confirmed: true }),
    ).toEqual({ revision: 2, confirmed: true });
    rejects(() => McpWorkspaceRequest.removal({ revision: 0 }));
    expect(() => McpWorkspaceRequest.empty({})).not.toThrow();
    rejects(() => McpWorkspaceRequest.empty({ a: 1 }));
  });
});

describe("McpWorkspaceRequest connection bodies", () => {
  it("accepts a creation with a fingerprint and rejects a bad one", () => {
    expect(
      McpWorkspaceRequest.connectionCreate({
        name: "n",
        ...endpoint,
        departmentId: "d",
        hostKeyFingerprint: FINGERPRINT,
      }),
    ).toMatchObject({ hostKeyFingerprint: FINGERPRINT });
    rejects(() =>
      McpWorkspaceRequest.connectionCreate({
        name: "n",
        ...endpoint,
        departmentId: "d",
        hostKeyFingerprint: "SHA256:short",
      }),
    );
  });

  it("requires a changed field for a connection update", () => {
    expect(
      McpWorkspaceRequest.connectionUpdate({
        revision: 1,
        confirmed: true,
        port: 2222,
      }),
    ).toMatchObject({ port: 2222 });
    rejects(() =>
      McpWorkspaceRequest.connectionUpdate({ revision: 1, confirmed: true }),
    );
  });

  it("parses a connection test", () => {
    expect(
      McpWorkspaceRequest.connectionTest({ connectionId: "c", ...endpoint }),
    ).toMatchObject({ connectionId: "c" });
    rejects(() => McpWorkspaceRequest.connectionTest({ host: "h" }));
  });
});
