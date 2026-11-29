import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  chatMcpServers: vi.fn(),
  continuedPicaBrief: vi.fn(),
}));

vi.mock("./PicaAcpContent", () => ({
  continuedPicaBrief: mocks.continuedPicaBrief,
}));
vi.mock("./PicaAcpRunners", () => ({
  chatMcpServers: mocks.chatMcpServers,
}));

import { followUpPromptInput, sessionPromptInput } from "./PicaAcpJobInputs";

import type { PicaAcpInputSources } from "./PicaAcpJobInputs";
import type { PicaTurnBrief } from "./PicaAcpContent";
import type { PicaAcpMessage } from "./PicaAcpSteering";
import type { PicaAcpPooledInput } from "./PicaAcpPoolOpening";
import type { Mock } from "vitest";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const message = doubleOf<PicaAcpMessage>({ id: "m1" });
const brief = doubleOf<PicaTurnBrief>({ name: "brief" });

function sourcesOf(overrides: Record<string, unknown> = {}): {
  authorize: Mock<() => Promise<void>>;
  create: Mock<() => { prompt: string }>;
  sources: PicaAcpInputSources;
} {
  const create = vi.fn(() => ({ prompt: "p" }));
  const authorize = vi.fn(async () => undefined);
  const sources = doubleOf<PicaAcpInputSources>({
    specification: {
      agent: { model: "m" },
      directory: "/work",
      brief,
      run: { options: { access: "read_only" }, runner: { name: "runner" } },
    },
    userId: "u1",
    browsers: undefined,
    credential: { mcpServers: vi.fn(() => ["credential"]) },
    prompt: { create },
    updates: { name: "updates" },
    context: vi.fn(() => ({ name: "context" })),
    authorize,
    ...overrides,
  });
  return { authorize, create, sources };
}

it("builds the input of a follow-up turn from the continued brief", async () => {
  mocks.continuedPicaBrief.mockReturnValue({ name: "continued" });
  const { authorize, create, sources } = sourcesOf();

  const input = followUpPromptInput(message, sources);
  await input.beforeStart?.();

  expect(create).toHaveBeenCalledWith(message, { name: "continued" });
  expect(input).toMatchObject({
    prompt: "p",
    userId: "u1",
    directory: "/work",
    agent: { model: "m" },
  });
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("opens a session with the credential servers and the job listener", async () => {
  mocks.chatMcpServers.mockImplementation(
    (runner: unknown, bridge: () => unknown) => {
      void runner;
      return { mcpServers: bridge() };
    },
  );
  const { authorize, create, sources } = sourcesOf();

  const input = sessionPromptInput(
    { message, brief, resumeSessionId: "r1", pooled: undefined },
    sources,
  );
  await input.beforeStart?.();

  expect(create).toHaveBeenCalledWith(message, brief);
  expect(input).toMatchObject({
    prompt: "p",
    userId: "u1",
    directory: "/work",
    options: { access: "read_only" },
    chat: {
      mcpServers: ["credential"],
      resumeSessionId: "r1",
      listener: { name: "updates" },
    },
  });
  expect(typeof input.instanceId).toBe("string");
  expect(input.chat).not.toHaveProperty("browserStateDirectory");
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("takes the listener and the servers of the pool and mounts a browser", () => {
  mocks.chatMcpServers.mockImplementation(
    (runner: unknown, bridge: () => unknown) => {
      void runner;
      return { mcpServers: bridge() };
    },
  );
  const mount = vi.fn(() => "/browser");
  const { sources } = sourcesOf({ browsers: { mount } });
  const listener = doubleOf<PicaAcpPooledInput["listener"]>({
    name: "pooled",
  });
  const pooled = { listener, servers: [] };

  const input = sessionPromptInput(
    { message, brief, resumeSessionId: null, pooled: doubleOf(pooled) },
    sources,
  );

  expect(mount).toHaveBeenCalledWith({ name: "context" });
  expect(input.chat).toMatchObject({
    browserStateDirectory: "/browser",
    mcpServers: [],
    resumeSessionId: null,
    listener,
  });
});

it("falls back to the credential when the pool has no bridge server", () => {
  mocks.chatMcpServers.mockImplementation(
    (runner: unknown, bridge: () => unknown) => {
      void runner;
      return { mcpServers: bridge() };
    },
  );
  const { sources } = sourcesOf();

  const input = sessionPromptInput(
    {
      message,
      brief,
      resumeSessionId: null,
      pooled: doubleOf({ listener: {}, servers: null }),
    },
    sources,
  );

  expect(input.chat).toMatchObject({ mcpServers: ["credential"] });
});
