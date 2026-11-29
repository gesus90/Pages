import { randomUUID } from "node:crypto";
import { chmod, lstat, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { downloadOfficialArchive } from "./AgentToolArchive";
import { installAntigravityRelease } from "./AntigravityRelease";

import type { Stats } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import type { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import type {
  CliProcessResult,
  CliRunRequest,
} from "@/backend/agents/cli/CliContracts";
import type { CliToolLocation } from "@/definition/AgentConnection";
import type { AgentToolLocation } from "./AgentToolContracts";

vi.mock("node:fs/promises", () => ({
  chmod: vi.fn(),
  lstat: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
}));
vi.mock("./AgentToolArchive", () => ({ downloadOfficialArchive: vi.fn() }));

const RELEASE = "/tools/antigravity/generation";
const SIGNAL = new AbortController().signal;
const OK: CliProcessResult = {
  exitCode: 0,
  stdout: "",
  stderr: "",
  errorCode: null,
};

function candidate(release: string | null): AgentToolLocation {
  return {
    file: `${RELEASE}/agy`,
    source: "managed",
    release,
    version: "1.0.0",
  };
}

let actual: typeof FsPromises;
const TEST_FILE = fileURLToPath(import.meta.url);
const SANDBOX = pagesTempDirectory("antigravity-release", randomUUID());
const LINK = path.join(SANDBOX, "link");

/** Real metadata of a regular file, a directory or a symbolic link. */
function metadata(kind: "file" | "directory" | "link"): Promise<Stats> {
  if (kind === "file") return actual.lstat(TEST_FILE);
  return actual.lstat(kind === "directory" ? path.dirname(TEST_FILE) : LINK);
}

beforeAll(async () => {
  actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
  await actual.mkdir(SANDBOX, { recursive: true });
  await actual.symlink(TEST_FILE, LINK);
});

afterAll(async () => {
  await actual.rm(SANDBOX, { recursive: true, force: true });
});

const locate = vi.fn<(binary: string) => Promise<CliToolLocation>>();
const run = vi.fn<CliProcessRunner["run"]>();
const home = vi.fn();

function input(
  overrides: { release?: string | null; member?: string } = {},
): Parameters<typeof installAntigravityRelease>[0] {
  return {
    candidate: candidate(
      overrides.release === undefined ? RELEASE : overrides.release,
    ),
    binary: "agy",
    member: overrides.member ?? "bin/agy",
    archiveUrl: "https://example.test/agy.tar.gz",
    digest: "sha256:abc",
    files: {
      root: "/tools",
      home,
      current: vi.fn(),
      previous: vi.fn(),
      candidate: vi.fn(),
      activate: vi.fn(),
      discard: vi.fn(),
      remove: vi.fn(),
      readEnabled: vi.fn(),
      writeEnabled: vi.fn(),
    },
    locator: { locate },
    runner: { run },
    temporaryDirectory: "/tmp/run",
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  locate.mockResolvedValue({ found: true, path: "/usr/bin/tar" });
  run.mockResolvedValue(OK);
  home.mockResolvedValue({
    root: "/h",
    home: "/h",
    config: "/h",
    work: "/h",
  });
  vi.mocked(lstat).mockResolvedValue(await metadata("file"));
});

describe("installAntigravityRelease", () => {
  it("refuses a candidate without a generation folder", async () => {
    await expect(
      installAntigravityRelease(input({ release: null }), SIGNAL),
    ).rejects.toThrow("Missing Antigravity generation");
    expect(downloadOfficialArchive).not.toHaveBeenCalled();
  });

  it("requires tar", async () => {
    locate.mockResolvedValue({ found: false, path: null });
    await expect(installAntigravityRelease(input(), SIGNAL)).rejects.toThrow(
      "Antigravity installation requires tar",
    );
  });

  it("extracts the one member, renames it and makes it executable", async () => {
    await installAntigravityRelease(input(), SIGNAL);
    const archive = `${RELEASE}/release.tar.gz`;
    expect(downloadOfficialArchive).toHaveBeenCalledWith(
      {
        tool: "antigravity_acp",
        url: "https://example.test/agy.tar.gz",
        digest: "sha256:abc",
        file: archive,
      },
      SIGNAL,
    );
    const request: CliRunRequest | undefined = run.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      file: "/usr/bin/tar",
      provider: "antigravity",
      environment: { TMPDIR: "/tmp/run" },
      stdin: "ignore",
      timeoutMs: 120_000,
    });
    expect(request?.arguments.slice(-4)).toEqual([
      "--directory",
      RELEASE,
      "--",
      "bin/agy",
    ]);
    expect(rename).toHaveBeenCalledWith(`${RELEASE}/bin/agy`, `${RELEASE}/agy`);
    expect(chmod).toHaveBeenCalledWith(`${RELEASE}/agy`, 0o700);
    expect(rm).toHaveBeenCalledWith(archive, { force: true });
  });

  it("does not rename a member that already has the binary name", async () => {
    await installAntigravityRelease(input({ member: "agy" }), SIGNAL);
    expect(rename).not.toHaveBeenCalled();
    expect(chmod).toHaveBeenCalledWith(`${RELEASE}/agy`, 0o700);
  });
});

describe("installAntigravityRelease extraction", () => {
  it("fails and cleans up when tar exits unsuccessfully or reports an error", async () => {
    run.mockResolvedValueOnce({ ...OK, exitCode: 2 });
    await expect(installAntigravityRelease(input(), SIGNAL)).rejects.toThrow(
      "Antigravity extraction failed",
    );
    run.mockResolvedValueOnce({ ...OK, errorCode: "codex_monthly_cost_limit" });
    await expect(installAntigravityRelease(input(), SIGNAL)).rejects.toThrow(
      "Antigravity extraction failed",
    );
    expect(rm).toHaveBeenCalledTimes(2);
  });

  it("rejects an archive member that is no regular file", async () => {
    vi.mocked(lstat).mockResolvedValueOnce(await metadata("directory"));
    await expect(installAntigravityRelease(input(), SIGNAL)).rejects.toThrow(
      "Antigravity archive has an unexpected layout",
    );
    vi.mocked(lstat).mockResolvedValueOnce(await metadata("link"));
    await expect(installAntigravityRelease(input(), SIGNAL)).rejects.toThrow(
      "Antigravity archive has an unexpected layout",
    );
    expect(chmod).not.toHaveBeenCalled();
  });

  it("removes the archive when the download fails", async () => {
    vi.mocked(downloadOfficialArchive).mockRejectedValueOnce(
      new Error("Official archive unavailable"),
    );
    await expect(installAntigravityRelease(input(), SIGNAL)).rejects.toThrow(
      "Official archive unavailable",
    );
    expect(run).not.toHaveBeenCalled();
    expect(rm).toHaveBeenCalledOnce();
  });
});
