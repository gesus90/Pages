import { describe, expect, it, vi } from "vitest";

import { encryptGitHubToken } from "@/backend/github/GitHubTokenCrypto";
import * as LogRedaction from "@/backend/logging/LogRedaction";

import { RunnerGitHubContext } from "./RunnerGitHubContext";

import type { ProjectRepository } from "@/backend/database/repositories/ProjectRepository";

const tokenKey = Buffer.alloc(32, 7);

function createContext(input: {
  repoUrl?: string | null;
  encrypted?: string | null;
}): RunnerGitHubContext {
  const projects = {
    findIntegration: vi.fn(() =>
      Promise.resolve(
        input.repoUrl === null || input.repoUrl === undefined
          ? null
          : { repoUrl: input.repoUrl },
      ),
    ),
    findTokenEncrypted: vi.fn(() => Promise.resolve(input.encrypted ?? null)),
  };
  return new RunnerGitHubContext(
    projects as unknown as ProjectRepository,
    tokenKey,
  );
}

describe("RunnerGitHubContext.repository", () => {
  it("resolves owner and repository", async () => {
    const context = createContext({
      repoUrl: "https://github.com/acme/app.git",
    });

    expect(await context.repository("p1")).toBe("acme/app");
  });

  it.each([
    null,
    "https://example.com/acme/app",
    "https://github.com/ac me/app",
    "https://github.com/acme/..",
    "https://github.com/acme/.",
  ])("rejects %s", async (repoUrl) => {
    const context = createContext({ repoUrl });

    await expect(context.repository("p1")).rejects.toThrow(
      "Project GitHub repository required",
    );
  });
});

describe("RunnerGitHubContext.token", () => {
  it("requires a stored token", async () => {
    await expect(createContext({}).token("p1")).rejects.toThrow(
      "Project GitHub token required",
    );
  });

  it("decrypts and registers a valid token", async () => {
    const spy = vi.spyOn(LogRedaction, "registerLogSecret");
    const context = createContext({
      encrypted: encryptGitHubToken("ghp_token", tokenKey),
    });

    expect(await context.token("p1")).toBe("ghp_token");
    expect(spy).toHaveBeenCalledWith("ghp_token");
  });

  it.each(["with space", ""])("rejects the token %j", async (plain) => {
    const context = createContext({
      encrypted: encryptGitHubToken(plain, tokenKey),
    });

    await expect(context.token("p1")).rejects.toThrow(
      "Invalid project GitHub token",
    );
  });
});
