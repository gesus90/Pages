import { beforeEach, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanGitHubCredentials } from "./AgentPlanGitHubCredentials";

import type { AgentGitBridgeSetting } from "@/backend/config/AgentGitBridgeConfig";
import type { ResolvedAgentWorkspace } from "@/definition/AgentWorkspace";

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  decrypt: vi.fn(),
  registerSecret: vi.fn(),
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("@/backend/github/GitHubGitAccess", () => ({
  probeGitHubWriteAccess: mocks.probe,
}));
vi.mock("@/backend/github/GitHubTokenCrypto", () => ({
  decryptGitHubToken: mocks.decrypt,
}));
vi.mock("@/backend/logging/LogRedaction", () => ({
  registerLogSecret: mocks.registerSecret,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
  logDiagnostic: mocks.logDiagnostic,
}));

const REPO_URL = "https://github.com/owner/repo";

function isWorkspace(value: unknown): value is ResolvedAgentWorkspace {
  return typeof value === "object" && value !== null;
}

function workspaceOf(extra: object = {}): ResolvedAgentWorkspace {
  const value: unknown = {
    id: "workspace",
    projectId: "project",
    path: "/work",
    directoryIdentity: "identity",
    github: { repoUrl: REPO_URL },
    ...extra,
  };
  if (!isWorkspace(value)) throw new Error("fixture");
  return value;
}

const findIntegration = vi.fn();
const findTokenEncrypted = vi.fn();
const resolveWorkspace = vi.fn();
const requireManagement = vi.fn();
const probeWriteAccess = vi.fn();

const setting: AgentGitBridgeSetting = {
  projectId: "project",
  planId: "plan",
  stepId: "step",
  repository: "owner/repo",
  sshAlias: "alias",
  pushRefs: ["main"],
};

function credentials(
  gitBridges?: readonly AgentGitBridgeSetting[],
  withProbe = true,
): AgentPlanGitHubCredentials {
  return new AgentPlanGitHubCredentials({
    projects: { findIntegration, findTokenEncrypted },
    workspaces: { resolve: resolveWorkspace, requireManagement },
    tokenKey: Buffer.alloc(32),
    probeWriteAccess: withProbe ? probeWriteAccess : undefined,
    gitBridges,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  resolveWorkspace.mockResolvedValue(workspaceOf());
  requireManagement.mockResolvedValue(undefined);
  findIntegration.mockResolvedValue({ repoUrl: REPO_URL });
  findTokenEncrypted.mockResolvedValue("encrypted");
  mocks.decrypt.mockReturnValue("token");
  probeWriteAccess.mockResolvedValue("verified");
  mocks.probe.mockResolvedValue("unknown");
});

it("resolves the token and probes the write access", async () => {
  expect(await credentials().resolve("user", workspaceOf())).toEqual({
    status: "available",
    repository: "owner/repo",
    token: "token",
    writeAccess: "verified",
  });
  expect(mocks.registerSecret).toHaveBeenCalledWith("token");
});

it("probes through the network client by default", async () => {
  const access = await credentials(undefined, false).resolve(
    "user",
    workspaceOf(),
  );
  expect(access).toMatchObject({ writeAccess: "unknown" });
});

it("refuses a workspace that changed since the plan was prepared", async () => {
  for (const changed of [
    { path: "/other" },
    { directoryIdentity: "other" },
    { github: { repoUrl: "https://github.com/owner/other" } },
  ]) {
    resolveWorkspace.mockResolvedValueOnce(workspaceOf(changed));
    await expect(
      credentials().resolve("user", workspaceOf()),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  }
});

it("reports missing project management as unavailable and rethrows other failures", async () => {
  requireManagement.mockRejectedValueOnce(
    new AgentError("workspace_management_denied"),
  );
  expect(await credentials().resolve("user", workspaceOf())).toEqual({
    status: "unavailable",
    reason: "project write access required",
  });
  const other = new AgentError("plan_invalid");
  requireManagement.mockRejectedValueOnce(other);
  await expect(credentials().resolve("user", workspaceOf())).rejects.toBe(
    other,
  );
  const plain = new Error("database");
  requireManagement.mockRejectedValueOnce(plain);
  await expect(credentials().resolve("user", workspaceOf())).rejects.toBe(
    plain,
  );
});

it("refuses an integration that is missing or names another repository", async () => {
  findIntegration.mockResolvedValueOnce(null);
  await expect(
    credentials().resolve("user", workspaceOf()),
  ).rejects.toMatchObject({ code: "plan_context_changed" });
  findIntegration.mockResolvedValueOnce({
    repoUrl: "https://github.com/owner/other",
  });
  await expect(
    credentials().resolve("user", workspaceOf()),
  ).rejects.toMatchObject({ code: "plan_context_changed" });
});

it("reports an invalid repository address as unavailable", async () => {
  for (const repoUrl of [
    "https://gitlab.com/owner/repo",
    "https://github.com/own er/repo",
    "https://github.com/owner/..",
  ]) {
    resolveWorkspace.mockResolvedValueOnce(
      workspaceOf({ github: { repoUrl } }),
    );
    findIntegration.mockResolvedValueOnce({ repoUrl });
    expect(
      await credentials().resolve("user", workspaceOf({ github: { repoUrl } })),
    ).toEqual({
      status: "unavailable",
      reason: "invalid project GitHub repository",
    });
  }
});

it("reports a missing, undecryptable or malformed token as unavailable", async () => {
  findTokenEncrypted.mockResolvedValueOnce(null);
  expect(await credentials().resolve("user", workspaceOf())).toMatchObject({
    reason: "project GitHub token not configured",
  });
  mocks.decrypt.mockImplementationOnce(() => {
    throw new Error("bad key");
  });
  expect(await credentials().resolve("user", workspaceOf())).toMatchObject({
    reason: "project GitHub token cannot be decrypted",
  });
  expect(mocks.logCaughtError).toHaveBeenCalled();
  for (const token of ["", "with space"]) {
    mocks.decrypt.mockReturnValueOnce(token);
    expect(await credentials().resolve("user", workspaceOf())).toMatchObject({
      reason: "project GitHub token invalid",
    });
  }
  expect(mocks.registerSecret).not.toHaveBeenCalled();
});

it("selects no bridge without a configured entry for exactly this step", async () => {
  const execution = { planId: "plan", stepId: "step" };
  expect(
    await credentials().resolveBridge("user", workspaceOf(), execution),
  ).toBeNull();
  for (const other of [
    { ...setting, projectId: "other" },
    { ...setting, planId: "other" },
    { ...setting, stepId: "other" },
  ])
    expect(
      await credentials([other]).resolveBridge(
        "user",
        workspaceOf(),
        execution,
      ),
    ).toBeNull();
});

it("grants a bridge that stays live and checks the access again on demand", async () => {
  const grant = await credentials([setting]).resolveBridge(
    "user",
    workspaceOf(),
    { planId: "plan", stepId: "step" },
  );
  expect(grant).toMatchObject({
    repository: "owner/repo",
    sshAlias: "alias",
    pushRefs: ["main"],
  });
  expect(await grant?.isAuthorized()).toBe(true);
  requireManagement.mockRejectedValueOnce(
    new AgentError("workspace_management_denied"),
  );
  expect(await grant?.isAuthorized()).toBe(false);
});

it("keeps the bridge off when the executor no longer qualifies", async () => {
  const execution = { planId: "plan", stepId: "step" };
  const bridge = credentials([setting]);
  resolveWorkspace.mockResolvedValueOnce(workspaceOf({ path: "/other" }));
  expect(
    await bridge.resolveBridge("user", workspaceOf(), execution),
  ).toBeNull();
  resolveWorkspace.mockResolvedValueOnce(
    workspaceOf({ directoryIdentity: "other" }),
  );
  expect(
    await bridge.resolveBridge("user", workspaceOf(), execution),
  ).toBeNull();
  requireManagement.mockRejectedValueOnce(
    new AgentError("workspace_management_denied"),
  );
  expect(
    await bridge.resolveBridge("user", workspaceOf(), execution),
  ).toBeNull();
  findIntegration.mockResolvedValueOnce(null);
  expect(
    await bridge.resolveBridge("user", workspaceOf(), execution),
  ).toBeNull();
  findIntegration.mockResolvedValueOnce({
    repoUrl: "https://github.com/owner/other",
  });
  expect(
    await bridge.resolveBridge("user", workspaceOf(), execution),
  ).toBeNull();
  expect(mocks.logDiagnostic).toHaveBeenCalledTimes(5);
});
