import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import {
  checkRunBranch,
  recordRunBranch,
  runBranchFor,
} from "@/definition/AgentPlanRunBranch";

import {
  readRunBranchBaseline,
  readSessionRunBranch,
  withRunBranch,
} from "./AgentPlanRunBranchCapture";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("node:fs/promises", () => ({ realpath: vi.fn() }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/definition/AgentPlanRunBranch", () => ({
  checkRunBranch: vi.fn(),
  recordRunBranch: vi.fn(),
  runBranchFor: vi.fn(),
}));
vi.mock("./AgentCanonicalPath", () => ({ isMissingPath: vi.fn() }));
vi.mock("./sessions/AgentSessionWorkspace", () => ({
  readWorkspaceGit: vi.fn(),
}));

const { realpath } = await import("node:fs/promises");
const { isMissingPath } = await import("./AgentCanonicalPath");
const { readWorkspaceGit } = await import("./sessions/AgentSessionWorkspace");

function scriptOf(overrides: object = {}): never {
  return stubOf({
    step: { id: "s1", ...overrides },
    workspace: { id: "w", name: "W", path: "/work" },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(realpath).mockResolvedValue("/real");
});

describe("readRunBranchBaseline", () => {
  it("skips remote scripts", async () => {
    const readGit = vi.fn();
    expect(
      await readRunBranchBaseline(
        stubOf({}),
        scriptOf({ executionTarget: { kind: "remote" } }),
        readGit,
      ),
    ).toBeNull();
    expect(
      await readRunBranchBaseline(
        stubOf({ remoteSteps: [{ step: { id: "s1" } }] }),
        scriptOf(),
        readGit,
      ),
    ).toBeNull();
    expect(readGit).not.toHaveBeenCalled();
  });

  it("reads the Git state of the real directory", async () => {
    const readGit = vi.fn().mockResolvedValue({ head: "a" });
    expect(
      await readRunBranchBaseline(
        stubOf({ remoteSteps: [{ step: { id: "other" } }] }),
        scriptOf({ executionTarget: { kind: "local" } }),
        readGit,
      ),
    ).toEqual({ directory: "/real", before: { head: "a" } });
  });

  it("uses the default reader and the given path when it is missing", async () => {
    vi.mocked(realpath).mockRejectedValue(new Error("enoent"));
    vi.mocked(isMissingPath).mockReturnValue(true);
    vi.mocked(readWorkspaceGit).mockResolvedValue(stubOf({ head: "b" }));
    expect(await readRunBranchBaseline(stubOf({}), scriptOf())).toEqual({
      directory: "/work",
      before: { head: "b" },
    });
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("logs other path errors", async () => {
    vi.mocked(realpath).mockRejectedValue(new Error("eacces"));
    vi.mocked(isMissingPath).mockReturnValue(false);
    const readGit = vi.fn().mockResolvedValue({});
    await readRunBranchBaseline(stubOf({}), scriptOf(), readGit);
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

describe("withRunBranch", () => {
  const baseline = stubOf({ directory: "/real", before: { head: "a" } });

  function contextOf(overrides: object = {}): never {
    return stubOf({
      baseline,
      script: scriptOf(),
      recordedAt: "now",
      readGit: vi.fn().mockResolvedValue({ head: "c" }),
      ...overrides,
    });
  }

  it("leaves results without baseline, success or with skip unchanged", async () => {
    const ok = { status: "succeeded" } as const;
    expect(await withRunBranch(ok, contextOf({ baseline: null }))).toBe(ok);
    const failed = { status: "failed" } as const;
    expect(await withRunBranch(failed, contextOf())).toBe(failed);
    const skipped = stubOf({ status: "succeeded", skipped: true });
    expect(await withRunBranch(skipped, contextOf())).toBe(skipped);
  });

  it("adds the recorded branch", async () => {
    vi.mocked(recordRunBranch).mockReturnValue(stubOf({ branch: "b" }));
    const result = await withRunBranch(
      { status: "succeeded", script: stubOf({ stdout: "out" }) },
      contextOf(),
    );
    expect(result).toMatchObject({ runBranch: { branch: "b" } });
    expect(recordRunBranch).toHaveBeenCalledWith(
      expect.objectContaining({ output: "out" }),
    );
  });

  it("falls back to output, null name and the default reader", async () => {
    vi.mocked(readWorkspaceGit).mockResolvedValue(stubOf({ head: "d" }));
    vi.mocked(recordRunBranch).mockReturnValue(null);
    const plain = { status: "succeeded", output: "o" } as const;
    const script = stubOf({
      step: { id: "s1" },
      workspace: { id: "w", path: "/p" },
    });
    const result = await withRunBranch(plain, {
      baseline,
      script,
      recordedAt: "now",
    });
    expect(result).toBe(plain);
    const recorded = vi.mocked(recordRunBranch).mock.calls[0]?.[0];
    expect(recorded?.output).toBe("o");
    expect(recorded?.workspace.name).toBeNull();
    await withRunBranch(
      { status: "succeeded" },
      { baseline, script, recordedAt: "now", readGit: vi.fn() },
    );
    expect(recordRunBranch).toHaveBeenLastCalledWith(
      expect.objectContaining({ output: null }),
    );
  });
});

describe("readSessionRunBranch", () => {
  it("compares the expected and actual branch", async () => {
    vi.mocked(runBranchFor).mockReturnValue("exp" as never);
    vi.mocked(checkRunBranch).mockReturnValue("match" as never);
    const readGit = vi.fn().mockResolvedValue("act");
    expect(await readSessionRunBranch([], "/dir", readGit)).toEqual({
      expected: "exp",
      actual: "act",
      check: "match",
    });
    expect(runBranchFor).toHaveBeenCalledWith([], "/real");
  });

  it("uses the default reader", async () => {
    vi.mocked(readWorkspaceGit).mockResolvedValue("g" as never);
    expect((await readSessionRunBranch([], "/dir")).actual).toBe("g");
  });
});
