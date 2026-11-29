import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolProtocolProbe } from "./AgentToolProtocolProbe";
import { agentToolDefinition } from "./AgentToolRegistry";

import type { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import type { CliSessionRequest } from "@/backend/agents/cli/CliContracts";
import type { CliSessionProcess } from "@/backend/agents/cli/CliSessionProcess";
import type { AgentToolId } from "@/definition/AgentTools";

const mocks = vi.hoisted(() => ({
  driver: {
    arguments: undefined as readonly string[] | undefined,
    isSupportedAdapter: vi.fn(),
  },
  acpDriverFor: vi.fn(),
  antigravityAcpArguments: vi.fn(),
  closeCliSession: vi.fn(),
  readSpawnScope: vi.fn(),
  logCaughtError: vi.fn(),
}));

vi.mock("node:crypto", () => ({ randomUUID: (): string => "instance-1" }));
vi.mock("@/backend/agents/acp/AcpDrivers", () => ({
  acpDriverFor: mocks.acpDriverFor,
}));
vi.mock("@/backend/agents/acp/AntigravityAcpLaunch", () => ({
  antigravityAcpArguments: mocks.antigravityAcpArguments,
}));
vi.mock("@/backend/agents/cli/CliSessionCloseout", () => ({
  closeCliSession: mocks.closeCliSession,
}));
vi.mock("@/backend/agents/cli/CliProcessScan", () => ({
  readSpawnScope: mocks.readSpawnScope,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

const HOME = { root: "/r", home: "/r/home", config: "/r/config", work: "/r/w" };
const ACP_RESULT = {
  agentInfo: { name: "a", version: "1.2.3" },
  protocolVersion: 1,
};
const MCP_RESULT = {
  serverInfo: { name: "m", version: "4.5.6" },
  capabilities: { tools: {} },
  protocolVersion: "2025-11-25",
};

interface Probing {
  readonly result: Promise<string | null>;
  readonly request: CliSessionRequest;
  readonly writes: string[];
  readonly cancel: ReturnType<typeof vi.fn>;
  readonly finishExit: () => void;
  readonly send: (message: unknown) => void;
  readonly sendRaw: (line: string) => void;
}

async function probe(
  id: AgentToolId,
  environment?: Readonly<Record<string, string>>,
): Promise<Probing> {
  const writes: string[] = [];
  const cancel = vi.fn();
  let finishExit: () => void = () => undefined;
  const exited = new Promise<unknown>((resolve) => {
    finishExit = () => resolve({});
  });
  const child = { write: (line: string) => writes.push(line), cancel, exited };
  const startSession = vi.fn((request: CliSessionRequest) => {
    captured = request;
    // A line before the handler is installed reaches the initial no-op.
    void request.onLine?.("{}");
    return child as unknown as CliSessionProcess;
  });
  let captured: CliSessionRequest | null = null;
  const runner: Pick<CliProcessRunner, "startSession"> = { startSession };
  const result = new AgentToolProtocolProbe(runner).check({
    tool: agentToolDefinition(id),
    file: "/tool/bin",
    home: HOME,
    signal: new AbortController().signal,
    environment,
  });
  await vi.waitFor(() => expect(captured).not.toBeNull());
  const request = captured as unknown as CliSessionRequest;
  const sendRaw = (line: string): void => {
    void request.onLine?.(line);
  };
  return {
    result,
    request,
    writes,
    cancel,
    finishExit,
    sendRaw,
    send: (message) => sendRaw(JSON.stringify(message)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.driver.arguments = undefined;
  mocks.driver.isSupportedAdapter.mockReturnValue(true);
  mocks.acpDriverFor.mockReturnValue(mocks.driver);
  mocks.antigravityAcpArguments.mockReturnValue(["acp", "--x"]);
  mocks.readSpawnScope.mockResolvedValue({ earliestStart: 1 });
  mocks.closeCliSession.mockResolvedValue({ isConfirmed: true });
});

describe("AgentToolProtocolProbe launch", () => {
  it("starts the tool in an isolated sandbox with its environment", async () => {
    const p = await probe("codex_acp", { EXTRA: "1", NO_BROWSER: "0" });
    expect(p.request).toMatchObject({
      file: "/usr/bin/bwrap",
      toolFile: "/tool/bin",
      provider: "codex_cli",
      workingDirectory: "/r/w",
      timeoutMs: 15_000,
      environment: {
        TMPDIR: "/r",
        PAGES_RUN_INSTANCE: "instance-1",
        NO_BROWSER: "0",
        EXTRA: "1",
      },
    });
    expect(p.request.arguments.slice(-2)).toEqual(["--", "/tool/bin"]);
    expect(p.request.arguments).toContain("--die-with-parent");
    p.finishExit();
    await p.result;
  });

  it.each([
    ["antigravity_acp", "antigravity", ["acp", "--x"]],
    ["claude_acp", "claude_code", []],
    ["playwright_mcp", "codex_cli", []],
  ] as const)(
    "selects provider and arguments for %s",
    async (id, provider, args) => {
      const p = await probe(id);
      expect(p.request.provider).toBe(provider);
      expect(
        p.request.arguments.slice(p.request.arguments.indexOf("--") + 2),
      ).toEqual(args);
      p.finishExit();
      await p.result;
    },
  );

  it("passes the driver arguments of OpenCode, or none", async () => {
    mocks.driver.arguments = ["acp", "--cwd"];
    const first = await probe("opencode");
    expect(first.request.provider).toBe("opencode");
    expect(first.request.arguments.slice(-2)).toEqual(["acp", "--cwd"]);
    first.finishExit();
    await first.result;
    mocks.driver.arguments = undefined;
    const second = await probe("opencode");
    expect(second.request.arguments.at(-1)).toBe("/tool/bin");
    second.finishExit();
    await second.result;
  });
});

describe("AgentToolProtocolProbe ACP", () => {
  it("initializes and returns the adapter version", async () => {
    const p = await probe("codex_acp");
    expect(JSON.parse(p.writes[0] ?? "")).toMatchObject({
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, clientInfo: { name: "pages" } },
    });
    p.sendRaw("not json");
    p.sendRaw("5");
    p.sendRaw("[1]");
    p.send({ id: 7 });
    p.send({ id: 1, result: ACP_RESULT });
    await expect(p.result).resolves.toBe("1.2.3");
    expect(p.writes).toHaveLength(1);
    expect(p.cancel).toHaveBeenCalledWith("login_cancelled");
    expect(mocks.closeCliSession).toHaveBeenCalledWith(
      expect.anything(),
      "instance-1",
      { earliestStart: 1 },
      "pid_namespace",
    );
  });

  it.each([
    { label: "no result", result: undefined },
    { label: "a result that is not an object", result: "x" },
    { label: "no agent info", result: { protocolVersion: 1 } },
    {
      label: "agent info without a version",
      result: { agentInfo: { name: "a" }, protocolVersion: 1 },
    },
    {
      label: "agent info that is no object",
      result: { agentInfo: null, protocolVersion: 1 },
    },
    {
      label: "another protocol version",
      result: { ...ACP_RESULT, protocolVersion: 2 },
    },
  ])("rejects $label", async ({ result }) => {
    const p = await probe("codex_acp");
    p.send({ id: 1, result });
    await expect(p.result).resolves.toBeNull();
  });

  it("rejects an unsupported adapter", async () => {
    mocks.driver.isSupportedAdapter.mockReturnValue(false);
    const p = await probe("codex_acp");
    p.send({ id: 1, result: ACP_RESULT });
    await expect(p.result).resolves.toBeNull();
  });

  it("gives up when the process exits first", async () => {
    const p = await probe("codex_acp");
    p.finishExit();
    await expect(p.result).resolves.toBeNull();
  });
});

describe("AgentToolProtocolProbe MCP", () => {
  it("lists tools after initialization", async () => {
    const p = await probe("playwright_mcp");
    expect(JSON.parse(p.writes[0] ?? "").params.clientInfo.name).toBe(
      "pages-health",
    );
    p.send({ id: 1, result: MCP_RESULT });
    expect(p.writes.map((line) => JSON.parse(line).method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
    p.send({ id: 2, result: { tools: [{ name: "t" }] } });
    await expect(p.result).resolves.toBe("4.5.6");
  });

  it.each([
    { label: "empty tool list", result: { tools: [] } },
    { label: "tools that are no list", result: { tools: "x" } },
    { label: "no result", result: undefined },
  ])("rejects $label", async ({ result }) => {
    const p = await probe("playwright_mcp");
    p.send({ id: 1, result: MCP_RESULT });
    p.send({ id: 2, result });
    await expect(p.result).resolves.toBeNull();
  });

  it.each([
    { label: "no server info", result: { ...MCP_RESULT, serverInfo: null } },
    { label: "no capabilities", result: { ...MCP_RESULT, capabilities: null } },
    {
      label: "no tools capability",
      result: { ...MCP_RESULT, capabilities: {} },
    },
    {
      label: "another protocol version",
      result: { ...MCP_RESULT, protocolVersion: "1" },
    },
  ])("rejects an initialization with $label", async ({ result }) => {
    const p = await probe("playwright_mcp");
    p.send({ id: 1, result });
    await expect(p.result).resolves.toBeNull();
    expect(p.writes).toHaveLength(1);
  });
});

describe("AgentToolProtocolProbe cleanup", () => {
  it("fails readiness when the closeout is not confirmed", async () => {
    mocks.closeCliSession.mockResolvedValue({ isConfirmed: false });
    const p = await probe("codex_acp");
    p.finishExit();
    await expect(p.result).rejects.toMatchObject({
      diagnostic: "active_sessions",
    });
  });

  it("logs a closeout failure and fails readiness", async () => {
    const failure = new Error("scan");
    mocks.closeCliSession.mockRejectedValue(failure);
    const p = await probe("codex_acp");
    p.finishExit();
    await expect(p.result).rejects.toMatchObject({
      diagnostic: "active_sessions",
    });
    expect(mocks.logCaughtError).toHaveBeenCalledWith(
      "AgentToolProtocolProbe",
      failure,
    );
  });
});
