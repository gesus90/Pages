import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  downloadOfficialArchive,
  installRuntimeArchive,
} from "./AgentToolArchive";

import type { Mock } from "vitest";
import type { CliHome } from "@/backend/agents/cli/CliContracts";
import type { CliLocator } from "@/backend/agents/cli/CliLocator";
import type { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import type { RuntimeArchive } from "./AgentToolArchive";
import type { AgentToolStorage } from "./AgentToolContracts";

vi.mock("node:fs", () => ({ createWriteStream: vi.fn() }));

const CONTENT = Buffer.from("archive content");
const DIGEST = `sha256:${createHash("sha256").update(CONTENT).digest("hex")}`;
const SIGNAL = new AbortController().signal;

function mockFetch(response: Response): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function mockSink(): Buffer[] {
  const received: Buffer[] = [];
  vi.mocked(createWriteStream).mockReturnValue(
    new Writable({
      write(chunk: Buffer, encoding, callback) {
        received.push(chunk);
        callback();
      },
    }) as ReturnType<typeof createWriteStream>,
  );
  return received;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("downloadOfficialArchive", () => {
  const input = {
    tool: "node" as const,
    url: "https://example.test/a.tar.gz",
    digest: DIGEST,
    file: "/work/a.tar.gz",
  };

  it("writes the archive when the digest matches", async () => {
    const received = mockSink();
    const fetchMock = mockFetch(new Response(CONTENT));
    await downloadOfficialArchive(input, SIGNAL);
    expect(Buffer.concat(received).equals(CONTENT)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(input.url, {
      signal: SIGNAL,
      redirect: "follow",
    });
    expect(createWriteStream).toHaveBeenCalledWith("/work/a.tar.gz", {
      mode: 0o600,
      flags: "wx",
    });
  });

  it("refuses a different content", async () => {
    mockSink();
    mockFetch(new Response(Buffer.from("other")));
    await expect(downloadOfficialArchive(input, SIGNAL)).rejects.toMatchObject({
      tool: "node",
      diagnostic: "integrity_failed",
    });
  });

  it("refuses an unsuccessful response", async () => {
    mockFetch(new Response("no", { status: 404 }));
    await expect(downloadOfficialArchive(input, SIGNAL)).rejects.toThrow(
      "Official archive unavailable",
    );
  });

  it("refuses a response without body", async () => {
    mockFetch(new Response(null, { status: 204 }));
    await expect(downloadOfficialArchive(input, SIGNAL)).rejects.toThrow(
      "Official archive unavailable",
    );
  });

  it("refuses an archive above the limit", async () => {
    mockSink();
    const oversized = Buffer.allocUnsafeSlow(500 * 1024 * 1024 + 1);
    mockFetch(new Response(oversized));
    await expect(downloadOfficialArchive(input, SIGNAL)).rejects.toThrow(
      "Official archive exceeds limit",
    );
  });
});

interface InstallSetup {
  readonly input: RuntimeArchive;
  readonly run: Mock<CliProcessRunner["run"]>;
  readonly root: string;
}

const HOME: CliHome = { root: "/r", home: "/h", config: "/c", work: "/w" };

async function installSetup(
  overrides: Partial<RuntimeArchive> = {},
  tarPath: string | null = "/usr/bin/tar",
): Promise<InstallSetup> {
  mockSink();
  mockFetch(new Response(CONTENT));
  const base = pagesTempDirectory("archive-test");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, "run-"));
  const release = path.join(root, "gen");
  await mkdir(path.join(release, "bin"), { recursive: true });
  const run = vi.fn<CliProcessRunner["run"]>().mockResolvedValue({
    exitCode: 0,
    stdout: "",
    stderr: "",
    errorCode: null,
  });
  const locate = vi.fn<CliLocator["locate"]>().mockResolvedValue({
    path: tarPath,
    found: tarPath !== null,
  });
  const files: AgentToolStorage = {
    root,
    home: () => Promise.resolve(HOME),
    current: () => Promise.resolve(null),
    candidate: () => Promise.reject(new Error("unused")),
    activate: () => Promise.resolve(),
    previous: () => Promise.resolve(null),
    discard: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    readEnabled: () => Promise.resolve([]),
    writeEnabled: () => Promise.resolve(),
  };
  const input: RuntimeArchive = {
    tool: "node",
    candidate: {
      file: path.join(release, "bin", "node"),
      source: "managed",
      release,
      version: null,
    },
    archiveUrl: "https://example.test/a.tar.gz",
    digest: DIGEST,
    files,
    locator: { locate },
    runner: { run },
    temporaryDirectory: "/tmp-dir",
    ...overrides,
  };
  return { input, run, root };
}

describe("installRuntimeArchive", () => {
  it("extracts the archive into the generation", async () => {
    const { input, run, root } = await installSetup();
    await writeFile(input.candidate.file, "#!node");
    await installRuntimeArchive(input, SIGNAL);
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      file: "/usr/bin/tar",
      environment: { TMPDIR: "/tmp-dir" },
      stdin: "ignore",
    });
    await rm(root, { recursive: true, force: true });
  });

  it("accepts a program link that stays inside the generation", async () => {
    const { input, root } = await installSetup();
    const real = path.join(root, "gen", "lib-node");
    await writeFile(real, "#!node");
    await symlink(real, input.candidate.file);
    await expect(installRuntimeArchive(input, SIGNAL)).resolves.toBeUndefined();
    await rm(root, { recursive: true, force: true });
  });

  it("refuses a missing generation", async () => {
    const { input } = await installSetup({
      candidate: {
        file: "/gen/bin/node",
        source: "managed",
        release: null,
        version: null,
      },
    });
    await expect(installRuntimeArchive(input, SIGNAL)).rejects.toThrow(
      "Missing runtime generation",
    );
  });

  it("refuses a system without tar", async () => {
    const { input } = await installSetup({}, null);
    await expect(installRuntimeArchive(input, SIGNAL)).rejects.toThrow(
      "Runtime installation requires tar",
    );
  });

  it("refuses a failed extraction", async () => {
    const { input, run } = await installSetup();
    run.mockResolvedValue({
      exitCode: 2,
      stdout: "",
      stderr: "",
      errorCode: null,
    });
    await expect(installRuntimeArchive(input, SIGNAL)).rejects.toThrow(
      "Runtime extraction failed",
    );
  });

  it("refuses an extraction that reports an error code", async () => {
    const { input, run } = await installSetup();
    run.mockResolvedValue({
      exitCode: 0,
      stdout: "",
      stderr: "",
      errorCode: "agent_tool_not_ready",
    });
    await expect(installRuntimeArchive(input, SIGNAL)).rejects.toThrow(
      "Runtime extraction failed",
    );
  });

  it("refuses a program that resolves outside the generation", async () => {
    const { input, root } = await installSetup();
    const outside = path.join(root, "outside-node");
    await writeFile(outside, "#!node");
    await symlink(outside, input.candidate.file);
    await expect(installRuntimeArchive(input, SIGNAL)).rejects.toThrow(
      "Runtime archive has an unexpected layout",
    );
    await rm(root, { recursive: true, force: true });
  });

  it("refuses a program that is not a file", async () => {
    const { input, root } = await installSetup();
    await mkdir(input.candidate.file);
    await expect(installRuntimeArchive(input, SIGNAL)).rejects.toThrow(
      "Runtime archive has an unexpected layout",
    );
    await rm(root, { recursive: true, force: true });
  });
});
