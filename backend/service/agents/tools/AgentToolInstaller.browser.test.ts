import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentToolLocation } from "./AgentToolContracts";
import { BROWSER_EXECUTABLE_SCRIPT } from "./AgentToolInstaller";
import { agentToolDefinition } from "./AgentToolRegistry";
import {
  INSTALLER_HOME,
  candidateLocation,
  installerFixture,
  processResult,
} from "./AgentToolInstallerTestFixture";

const mocks = vi.hoisted(() => ({
  realpath: vi.fn(),
  symlink: vi.fn(),
  resolveModule: vi.fn(),
  createRequire: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  realpath: mocks.realpath,
  symlink: mocks.symlink,
  writeFile: vi.fn(),
}));
vi.mock("node:module", () => ({ createRequire: mocks.createRequire }));
vi.mock("./AgentToolRunFiles", () => ({
  AgentToolRunFiles: vi.fn(function runFilesDouble() {
    return {
      install: (operation: () => Promise<void>): Promise<void> => operation(),
      temporary: <Result>(
        operation: (directory: string) => Promise<Result>,
      ): Promise<Result> => operation("/scratch"),
    };
  }),
}));

const signal = new AbortController().signal;
const chromium = agentToolDefinition("chromium");
const MCP: AgentToolLocation = {
  file: "/mcp/bin/mcp",
  source: "managed",
  release: null,
  version: null,
};

function browserFixture(): ReturnType<typeof installerFixture> {
  const fixture = installerFixture();
  fixture.resolve.mockResolvedValue(MCP);
  fixture.run
    .mockResolvedValueOnce(processResult())
    .mockResolvedValueOnce(
      processResult({ stdout: " /root/t/releases/g/browsers/c/chrome\n" }),
    );
  return fixture;
}

function install(
  fixture: ReturnType<typeof installerFixture>,
  release: string | null = "/root/t/releases/g",
): Promise<void> {
  return fixture.installer.install(
    chromium,
    candidateLocation({
      file: "/root/t/releases/g/browser",
      release,
    }),
    null,
    signal,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(process, "getuid").mockReturnValue(1000);
  mocks.realpath.mockImplementation((file: string) => Promise.resolve(file));
  mocks.resolveModule.mockReturnValue("/pw/package/package.json");
  mocks.createRequire.mockReturnValue({ resolve: mocks.resolveModule });
});

describe("AgentToolInstaller browsers", () => {
  it("downloads the browser and links its executable", async () => {
    const fixture = browserFixture();
    await install(fixture);
    expect(mocks.createRequire).toHaveBeenCalledWith("/mcp/bin/mcp");
    expect(mocks.resolveModule).toHaveBeenCalledWith("playwright/package.json");
    expect(fixture.run.mock.calls[0]?.[0]).toMatchObject({
      file: process.execPath,
      arguments: ["/pw/package/cli.js", "install", "chromium"],
      home: INSTALLER_HOME,
      environment: {
        TMPDIR: "/scratch",
        PLAYWRIGHT_BROWSERS_PATH: "/root/t/releases/g/browsers",
      },
      timeoutMs: 180_000,
    });
    expect(fixture.run.mock.calls[1]?.[0]).toMatchObject({
      arguments: ["-e", BROWSER_EXECUTABLE_SCRIPT],
      environment: {
        PAGES_PLAYWRIGHT_ENTRY: "/mcp/bin/mcp",
        PAGES_BROWSER: "chromium",
      },
      timeoutMs: 10_000,
    });
    expect(mocks.symlink).toHaveBeenCalledWith(
      "browsers/c/chrome",
      "/root/t/releases/g/browser",
      "file",
    );
  });

  it("needs the Playwright package", async () => {
    const fixture = browserFixture();
    fixture.resolve.mockResolvedValue(null);
    await expect(install(fixture)).rejects.toThrow(
      "Playwright MCP is unavailable",
    );
  });

  it.each([
    { label: "a failing exit", result: processResult({ exitCode: 1 }) },
    {
      label: "an error code",
      result: processResult({ errorCode: "check_timeout" }),
    },
  ])("fails the download on $label", async ({ result }) => {
    const fixture = browserFixture();
    fixture.run.mockReset();
    fixture.run.mockResolvedValue(result);
    await expect(install(fixture)).rejects.toThrow("Browser download failed");
  });

  it.each([
    { label: "a failing exit", result: processResult({ exitCode: 1 }) },
    {
      label: "an error code",
      result: processResult({ errorCode: "check_timeout" }),
    },
  ])("fails the executable resolution on $label", async ({ result }) => {
    const fixture = browserFixture();
    fixture.run.mockReset();
    fixture.run
      .mockResolvedValueOnce(processResult())
      .mockResolvedValueOnce(result);
    await expect(install(fixture)).rejects.toThrow(
      "Browser executable resolution failed",
    );
  });

  it("refuses an executable outside the managed generation", async () => {
    const fixture = browserFixture();
    mocks.realpath.mockImplementation((file: string) =>
      Promise.resolve(file.includes("chrome") ? "/elsewhere/chrome" : file),
    );
    await expect(install(fixture)).rejects.toThrow(
      "Browser executable outside managed generation",
    );
    expect(mocks.symlink).not.toHaveBeenCalled();
  });

  it("refuses to link a browser without a generation", async () => {
    const fixture = browserFixture();
    await expect(
      fixture.installer["linkBrowser"](
        chromium,
        candidateLocation({ release: null }),
        { signal, temporaryDirectory: "/scratch", mcp: MCP },
      ),
    ).rejects.toThrow("Missing browser generation");
  });
});
