import { access, readFile, realpath } from "node:fs/promises";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { probeBubblewrap } from "@/backend/agents/cli/CliPlanIsolation";
import { logEvent } from "@/backend/logging/Logger";

import {
  AgentToolHealthService,
  NODE_RUNTIME_PROBE_SCRIPT,
  PYTHON_RUNTIME_PROBE_SCRIPT,
} from "./AgentToolHealthService";
import { AgentToolReadinessError } from "./AgentToolReadinessError";
import { agentToolDefinition } from "./AgentToolRegistry";

import type { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import type {
  CliHome,
  CliProcessResult,
} from "@/backend/agents/cli/CliContracts";
import type { Mock } from "vitest";

import type { AgentToolId } from "@/definition/AgentTools";
import type {
  AgentToolHealth,
  AgentToolLocation,
  AgentToolStorage,
} from "./AgentToolContracts";

vi.mock("node:fs/promises", () => ({
  access: vi.fn(),
  readFile: vi.fn(),
  realpath: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliPlanIsolation", () => ({
  probeBubblewrap: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("./AgentToolRunFiles", () => ({
  /** Runs the work in a fixed scratch directory. */
  AgentToolRunFiles: class {
    /** Passes the scratch directory on. */
    public temporary<Result>(
      operation: (directory: string) => Promise<Result>,
    ): Promise<Result> {
      return operation("/scratch");
    }
  },
}));
const probeCheck = vi.hoisted(() => vi.fn());
vi.mock("./AgentToolProtocolProbe", () => ({
  /** Answers the handshake the test prepared. */
  AgentToolProtocolProbe: class {
    /** Forwards the check to the shared double. */
    public check(input: unknown): Promise<string | null> {
      return probeCheck(input) as Promise<string | null>;
    }
  },
}));

const DIGEST =
  "bfa062de040f55a15ce910800757061ec3d2fc31d6b7c72d9fa02b75a9ad1133";
const HOME: CliHome = {
  root: "/pages",
  home: "/pages/home",
  config: "/pages/config",
  work: "/pages/work",
};

function location(extra: Partial<AgentToolLocation> = {}): AgentToolLocation {
  return {
    file: "/tools/bin",
    source: "managed",
    release: null,
    version: null,
    ...extra,
  };
}

function result(extra: Partial<CliProcessResult> = {}): CliProcessResult {
  return { exitCode: 0, stdout: "", stderr: "", errorCode: null, ...extra };
}

interface Setup {
  readonly service: AgentToolHealthService;
  readonly run: Mock<CliProcessRunner["run"]>;
  readonly resolve: Mock;
}

function probeEnvironment(index: number): Record<string, string> {
  const [input] = probeCheck.mock.calls[index] as [
    { environment: Record<string, string> },
  ];
  return input.environment;
}

function setup(): Setup {
  const run = vi.fn<CliProcessRunner["run"]>();
  const resolve = vi.fn().mockResolvedValue(null);
  probeCheck.mockResolvedValue(null);
  const files: Pick<AgentToolStorage, "home"> = {
    home: () => Promise.resolve(HOME),
  };
  const runner: Pick<CliProcessRunner, "run" | "startSession"> = {
    run,
    startSession: vi.fn(),
  };
  const service = new AgentToolHealthService({
    files: files as AgentToolStorage,
    runner,
    resolve,
  });
  return { service, run, resolve };
}

function check(
  service: AgentToolHealthService,
  id: AgentToolId,
  where: AgentToolLocation = location(),
  cli?: AgentToolLocation,
): Promise<AgentToolHealth> {
  return service.check(
    agentToolDefinition(id),
    where,
    new AbortController().signal,
    cli,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("AgentToolHealthService.check failures", () => {
  it("maps a readiness error to its status", async () => {
    const { service } = setup();
    vi.mocked(access).mockRejectedValue(
      new AgentToolReadinessError("node", "unsupported", "version_unsupported"),
    );
    expect(await check(service, "codex")).toEqual({
      status: "unsupported",
      diagnostic: "version_unsupported",
      version: null,
    });
  });

  it("reports a denied executable permission", async () => {
    const { service } = setup();
    vi.mocked(access).mockRejectedValue(
      Object.assign(new Error("denied"), {
        code: "EACCES",
        syscall: "access",
        path: "/tools/bin",
      }),
    );
    expect(await check(service, "codex")).toMatchObject({
      status: "failed",
      diagnostic: "permission_denied",
    });
  });

  it.each([
    ["a plain object", { code: "EACCES" }],
    ["another code", Object.assign(new Error("x"), { code: "ENOENT" })],
    [
      "a code without syscall",
      Object.assign(new Error("x"), { code: "EPERM" }),
    ],
    [
      "another syscall",
      Object.assign(new Error("x"), { code: "EPERM", syscall: "open" }),
    ],
    [
      "another path",
      Object.assign(new Error("x"), {
        code: "EPERM",
        syscall: "access",
        path: "/other",
      }),
    ],
    ["an error without code", new Error("x")],
  ])("reports a failed execution for %s", async (label, error) => {
    const { service } = setup();
    vi.mocked(access).mockRejectedValue(error);
    expect(await check(service, "codex")).toMatchObject({
      status: "failed",
      diagnostic: "execution_failed",
    });
  });

  it("stops when the check was aborted", async () => {
    const { service } = setup();
    const controller = new AbortController();
    controller.abort();
    const health = await service.check(
      agentToolDefinition("codex"),
      location(),
      controller.signal,
    );
    expect(health.diagnostic).toBe("execution_failed");
    expect(access).not.toHaveBeenCalled();
  });
});

describe("AgentToolHealthService version probe", () => {
  it.each([
    ["codex", "claude_code"],
    ["claude", "claude_code"],
  ] as const)("reads the version of %s", async (id, provider) => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "tool v2.1.322 (x)" }));
    const health = await check(service, id);
    expect(health).toEqual({
      status: "ready",
      diagnostic: "ready",
      version: "2.1.322",
    });
    expect(run.mock.calls[0][0]).toMatchObject({
      arguments: ["--version"],
      provider: id === "claude" ? provider : "codex_cli",
      home: HOME,
      environment: { TMPDIR: "/scratch" },
    });
  });

  it("flags a version below the minimum", async () => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "0.1.0" }));
    expect(await check(service, "codex")).toEqual({
      status: "unsupported",
      diagnostic: "version_unsupported",
      version: "0.1.0",
    });
  });

  it.each([
    [
      "an error code",
      result({ stdout: "1.0.0", errorCode: "general" as never }),
    ],
    ["a failing exit", result({ stdout: "1.0.0", exitCode: 1 })],
    ["no version", result({ stdout: "none" })],
  ])("logs and fails with %s", async (label, output) => {
    const { service, run } = setup();
    run.mockResolvedValue(output);
    expect(await check(service, "codex")).toMatchObject({
      status: "failed",
      diagnostic: "execution_failed",
    });
    expect(logEvent).toHaveBeenCalledTimes(1);
  });
});

describe("AgentToolHealthService runtime probe", () => {
  function runtimeRuns(
    run: ReturnType<typeof setup>["run"],
    version: string,
    second: CliProcessResult,
  ): void {
    run
      .mockResolvedValueOnce(result({ stdout: version }))
      .mockResolvedValueOnce(second);
  }

  it("accepts a runtime whose script start agrees", async () => {
    const { service, run } = setup();
    runtimeRuns(
      run,
      "v24.1.0",
      result({ stdout: JSON.stringify({ version: "24.1.0", digest: DIGEST }) }),
    );
    expect(await check(service, "node")).toMatchObject({
      status: "ready",
      version: "24.1.0",
    });
    expect(run.mock.calls[1][0]).toMatchObject({
      arguments: ["-e", NODE_RUNTIME_PROBE_SCRIPT],
    });
  });

  it("starts Python in isolated mode", async () => {
    const { service, run } = setup();
    runtimeRuns(
      run,
      "Python 3.14.0",
      result({ stdout: JSON.stringify({ version: "3.14.0", digest: DIGEST }) }),
    );
    expect((await check(service, "python")).status).toBe("ready");
    expect(run.mock.calls[1][0]).toMatchObject({
      arguments: ["-I", "-c", PYTHON_RUNTIME_PROBE_SCRIPT],
    });
  });

  it("returns the version result when the flag probe is not ready", async () => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "1.0.0" }));
    expect((await check(service, "node")).status).toBe("unsupported");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an exit code", result({ exitCode: 1, stdout: "{}" })],
    ["an error code", result({ errorCode: "general" as never })],
    [
      "a different version",
      result({ stdout: JSON.stringify({ version: "24.2.0", digest: DIGEST }) }),
    ],
    [
      "a different digest",
      result({ stdout: JSON.stringify({ version: "24.1.0", digest: "x" }) }),
    ],
    ["invalid JSON", result({ stdout: "nope" })],
    ["a non-object", result({ stdout: "5" })],
    ["null", result({ stdout: "null" })],
    ["no version", result({ stdout: JSON.stringify({ digest: DIGEST }) })],
    [
      "a numeric version",
      result({ stdout: JSON.stringify({ version: 1, digest: DIGEST }) }),
    ],
    ["no digest", result({ stdout: JSON.stringify({ version: "24.1.0" }) })],
    [
      "a numeric digest",
      result({ stdout: JSON.stringify({ version: "24.1.0", digest: 1 }) }),
    ],
  ])("fails when the script start reports %s", async (label, second) => {
    const { service, run } = setup();
    runtimeRuns(run, "24.1.0", second);
    expect(await check(service, "node")).toEqual({
      status: "failed",
      diagnostic: "execution_failed",
      version: "24.1.0",
    });
    expect(logEvent).toHaveBeenCalledTimes(1);
  });
});

describe("AgentToolHealthService sandbox probe", () => {
  it("is ready when bubblewrap works", async () => {
    const { service, run } = setup();
    vi.mocked(probeBubblewrap).mockImplementation(async (runProbe) => {
      await runProbe?.("/usr/bin/bwrap", ["--x"]);
      return true;
    });
    run.mockResolvedValue(result());
    expect(await check(service, "bubblewrap")).toMatchObject({
      status: "ready",
    });
    expect(access).not.toHaveBeenCalled();
    expect(run.mock.calls[0][0]).toMatchObject({
      file: "/usr/bin/bwrap",
      arguments: ["--x"],
    });
  });

  it.each([
    ["exit", result({ exitCode: 1 })],
    ["error", result({ errorCode: "general" as never })],
  ])("throws inside the probe on a failing %s", async (label, output) => {
    const { service, run } = setup();
    let thrown: unknown = null;
    vi.mocked(probeBubblewrap).mockImplementation(async (runProbe) => {
      try {
        await runProbe?.("/usr/bin/bwrap", []);
      } catch (error: unknown) {
        thrown = error;
      }
      return false;
    });
    run.mockResolvedValue(output);
    expect(await check(service, "bubblewrap")).toEqual({
      status: "missing_dependency",
      diagnostic: "sandbox_unavailable",
      version: null,
    });
    expect(thrown).toBeInstanceOf(Error);
  });
});

describe("AgentToolHealthService protocol probe", () => {
  it("uses the given CLI for the Codex adapter", async () => {
    const { service, resolve } = setup();
    probeCheck.mockResolvedValue("2.2.2");
    const health = await check(
      service,
      "codex_acp",
      location(),
      location({ file: "/cli/codex" }),
    );
    expect(health).toEqual({
      status: "ready",
      diagnostic: "ready",
      version: "2.2.2",
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(probeEnvironment(0)).toEqual({
      TMPDIR: "/scratch",
      CODEX_PATH: "/cli/codex",
    });
  });

  it("resolves the Codex CLI when none is given, or omits it", async () => {
    const { service, resolve } = setup();
    probeCheck.mockResolvedValue("2.2.2");
    resolve.mockResolvedValueOnce(location({ file: "/r/codex" }));
    await check(service, "codex_acp");
    expect(resolve).toHaveBeenCalledWith("codex");
    expect(probeEnvironment(0).CODEX_PATH).toBe("/r/codex");
    await check(service, "codex_acp");
    expect(probeEnvironment(1)).toEqual({
      TMPDIR: "/scratch",
    });
  });

  it("passes the Claude executable to the Claude adapter", async () => {
    const { service, resolve } = setup();
    probeCheck.mockResolvedValue("0.90.0");
    resolve.mockResolvedValue(location({ file: "/r/claude" }));
    await check(service, "claude_acp");
    expect(resolve).toHaveBeenCalledWith("claude");
    expect(probeEnvironment(0)).toEqual({
      TMPDIR: "/scratch",
      CLAUDE_CODE_EXECUTABLE: "/r/claude",
    });
  });

  it("fails when the handshake reports nothing", async () => {
    const { service } = setup();
    expect(await check(service, "claude_acp")).toEqual({
      status: "failed",
      diagnostic: "handshake_failed",
      version: null,
    });
  });
});

describe("AgentToolHealthService Playwright MCP version", () => {
  it("flags an unsupported adapter version", async () => {
    const { service } = setup();
    probeCheck.mockResolvedValue("0.1.0");
    expect(await check(service, "claude_acp")).toEqual({
      status: "unsupported",
      diagnostic: "version_unsupported",
      version: "0.1.0",
    });
  });

  it("reads the Playwright MCP version from the release", async () => {
    const { service } = setup();
    probeCheck.mockResolvedValue("irrelevant");
    vi.mocked(readFile).mockResolvedValue(
      JSON.stringify({ name: "@playwright/mcp", version: "0.0.83" }),
    );
    const health = await check(
      service,
      "playwright_mcp",
      location({ release: "/rel" }),
    );
    expect(health.version).toBe("0.0.83");
    expect(vi.mocked(readFile).mock.calls[0][0]).toBe(
      "/rel/node_modules/@playwright/mcp/package.json",
    );
  });

  it("reads the Playwright MCP version beside the real binary", async () => {
    const { service } = setup();
    probeCheck.mockResolvedValue("x");
    vi.mocked(realpath).mockResolvedValue("/real/dir/mcp");
    vi.mocked(readFile).mockResolvedValue(
      JSON.stringify({ name: "@playwright/mcp", version: "0.0.83" }),
    );
    expect((await check(service, "playwright_mcp")).status).toBe("ready");
    expect(vi.mocked(readFile).mock.calls[0][0]).toBe("/real/dir/package.json");
  });

  it.each([
    ["a null manifest", "null"],
    ["a scalar manifest", "7"],
    ["no name", JSON.stringify({ version: "0.0.83" })],
    ["another name", JSON.stringify({ name: "other", version: "0.0.83" })],
    ["no version", JSON.stringify({ name: "@playwright/mcp" })],
    [
      "a numeric version",
      JSON.stringify({ name: "@playwright/mcp", version: 1 }),
    ],
  ])("flags %s as unsupported", async (label, manifest) => {
    const { service } = setup();
    probeCheck.mockResolvedValue("x");
    vi.mocked(realpath).mockResolvedValue("/real/mcp");
    vi.mocked(readFile).mockResolvedValue(manifest);
    expect(await check(service, "playwright_mcp")).toEqual({
      status: "unsupported",
      diagnostic: "version_unsupported",
      version: null,
    });
  });
});

describe("AgentToolHealthService integrated adapter", () => {
  it("is ready when the version and the handshake agree", async () => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "1.5.9" }));
    probeCheck.mockResolvedValue("1.5.9");
    expect(await check(service, "antigravity_acp")).toMatchObject({
      status: "ready",
      version: "1.5.9",
    });
    expect(run.mock.calls[0][0].provider).toBe("antigravity");
  });

  it("returns the version failure first", async () => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "none" }));
    expect((await check(service, "opencode")).status).toBe("failed");
    expect(probeCheck).not.toHaveBeenCalled();
    expect(run.mock.calls[0][0].provider).toBe("opencode");
  });

  it("returns the handshake failure", async () => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "1.18.34" }));
    expect((await check(service, "opencode")).diagnostic).toBe(
      "handshake_failed",
    );
  });

  it("flags a version that differs from the handshake", async () => {
    const { service, run } = setup();
    run.mockResolvedValue(result({ stdout: "1.18.34" }));
    probeCheck.mockResolvedValue("1.18.35");
    expect(await check(service, "opencode")).toEqual({
      status: "unsupported",
      diagnostic: "version_unsupported",
      version: "1.18.34",
    });
  });
});

describe("AgentToolHealthService browser probe", () => {
  const browserOutput = (
    extra: Record<string, unknown> = {},
  ): CliProcessResult =>
    result({
      stdout: JSON.stringify({
        version: "130.0.1",
        playwrightVersion: agentToolDefinition("chromium").version,
        ...extra,
      }),
    });

  it("needs the Playwright MCP and a release", async () => {
    const { service, resolve } = setup();
    const expected = {
      status: "missing_dependency",
      diagnostic: "not_installed",
      version: null,
    };
    expect(
      await check(service, "chromium", location({ release: "/r" })),
    ).toEqual(expected);
    resolve.mockResolvedValue(location({ file: "/mcp" }));
    expect(await check(service, "chromium")).toEqual(expected);
  });

  it("is ready when the browser starts", async () => {
    const { service, run, resolve } = setup();
    resolve.mockResolvedValue(location({ file: "/mcp" }));
    run.mockResolvedValue(browserOutput());
    expect(
      await check(service, "firefox", location({ release: "/r" })),
    ).toMatchObject({
      status: "ready",
      version: agentToolDefinition("firefox").version,
      runtimeVersion: "130.0.1",
    });
    expect(run.mock.calls[0][0].environment).toMatchObject({
      PAGES_BROWSER: "firefox",
      PAGES_PLAYWRIGHT_ENTRY: "/mcp",
      PLAYWRIGHT_BROWSERS_PATH: "/r/browsers",
    });
  });

  it.each([
    ["an exit code", result({ exitCode: 1, stdout: browserOutput().stdout })],
    [
      "an error code",
      result({ errorCode: "general" as never, stdout: browserOutput().stdout }),
    ],
    ["invalid JSON", result({ stdout: "x" })],
    ["a non-object", result({ stdout: "3" })],
    ["null", result({ stdout: "null" })],
    ["no version", result({ stdout: "{}" })],
    ["a numeric version", browserOutput({ version: 1 })],
    [
      "no Playwright version",
      result({ stdout: JSON.stringify({ version: "1.2" }) }),
    ],
    ["another Playwright version", browserOutput({ playwrightVersion: "0" })],
    ["a malformed version", browserOutput({ version: "abc" })],
  ])("fails for %s", async (label, output) => {
    const { service, run, resolve } = setup();
    resolve.mockResolvedValue(location({ file: "/mcp" }));
    run.mockResolvedValue(output);
    expect(
      await check(service, "chromium", location({ release: "/r" })),
    ).toEqual({
      status: "missing_dependency",
      diagnostic: "browser_failed",
      version: agentToolDefinition("chromium").version,
    });
  });

  it("names a missing browser sandbox", async () => {
    const { service, run, resolve } = setup();
    resolve.mockResolvedValue(location({ file: "/mcp" }));
    run.mockResolvedValue(
      result({ exitCode: 1, stdout: " browser_sandbox_unavailable\n" }),
    );
    expect(
      (await check(service, "chromium", location({ release: "/r" })))
        .diagnostic,
    ).toBe("browser_sandbox_unavailable");
  });
});
