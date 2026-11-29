import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  checkSessionWorkspace,
  readWorkspaceGit,
} from "./AgentSessionWorkspace";

import type { WorkspaceFiles } from "./AgentSessionWorkspace";

const fsMocks = vi.hoisted(() => ({
  open: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
}));

vi.mock("node:fs/promises", () => fsMocks);
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const COMMIT = "a".repeat(40);

interface Tree {
  /** Directories by path. */
  readonly directories?: readonly string[];
  /** Files by path with their start. */
  readonly files?: Readonly<Record<string, string>>;
}

function filesOf(tree: Tree): WorkspaceFiles {
  const directories = new Set(tree.directories ?? []);
  const files = tree.files ?? {};
  return {
    realpath: async (target) => target,
    isDirectory: async (target) => {
      if (directories.has(target)) return true;
      return target in files ? false : null;
    },
    readStart: async (target) => {
      const text = files[target];
      if (text === undefined) throw new Error(`missing ${target}`);
      return text;
    },
  };
}

function enoent(): Error {
  return Object.assign(new Error("gone"), { code: "ENOENT" });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readWorkspaceGit", () => {
  it("reads the branch from a Git directory above the workspace", async () => {
    const files = filesOf({
      directories: ["/repo/.git"],
      files: { "/repo/.git/HEAD": "ref: refs/heads/main\n" },
    });
    await expect(readWorkspaceGit("/repo/sub/deep", files)).resolves.toEqual({
      state: "branch",
      branch: "main",
    });
  });

  it("reads a detached commit", async () => {
    const files = filesOf({
      directories: ["/repo/.git"],
      files: { "/repo/.git/HEAD": `${COMMIT}\n` },
    });
    await expect(readWorkspaceGit("/repo", files)).resolves.toEqual({
      state: "detached",
      commit: COMMIT,
    });
  });

  it("reports a HEAD that names neither branch nor commit as unreadable", async () => {
    const files = filesOf({
      directories: ["/repo/.git"],
      files: { "/repo/.git/HEAD": "garbage" },
    });
    await expect(readWorkspaceGit("/repo", files)).resolves.toEqual({
      state: "unreadable",
    });
  });

  it("follows a gitdir pointer file of a worktree", async () => {
    const files = filesOf({
      files: {
        "/work/tree/.git": "gitdir: ../../store/wt\n",
        "/store/wt/HEAD": "ref: refs/heads/feature\n",
      },
    });
    await expect(readWorkspaceGit("/work/tree", files)).resolves.toEqual({
      state: "branch",
      branch: "feature",
    });
  });

  it("reports no repository for a pointer file without a directory", async () => {
    const files = filesOf({ files: { "/work/.git": "nonsense" } });
    await expect(readWorkspaceGit("/work", files)).resolves.toEqual({
      state: "no_repository",
    });
  });

  it("reports no repository when the root is reached", async () => {
    await expect(readWorkspaceGit("/a/b", filesOf({}))).resolves.toEqual({
      state: "no_repository",
    });
  });

  it("stops searching after the maximum depth", async () => {
    const deep = `/${Array.from({ length: 70 }, () => "d").join("/")}`;
    await expect(readWorkspaceGit(deep, filesOf({}))).resolves.toEqual({
      state: "no_repository",
    });
  });

  it("reports an unreadable repository and logs the failure", async () => {
    const files = filesOf({ directories: ["/repo/.git"] });
    await expect(readWorkspaceGit("/repo", files)).resolves.toEqual({
      state: "unreadable",
    });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("reads real files through the default access", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    fsMocks.stat.mockResolvedValue({ isDirectory: () => true });
    fsMocks.open.mockResolvedValue({
      read: async (buffer: Buffer) => {
        const text = "ref: refs/heads/dev";
        buffer.write(text);
        return { bytesRead: text.length };
      },
      close,
    });
    await expect(readWorkspaceGit("/repo")).resolves.toEqual({
      state: "branch",
      branch: "dev",
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("treats a missing marker as absent and a failing stat as unreadable", async () => {
    fsMocks.stat.mockRejectedValueOnce(enoent());
    fsMocks.stat.mockRejectedValueOnce(enoent());
    await expect(readWorkspaceGit("/x")).resolves.toEqual({
      state: "no_repository",
    });
    fsMocks.stat.mockRejectedValueOnce(new Error("denied"));
    await expect(readWorkspaceGit("/x")).resolves.toEqual({
      state: "unreadable",
    });
  });
});

describe("checkSessionWorkspace", () => {
  const assignment = { directory: "/ws/project", workspace: "/ws" };

  it("returns the real directory with its Git state", async () => {
    const files = filesOf({
      directories: ["/ws/project", "/ws/project/.git"],
      files: { "/ws/project/.git/HEAD": "ref: refs/heads/main" },
    });
    await expect(
      checkSessionWorkspace(assignment, "now", files),
    ).resolves.toEqual({
      directory: "/ws/project",
      git: { state: "branch", branch: "main" },
      checkedAt: "now",
    });
  });

  it("accepts the workspace itself", async () => {
    const files = filesOf({ directories: ["/ws"] });
    const result = await checkSessionWorkspace(
      { directory: "/ws", workspace: "/ws" },
      "now",
      files,
    );
    expect(result.directory).toBe("/ws");
  });

  it("rejects a directory outside the workspace", async () => {
    const files = filesOf({ directories: ["/other"] });
    await expect(
      checkSessionWorkspace(
        { directory: "/other", workspace: "/ws" },
        "t",
        files,
      ),
    ).rejects.toMatchObject({ code: "workspace_path_invalid" });
  });

  it("rejects a directory that is not a directory or is gone", async () => {
    await expect(
      checkSessionWorkspace(assignment, "t", filesOf({})),
    ).rejects.toBeInstanceOf(AgentError);
    await expect(
      checkSessionWorkspace(
        assignment,
        "t",
        filesOf({ files: { "/ws/project": "" } }),
      ),
    ).rejects.toMatchObject({ code: "workspace_path_invalid" });
  });

  it("rejects a path that cannot be resolved and logs it", async () => {
    const files: WorkspaceFiles = {
      ...filesOf({}),
      realpath: async () => {
        throw enoent();
      },
    };
    await expect(
      checkSessionWorkspace(assignment, "t", files),
    ).rejects.toMatchObject({ code: "workspace_path_invalid" });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("uses the default file access", async () => {
    fsMocks.realpath.mockImplementation(async (target: string) => target);
    fsMocks.stat.mockResolvedValue({ isDirectory: () => true });
    fsMocks.open.mockResolvedValue({
      read: async () => ({ bytesRead: 0 }),
      close: async () => undefined,
    });
    const result = await checkSessionWorkspace(assignment, "t");
    expect(result.git).toEqual({ state: "unreadable" });
  });
});
