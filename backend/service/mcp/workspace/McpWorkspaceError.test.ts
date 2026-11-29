import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { RemoteError } from "@/backend/error/RemoteErrors";

import {
  hideInvisibleProject,
  McpWorkspaceError,
  toMcpWorkspaceError,
} from "./McpWorkspaceError";

describe("McpWorkspaceError", () => {
  it("derives the status from the code and keeps the finding", () => {
    const plain = new McpWorkspaceError("not_found");
    expect(plain.status).toBe(404);
    expect(plain.detail).toBeNull();
    const detailed = new McpWorkspaceError("path_invalid", "denied");
    expect(detailed.status).toBe(400);
    expect(detailed.detail).toBe("denied");
  });
});

describe("toMcpWorkspaceError", () => {
  it("returns an interface error unchanged", () => {
    const error = new McpWorkspaceError("conflict");
    expect(toMcpWorkspaceError(error)).toBe(error);
  });

  it.each([
    ["remote_access_denied", null, "forbidden", null],
    ["remote_check_failed", "not_ssh", "check_failed", "not_ssh"],
    [
      "remote_blocked",
      "host_unknown",
      "connection_unavailable",
      "host_unknown",
    ],
    [
      "remote_host_key_invalid",
      "key_invalid",
      "invalid_request",
      "key_invalid",
    ],
    ["remote_connection_invalid", "not_ssh", "invalid_request", null],
    ["remote_connection_invalid", null, "invalid_request", null],
    ["remote_workspace_running", null, "running", null],
  ] as const)("maps %s", (code, failure, expected, detail) => {
    const mapped = toMcpWorkspaceError(new RemoteError(code, failure));
    expect(mapped?.code).toBe(expected);
    expect(mapped?.detail).toBe(detail);
  });

  it("leaves a remote error without a public code internal", () => {
    expect(
      toMcpWorkspaceError(new RemoteError("remote_setup_failed")),
    ).toBeNull();
  });

  it("maps workspace errors and local path findings", () => {
    expect(toMcpWorkspaceError(new AgentError("workspace_in_use"))?.code).toBe(
      "in_use",
    );
    const path = toMcpWorkspaceError(new AgentError("workspace_path_denied"));
    expect(path?.code).toBe("path_invalid");
    expect(path?.detail).toBe("denied");
  });

  it("leaves unknown agent errors and other failures internal", () => {
    expect(
      toMcpWorkspaceError(new AgentError("workspace_path_nonsense" as never)),
    ).toBeNull();
    expect(toMcpWorkspaceError(new AgentError("profile_in_use"))).toBeNull();
    expect(toMcpWorkspaceError(new Error("boom"))).toBeNull();
  });
});

describe("hideInvisibleProject", () => {
  it("returns the result of the work", async () => {
    await expect(hideInvisibleProject(async () => 5)).resolves.toBe(5);
  });

  it("turns an access denial into not_found and rethrows the rest", async () => {
    await expect(
      hideInvisibleProject(async () => {
        throw new AgentError("workspace_access_denied");
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    const other = new AgentError("workspace_in_use");
    await expect(
      hideInvisibleProject(async () => {
        throw other;
      }),
    ).rejects.toBe(other);
    const plain = new Error("x");
    await expect(
      hideInvisibleProject(async () => {
        throw plain;
      }),
    ).rejects.toBe(plain);
  });
});
