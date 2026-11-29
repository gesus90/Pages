import { expect, it, vi } from "vitest";

const credentialModule = vi.hoisted(() => ({ bridgeServers: vi.fn() }));

vi.mock("./PicaAcpCredential", () => credentialModule);

import { openPicaSession } from "./PicaAcpPoolOpening";

import type { PicaAcpPoolRequest } from "./PicaAcpPoolOpening";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const signal = new AbortController().signal;
const observer = doubleOf<PicaAcpPoolRequest["observer"]>({});
const listener = doubleOf<PicaAcpPoolRequest["listener"]>({});

function requestOf(overrides: Partial<PicaAcpPoolRequest> = {}): {
  credential: {
    openMcpChannel: ReturnType<typeof vi.fn>;
    attachMcpChannel: ReturnType<typeof vi.fn>;
  };
  input: ReturnType<typeof vi.fn>;
  open: ReturnType<typeof vi.fn>;
  request: PicaAcpPoolRequest;
} {
  const open = vi.fn(async () => ({ name: "session" }));
  const input = vi.fn(() => ({ name: "input" }));
  const credential = {
    openMcpChannel: vi.fn(() => "opened"),
    attachMcpChannel: vi.fn(() => "attached"),
  };
  const request = doubleOf<PicaAcpPoolRequest>({
    pool: undefined,
    plans: { open },
    signal,
    observer,
    listener,
    credential,
    hasBridgeMcp: false,
    input,
    turn: vi.fn(),
    ...overrides,
  });
  return { credential, input, open, request };
}

it("opens a session of the job alone after preparing it", async () => {
  const prepare = vi.fn(async () => 0);
  const { input, open, request } = requestOf({ prepare });

  await expect(openPicaSession(request)).resolves.toEqual({ name: "session" });

  expect(prepare).toHaveBeenCalledWith(null);
  expect(open).toHaveBeenCalledWith({ name: "input" }, signal, observer);
  expect(input).toHaveBeenCalledWith();
});

it("opens a session of the job alone without preparation", async () => {
  const { open, request } = requestOf();

  await openPicaSession(request);

  expect(open).toHaveBeenCalledTimes(1);
});

it("opens the pooled session without a bridge", async () => {
  const poolOpen = vi.fn<(input: unknown) => Promise<{ name: string }>>(
    async () => ({ name: "pooled" }),
  );
  const session = { name: "owner" };
  const turn = vi.fn();
  const { input, request } = requestOf({
    pool: doubleOf({ sessions: { open: poolOpen }, session }),
    turn,
  });

  await expect(openPicaSession(request)).resolves.toEqual({ name: "pooled" });

  const opened = poolOpen.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(opened).toMatchObject({ session, signal, observer, listener, turn });
  expect(opened).not.toHaveProperty("bridge");

  const start = (opened as { input: (start: unknown) => unknown }).input({
    listener: "l",
    channel: undefined,
  });
  expect(start).toEqual({ name: "input" });
  expect(input).toHaveBeenCalledWith({ listener: "l", servers: null });
});

it("gives the pooled session a bridge with the credential channel", async () => {
  credentialModule.bridgeServers.mockReturnValue(["server"]);
  const poolOpen = vi.fn<(input: unknown) => Promise<{ name: string }>>(
    async () => ({ name: "pooled" }),
  );
  const { credential, input, request } = requestOf({
    pool: doubleOf({ sessions: { open: poolOpen }, session: {} }),
    hasBridgeMcp: true,
  });

  await openPicaSession(request);

  const opened = poolOpen.mock.calls[0]?.[0] as {
    bridge: { open: () => unknown; attach: (channel: unknown) => unknown };
    input: (start: unknown) => unknown;
  };
  expect(opened.bridge.open()).toBe("opened");
  expect(opened.bridge.attach("channel")).toBe("attached");
  expect(credential.attachMcpChannel).toHaveBeenCalledWith("channel");

  opened.input({ listener: "l", channel: { descriptor: "d" } });
  expect(credentialModule.bridgeServers).toHaveBeenCalledWith("d");
  expect(input).toHaveBeenCalledWith({ listener: "l", servers: ["server"] });
});
