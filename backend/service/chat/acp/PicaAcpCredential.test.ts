import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokePicaNativeTool: vi.fn(),
  picaHelperPath: vi.fn((file: string) => `helper:${file}`),
  picaHelperScript: vi.fn(() => "script"),
  picaHelperUsage: vi.fn(() => "helper usage"),
  readPicaCodexCatalog: vi.fn(),
  removePicaInvocationFile: vi.fn(),
  writePicaInvocationFile: vi.fn(() => "file"),
}));

vi.mock("@/backend/agents/acp/AcpLaunch", () => ({
  PAGES_MCP_SERVER: "pages",
}));
vi.mock("@/backend/agents/acp/PicaClaudeHelper", () => ({
  picaHelperUsage: mocks.picaHelperUsage,
}));
vi.mock("@/backend/agents/acp/PicaClaudeHelperScript", () => ({
  picaHelperScript: mocks.picaHelperScript,
}));
vi.mock("./PicaCodexCatalog", () => ({
  readPicaCodexCatalog: mocks.readPicaCodexCatalog,
}));
vi.mock("./PicaInvocationFile", () => ({
  picaHelperPath: mocks.picaHelperPath,
  removePicaInvocationFile: mocks.removePicaInvocationFile,
  writePicaInvocationFile: mocks.writePicaInvocationFile,
}));
vi.mock("./PicaToolClient", () => ({
  invokePicaNativeTool: mocks.invokePicaNativeTool,
}));

import { bridgeServers, PicaAcpCredential } from "./PicaAcpCredential";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaBridgeDescriptor, PicaBridgeLease } from "./PicaBridge";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const descriptor = doubleOf<PicaBridgeDescriptor>({
  url: "http://bridge",
  authorization: "Bearer t",
});

function credentialOf(
  provider = "codex_cli",
  access = "read_only",
): PicaAcpCredential {
  return new PicaAcpCredential(
    doubleOf({
      directory: "/work",
      agent: { connection: { provider } },
      run: { options: { access } },
    }),
  );
}

function leaseOf(): {
  lease: {
    openMcp: ReturnType<typeof vi.fn>;
    openMcpChannel: ReturnType<typeof vi.fn>;
    attachMcpChannel: ReturnType<typeof vi.fn>;
    setTurn: ReturnType<typeof vi.fn>;
    settle: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  typed: PicaBridgeLease;
} {
  const lease = {
    openMcp: vi.fn(() => descriptor),
    openMcpChannel: vi.fn(() => "channel"),
    attachMcpChannel: vi.fn(),
    setTurn: vi.fn(),
    settle: vi.fn(async () => undefined),
    close: vi.fn(),
  };
  return { lease, typed: doubleOf<PicaBridgeLease>(lease) };
}

function contextOf(
  signal = new AbortController().signal,
): RuntimeExecutionContext {
  return doubleOf<RuntimeExecutionContext>({ signal });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.writePicaInvocationFile.mockReturnValue("file");
});

it("describes the bridge as the one MCP server", () => {
  expect(bridgeServers(descriptor)).toEqual([
    {
      type: "http",
      name: "pages",
      url: "http://bridge",
      headers: [{ name: "Authorization", value: "Bearer t" }],
    },
  ]);
});

it("refuses the lease of a job that is not running", () => {
  const credential = credentialOf();

  expect(() => credential.requireLease()).toThrow(
    expect.objectContaining({ code: "general" }),
  );
  expect(() => credential.mcpServers()).toThrow();
});

it("issues servers and channels through the lease", () => {
  const credential = credentialOf();
  const { lease, typed } = leaseOf();
  credential.open(typed);

  expect(credential.requireLease()).toBe(typed);
  expect(credential.mcpServers()).toEqual(bridgeServers(descriptor));
  expect(credential.openMcpChannel()).toBe("channel");
  credential.attachMcpChannel(doubleOf("channel"));

  expect(lease.attachMcpChannel).toHaveBeenCalledWith("channel");
});

it("binds and reports the turn", () => {
  const credential = credentialOf();

  expect(credential.boundTurn).toBeNull();
  credential.bind(3);
  expect(credential.boundTurn).toBe(3);
});

it("words the usage by provider and access", () => {
  expect(credentialOf("codex_cli", "yolo").usage()).toContain("any other tool");
  expect(credentialOf("codex_cli").usage()).toContain("authorized data");
});

it("needs a written helper for the usage of Claude Code", () => {
  const credential = credentialOf("claude_code");

  expect(() => credential.usage()).toThrow();

  credential.write(descriptor);
  expect(credential.usage()).toBe("helper usage");
  expect(mocks.picaHelperUsage).toHaveBeenCalledWith(
    "helper:file",
    "read_only",
  );
  expect(credential.helperPath()).toBe("helper:file");
});

it("has no helper path before a file is written", () => {
  expect(credentialOf().helperPath()).toBeNull();
});

it("writes the file with the helper script only for Claude Code", () => {
  credentialOf("claude_code").write(descriptor);
  credentialOf("codex_cli").write(descriptor);

  expect(mocks.writePicaInvocationFile).toHaveBeenNthCalledWith(
    1,
    "/work",
    descriptor,
    "script",
  );
  expect(mocks.writePicaInvocationFile).toHaveBeenNthCalledWith(
    2,
    "/work",
    descriptor,
    undefined,
  );
});

it("replaces an earlier file", () => {
  const credential = credentialOf();

  credential.write(descriptor);
  credential.write(descriptor);

  expect(mocks.removePicaInvocationFile).toHaveBeenCalledWith("/work", "file");
});

it("revokes the binding when the descriptor is missing", () => {
  const credential = credentialOf();
  const { lease, typed } = leaseOf();
  credential.open(typed);
  credential.write(descriptor);

  expect(() => credential.write(null)).toThrow(
    expect.objectContaining({ code: "general" }),
  );
  expect(lease.setTurn).toHaveBeenCalledWith(null);
});

it("fails a write without a lease and without a descriptor", () => {
  expect(() => credentialOf().write(null)).toThrow();
});

it("revokes the credential and its file", () => {
  const credential = credentialOf();
  const { lease, typed } = leaseOf();
  credential.open(typed);
  credential.write(descriptor);
  credential.bind(1);

  credential.revoke();

  expect(credential.boundTurn).toBeNull();
  expect(lease.setTurn).toHaveBeenCalledWith(null);
  expect(mocks.removePicaInvocationFile).toHaveBeenCalledWith("/work", "file");
  expect(credential.helperPath()).toBeNull();
});

it("revokes a credential that never wrote anything", () => {
  expect(() => credentialOf().revoke()).not.toThrow();
  expect(mocks.removePicaInvocationFile).not.toHaveBeenCalled();
});

it("settles and closes the lease when there is one", async () => {
  const credential = credentialOf();
  await credential.settle();
  credential.close();

  const { lease, typed } = leaseOf();
  credential.open(typed);
  await credential.settle();
  credential.close();

  expect(lease.settle).toHaveBeenCalledTimes(1);
  expect(lease.close).toHaveBeenCalledTimes(1);
});

it("reads the catalog of the bound turn", async () => {
  mocks.readPicaCodexCatalog.mockResolvedValue(["tool"]);
  const credential = credentialOf();
  credential.write(descriptor);
  credential.bind(1);
  const signal = new AbortController().signal;

  await expect(credential.catalog(signal)).resolves.toEqual(["tool"]);
  expect(mocks.readPicaCodexCatalog).toHaveBeenCalledWith(
    { descriptorFile: "file", expectedUrl: "http://bridge" },
    signal,
  );
});

it("refuses a catalog without a bound turn", async () => {
  const credential = credentialOf();
  const signal = new AbortController().signal;

  await expect(credential.catalog(signal)).rejects.toThrow();

  credential.write(descriptor);
  await expect(credential.catalog(signal)).rejects.toThrow();
});

it("refuses a catalog when the turn changed while it was read", async () => {
  const credential = credentialOf();
  credential.write(descriptor);
  credential.bind(1);
  mocks.readPicaCodexCatalog.mockImplementation(async () => {
    credential.bind(2);
    return [];
  });

  await expect(
    credential.catalog(new AbortController().signal),
  ).rejects.toThrow();
});

it("refuses to capture without a bound turn", () => {
  const credential = credentialOf();
  expect(() => credential.capture(contextOf())).toThrow();

  credential.write(descriptor);
  expect(() => credential.capture(contextOf())).toThrow();
});

it("invokes a native tool while the capture is current", async () => {
  mocks.invokePicaNativeTool.mockResolvedValue("result");
  const credential = credentialOf();
  credential.write(descriptor);
  credential.bind(1);
  const binding = credential.capture(contextOf());

  const result = await binding.invoke(
    doubleOf({ tool: "t", arguments: { a: 1 } }),
    new AbortController().signal,
  );

  expect(result).toBe("result");
  expect(mocks.invokePicaNativeTool).toHaveBeenCalledWith(
    { descriptorFile: "file", expectedUrl: "http://bridge" },
    { name: "t", arguments: { a: 1 } },
    expect.any(AbortSignal),
  );
  expect(binding.isCurrent()).toBe(true);
});

it("fails a call after the turn changed or the context aborted", async () => {
  const credential = credentialOf();
  credential.write(descriptor);
  credential.bind(1);
  const controller = new AbortController();
  const binding = credential.capture(contextOf(controller.signal));
  const call = doubleOf<Parameters<typeof binding.invoke>[0]>({
    tool: "t",
    arguments: {},
  });
  const signal = new AbortController().signal;

  mocks.invokePicaNativeTool.mockImplementation(async () => {
    credential.bind(2);
    return "late";
  });
  await expect(binding.invoke(call, signal)).rejects.toThrow();
  expect(binding.isCurrent()).toBe(false);

  credential.bind(1);
  controller.abort();
  await expect(binding.invoke(call, signal)).rejects.toThrow();
});
