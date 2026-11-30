import { createHash } from "node:crypto";
import { lstat, readdir, rm } from "node:fs/promises";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanRun } from "@/backend/agents/AgentPlanRunInput";
import { readArchiveSteps } from "@/backend/agents/PageAgentRecordInput";
import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";

import {
  artifactDirectory,
  artifactExists,
  requireArtifactId,
  writeArtifact,
} from "./AgentArtifactPath";
import { AgentRunArchive } from "./AgentRunArchive";

import type { Stats } from "node:fs";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { PageAgentRunRecord } from "@/definition/PageAgent";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

vi.mock("node:fs/promises", () => ({
  lstat: vi.fn(),
  readdir: vi.fn(),
  rm: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));
vi.mock("@/backend/agents/AgentPlanRunInput", () => ({ readPlanRun: vi.fn() }));
vi.mock("@/backend/agents/PageAgentRecordInput", () => ({
  readArchiveSteps: vi.fn(),
}));
vi.mock("./AgentArtifactPath", () => ({
  artifactDirectory: vi.fn(async () => undefined),
  artifactExists: vi.fn(async () => false),
  requireArtifactId: vi.fn(),
  writeArtifact: vi.fn(async () => undefined),
}));
vi.mock("./AgentPlanOutput", () => ({
  sanitizeArtifactText: vi.fn((text: string) => `clean:${text}`),
}));

const repository = {
  pinInput: vi.fn(),
  findInput: vi.fn(),
  find: vi.fn(),
  save: vi.fn(),
  discardInput: vi.fn(),
  markArchived: vi.fn(),
  unarchived: vi.fn(),
  snapshotText: vi.fn(),
  keys: vi.fn(),
  get: vi.fn(),
};
const archive = new AgentRunArchive(repository, "/data/agents");

function identifier(planRunId: string, stepId: string): string {
  return createHash("sha256").update(`${planRunId}\n${stepId}`).digest("hex");
}

function record(
  overrides: Partial<PageAgentRunRecord> = {},
): PageAgentRunRecord {
  return {
    agentId: "agent",
    runId: "run1",
    userId: "u1",
    input: "in ``` fence",
    result: "out",
    status: "succeeded",
    ...overrides,
  } as unknown as PageAgentRunRecord;
}

function run(steps: readonly unknown[], status = "succeeded"): AgentPlanRun {
  return {
    id: "r1",
    userId: "u1",
    startedAt: "2026-01-01T00:00:00.000Z",
    status,
    steps,
  } as unknown as AgentPlanRun;
}

const archiveStep = {
  stepId: "s1",
  agentId: "agent",
  model: "m",
  reasoningEffort: "low",
  input: "raw",
};

const snapshot = {} as unknown as AgentPlanSnapshot;

interface FsEntry {
  readonly name: string;
  readonly isDirectory: () => boolean;
  readonly isFile: () => boolean;
}

function directoryStat(isDirectory: boolean): Stats {
  return { isDirectory: () => isDirectory } as unknown as Stats;
}

function fsEntry(name: string, kind: "dir" | "file"): FsEntry {
  return {
    name,
    isDirectory: () => kind === "dir",
    isFile: () => kind === "file",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  repository.save.mockImplementation(async (value: unknown) => value);
  vi.mocked(readArchiveSteps).mockReturnValue([archiveStep] as never);
});

describe("input", () => {
  it("pins the redacted prompt", async () => {
    await archive.input("r1", "s1", "secret");
    expect(repository.pinInput).toHaveBeenCalledWith("r1", "s1", {
      prompt: "clean:secret",
      startedAt: expect.any(String) as string,
    });
  });
});

describe("sentPrompt", () => {
  const step = { planRunId: "r1", stepId: "s1", agentId: "agent" };

  it("answers with the pinned prompt", async () => {
    repository.findInput.mockResolvedValue({ prompt: "pinned" });
    await expect(archive.sentPrompt("u1", step)).resolves.toBe("pinned");
  });

  it("answers from the record of the executor", async () => {
    repository.findInput.mockResolvedValue(null);
    repository.find.mockResolvedValue(record());
    await expect(archive.sentPrompt("u1", step)).resolves.toBe("in ``` fence");
    expect(repository.find).toHaveBeenCalledWith(
      "agent",
      identifier("r1", "s1"),
    );
  });

  it("gives another person and a missing record nothing", async () => {
    repository.findInput.mockResolvedValue(null);
    repository.find.mockResolvedValue(record());
    await expect(archive.sentPrompt("u2", step)).resolves.toBeNull();
    repository.find.mockResolvedValue(null);
    await expect(archive.sentPrompt("u1", step)).resolves.toBeNull();
  });
});

describe("complete", () => {
  it.each([
    [
      "succeeded",
      { status: "succeeded", output: "done" },
      "succeeded",
      "clean:done",
    ],
    [
      "confirmed cancellation",
      { status: "cancelled", cancellation: "confirmed" },
      "cancelled",
      "clean:The run was stopped before it finished.",
    ],
    [
      "timeout",
      { status: "failed", error: "timeout" },
      "timeout",
      "clean:timeout",
    ],
    [
      "check timeout",
      { status: "failed", error: "check_timeout" },
      "timeout",
      "clean:check_timeout",
    ],
    ["failure", { status: "failed", error: "boom" }, "failed", "clean:boom"],
  ])("records a %s", async (label, result, status, text) => {
    repository.findInput.mockResolvedValue(null);
    await archive.complete(run([{ id: "s1", ...result }]), snapshot);
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status,
        result: text,
        input: "clean:raw",
        startedAt: "2026-01-01T00:00:00.000Z",
        runId: identifier("r1", "s1"),
      }),
    );
    expect(repository.discardInput).toHaveBeenCalledWith("r1", "s1");
    expect(writeArtifact).toHaveBeenCalledWith(
      expect.stringMatching(/\/data\/agents\/agent\/runs\/.*\.md$/u),
      expect.stringContaining("## Result"),
    );
    expect(repository.markArchived).toHaveBeenCalledWith("r1");
  });

  it("uses the pinned input and start time", async () => {
    repository.findInput.mockResolvedValue({
      prompt: "pinned",
      startedAt: "2026-02-02T00:00:00.000Z",
    });
    await archive.complete(
      run([{ id: "s1", status: "succeeded", output: "x" }], "running"),
      snapshot,
    );
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        input: "pinned",
        startedAt: "2026-02-02T00:00:00.000Z",
      }),
    );
    expect(repository.markArchived).not.toHaveBeenCalled();
  });

  it.each([
    [[]],
    [[{ id: "s1", status: "waiting" }]],
    [[{ id: "s1", status: "cancelled", cancellation: "requested" }]],
  ])("skips steps without a run: %j", async (steps) => {
    await archive.complete(run(steps), snapshot);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it("reports a failure instead of throwing", async () => {
    repository.findInput.mockRejectedValue(new Error("db"));
    await expect(
      archive.complete(run([{ id: "s1", status: "succeeded" }]), snapshot),
    ).resolves.toBeUndefined();
    expect(logCaughtError).toHaveBeenCalled();
    expect(logDiagnostic).toHaveBeenCalled();
  });
});

describe("recover", () => {
  it("repairs runs, missing files and orphaned files", async () => {
    repository.unarchived.mockResolvedValue([
      { id: "r1", viewJson: "{}", snapshotJson: "ref" },
    ]);
    repository.snapshotText.mockResolvedValue("{}");
    vi.mocked(readPlanRun).mockReturnValue(run([]));
    repository.keys.mockResolvedValue([
      { agentId: "agent", runId: "present" },
      { agentId: "agent", runId: "missing" },
    ]);
    vi.mocked(artifactExists).mockImplementation(async (file) =>
      String(file).includes("present"),
    );
    repository.get.mockResolvedValue(record({ runId: "missing" }));
    const orphan = `${"a".repeat(64)}.md`;
    const knownFile = `${"b".repeat(64)}.md`;
    vi.mocked(lstat).mockImplementation(async (directory) =>
      String(directory).endsWith("missing-dir")
        ? Promise.reject(Object.assign(new Error("x"), { code: "ENOENT" }))
        : directoryStat(true),
    );
    vi.mocked(readdir).mockImplementation((async (directory: string) => {
      if (directory === "/data/agents")
        return [
          fsEntry("agent", "dir"),
          fsEntry("not a valid id!", "dir"),
          fsEntry("file.txt", "file"),
        ];
      return [
        fsEntry(orphan, "file"),
        fsEntry(knownFile, "file"),
        fsEntry("notes.md", "file"),
        fsEntry(`${"c".repeat(64)}.md`, "dir"),
      ];
    }) as never);
    repository.keys.mockResolvedValue([
      { agentId: "agent", runId: "present" },
      { agentId: "agent", runId: "missing" },
      { agentId: "agent", runId: "b".repeat(64) },
    ]);
    await archive.recover();
    expect(repository.markArchived).toHaveBeenCalledWith("r1");
    expect(repository.get).toHaveBeenCalledWith("agent", "missing");
    expect(rm).toHaveBeenCalledTimes(1);
    expect(rm).toHaveBeenCalledWith(`/data/agents/agent/runs/${orphan}`, {
      force: true,
    });
  });

  it("ignores missing and linked directories", async () => {
    repository.unarchived.mockResolvedValue([]);
    repository.keys.mockResolvedValue([]);
    vi.mocked(lstat).mockRejectedValueOnce(
      Object.assign(new Error("x"), { code: "ENOENT" }),
    );
    await archive.recover();
    vi.mocked(lstat).mockResolvedValueOnce(directoryStat(false));
    await archive.recover();
    expect(readdir).not.toHaveBeenCalled();
    expect(logDiagnostic).not.toHaveBeenCalled();
  });

  it.each([new Error("denied"), null, "text"])(
    "reports an unexpected directory error %j",
    async (error) => {
      repository.unarchived.mockResolvedValue([]);
      repository.keys.mockResolvedValue([]);
      vi.mocked(lstat).mockRejectedValueOnce(error);
      await archive.recover();
      expect(logDiagnostic).toHaveBeenCalled();
    },
  );

  it("keeps going when one record cannot be repaired", async () => {
    repository.unarchived.mockResolvedValue([
      { id: "r1", viewJson: "not json", snapshotJson: "ref" },
    ]);
    repository.keys.mockRejectedValue(new Error("db"));
    await expect(archive.recover()).resolves.toBeUndefined();
    expect(logDiagnostic).toHaveBeenCalled();
  });
});

describe("read", () => {
  it("returns the record and its markdown", async () => {
    repository.find.mockResolvedValue(record());
    const result = await archive.read("u1", "agent", "run1");
    expect(result.markdown).toContain("# Agent run run1");
    expect(result.markdown).toContain("## Input");
    expect(requireArtifactId).toHaveBeenCalledWith("run1");
    expect(artifactDirectory).toHaveBeenCalled();
  });

  it("still answers when the file cannot be written", async () => {
    repository.find.mockResolvedValue(record());
    vi.mocked(writeArtifact).mockRejectedValueOnce(new Error("disk"));
    await expect(archive.read("u1", "agent", "run1")).resolves.toMatchObject({
      record: expect.objectContaining({ runId: "run1" }) as PageAgentRunRecord,
    });
    expect(logDiagnostic).toHaveBeenCalled();
  });

  it.each([null, record({ userId: "u2" })])(
    "denies %j without revealing it",
    async (stored) => {
      repository.find.mockResolvedValue(stored);
      await expect(archive.read("u1", "agent", "run1")).rejects.toMatchObject({
        message: expect.any(String) as string,
      });
    },
  );
});

describe("removeRecordFiles", () => {
  it("removes the file of every record", async () => {
    await archive.removeRecordFiles([
      { agentId: "a", runId: "r1" },
      { agentId: "b", runId: "r2" },
    ]);
    expect(rm).toHaveBeenCalledWith("/data/agents/a/runs/r1.md", {
      force: true,
    });
    expect(rm).toHaveBeenCalledWith("/data/agents/b/runs/r2.md", {
      force: true,
    });
  });

  it("removes nothing when an identifier is invalid", async () => {
    vi.mocked(requireArtifactId).mockImplementationOnce(() => {
      throw new Error("invalid");
    });
    await expect(
      archive.removeRecordFiles([{ agentId: "a", runId: "r1" }]),
    ).rejects.toThrow("invalid");
    expect(rm).not.toHaveBeenCalled();
  });
});
