import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { PicaMobileGateway, PicaMobileListenError } from "./PicaMobileGateway";

import type * as Logger from "@/backend/logging/Logger";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocketServer } from "ws";
import type { PicaMobileGatewayOptions } from "./PicaMobileGateway";
import type { PicaMobileRelay } from "./PicaMobileRelay";

interface World {
  listenError: unknown;
  listenFails: boolean;
  deferClose: boolean;
  servers: unknown[];
  sockets: unknown[];
  connections: unknown[];
  handled: { files: boolean; voices: boolean; attachments: boolean };
}

/** What the doubles of the module's collaborators record and are told to do. */
const world = vi.hoisted((): World => ({
  listenError: null,
  listenFails: false,
  deferClose: false,
  servers: [],
  sockets: [],
  connections: [],
  handled: { files: false, voices: false, attachments: false },
}));

vi.mock("@/backend/logging/Logger", async (importOriginal) => ({
  ...(await importOriginal<typeof Logger>()),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("node:http", async () => {
  const { EventEmitter: Emitter } = await import("node:events");

  /** A controlled HTTP server: it binds or fails as the test tells it to. */
  class DoubleServer extends Emitter {
    public readonly closeIdleConnections = vi.fn();
    public readonly closeAllConnections = vi.fn();
    public closeCallback: (() => void) | null = null;
    public port = 0;
    public address: string | undefined;

    public constructor() {
      super();
      world.servers.push(this);
    }

    /** Binds, or fails as told. */
    public listen(
      port: number,
      address: string | undefined,
      done: () => void,
    ): void {
      this.port = port;
      this.address = address;

      if (!world.listenFails) {
        done();
      } else {
        this.emit("error", world.listenError);
      }
    }

    /** Closes at once, or when the test says. */
    public close(done: () => void): void {
      if (world.deferClose) {
        this.closeCallback = done;
      } else {
        done();
      }
    }
  }

  return { createServer: () => new DoubleServer() };
});

vi.mock("ws", async () => {
  const { EventEmitter: Emitter } = await import("node:events");

  /** A controlled WebSocket server that hands out a prepared channel. */
  class DoubleSockets extends Emitter {
    public readonly close = vi.fn();
    public readonly handleUpgrade = vi.fn(
      (...args: [unknown, unknown, unknown, (channel: unknown) => void]) =>
        args[3](new Emitter()),
    );
    public readonly settings: unknown;
    public constructor(settings: unknown) {
      super();
      this.settings = settings;
      world.sockets.push(this);
    }
  }

  return { WebSocketServer: DoubleSockets };
});

vi.mock("./PicaMobileConnection", () => ({
  PicaMobileConnection: class {
    public readonly receiveText = vi.fn();
    public readonly receiveBinary = vi.fn();
    public readonly receivePong = vi.fn();
    public readonly start = vi.fn();
    public readonly stop = vi.fn();
    public readonly closeGoingAway = vi.fn();
    public readonly channel: unknown;
    public readonly options: unknown;
    public constructor(channel: unknown, options: unknown) {
      this.channel = channel;
      this.options = options;
      world.connections.push(this);
    }
  },
}));

vi.mock("./chat/PicaMobileChatFiles", () => ({
  PicaMobileChatFiles: class {
    public handle = (): boolean => world.handled.files;
  },
}));
vi.mock("./conversations/PicaMobileConversationFiles", () => ({
  PicaMobileConversationFiles: class {
    public handle = (): boolean => world.handled.voices;
  },
}));
vi.mock("./conversations/PicaMobileAttachmentFiles", () => ({
  PicaMobileAttachmentFiles: class {
    public handle = (): boolean => world.handled.attachments;
  },
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

interface DoubleServerShape extends EventEmitter {
  port: number;
  address: string | undefined;
  closeCallback: (() => void) | null;
  closeIdleConnections: ReturnType<typeof vi.fn>;
  closeAllConnections: ReturnType<typeof vi.fn>;
}

interface ConnectionShape {
  channel: EventEmitter;
  options: Record<string, unknown>;
  receiveText: ReturnType<typeof vi.fn>;
  receiveBinary: ReturnType<typeof vi.fn>;
  receivePong: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  closeGoingAway: ReturnType<typeof vi.fn>;
}

function servers(): DoubleServerShape[] {
  return stub<DoubleServerShape[]>(world.servers);
}

function connections(): ConnectionShape[] {
  return stub<ConnectionShape[]>(world.connections);
}

function createGateway(
  options: Partial<PicaMobileGatewayOptions> = {},
): PicaMobileGateway {
  return new PicaMobileGateway({
    authenticator: stub({}),
    serverVersion: "1.2.3",
    ...options,
  });
}

interface UpgradeSocket extends EventEmitter {
  end: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

function upgradeSocket(): UpgradeSocket {
  return Object.assign(new EventEmitter(), {
    end: vi.fn(),
    destroy: vi.fn(),
  });
}

/** Emits an upgrade request on a listener's server; returns the socket it came on. */
function upgrade(
  server: number,
  request: {
    readonly url?: string | undefined;
    readonly host?: string;
    readonly agent?: unknown;
    readonly address?: string;
  },
): UpgradeSocket {
  const socket = upgradeSocket();
  const headers: Record<string, unknown> = {};

  if (request.host !== undefined) headers.host = request.host;
  if (request.agent !== undefined) headers["user-agent"] = request.agent;

  servers()[server]?.emit(
    "upgrade",
    stub<IncomingMessage>({
      url: "url" in request ? request.url : "/pica-mobile",
      headers,
      socket: { remoteAddress: request.address },
    }),
    stub<Duplex>(socket),
    Buffer.alloc(0),
  );

  return socket;
}

async function commit(): Promise<void> {
  // The port is stored; nothing else to do.
}

beforeEach(() => {
  world.listenError = null;
  world.listenFails = false;
  world.deferClose = false;
  world.servers.length = 0;
  world.sockets.length = 0;
  world.connections.length = 0;
  world.handled = { files: false, voices: false, attachments: false };
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobileListenError", () => {
  it("carries the reason and the cause", () => {
    const cause = new Error("busy");
    const error = new PicaMobileListenError("portInUse", { cause });

    expect(error).toMatchObject({
      name: "PicaMobileListenError",
      reason: "portInUse",
      cause,
      message: "Pica Mobile cannot listen on the port: portInUse.",
    });
  });
});

describe("PicaMobileGateway listening", () => {
  it("starts without a listener", () => {
    const relay = stub<PicaMobileRelay>({});
    const gateway = createGateway({ relay });

    expect(gateway.port).toBeNull();
    expect(gateway.connectionCount).toBe(0);
    expect(gateway.failure).toBeNull();
    expect(gateway.relay).toBe(relay);
    expect(createGateway().relay).toBeUndefined();
  });

  it("listens on the given interface and stores the port", async () => {
    const gateway = createGateway({ listenAddress: "10.0.0.1" });
    const store = vi.fn(commit);

    await gateway.switchTo(4100, store);

    expect(store).toHaveBeenCalledOnce();
    expect(gateway.port).toBe(4100);
    expect(servers()[0]).toMatchObject({ port: 4100, address: "10.0.0.1" });
    expect(world.sockets[0]).toMatchObject({
      settings: { noServer: true },
    });
  });

  it("listens on the loopback relay port behind the core", async () => {
    const gateway = createGateway({
      relay: stub({}),
      listenAddress: "10.0.0.1",
    });

    await gateway.switchTo(4100, commit);

    expect(servers()[0]?.address).toBe("127.0.0.1");
  });

  it("uses the servers the options create", async () => {
    const server = stub<Server>(new EventEmitter());
    const sockets = stub<WebSocketServer>({ close: vi.fn() });
    const listen = vi.fn((...args: [number, unknown, () => void]) => args[2]());

    Object.assign(server, {
      listen,
      close: (done: () => void) => done(),
      closeIdleConnections: vi.fn(),
    });

    const gateway = createGateway({
      createHttpServer: () => server,
      createSocketServer: () => sockets,
    });

    await gateway.switchTo(4101, commit);
    await gateway.close();

    expect(listen).toHaveBeenCalledOnce();
    expect(sockets.close).toHaveBeenCalledOnce();
  });

  it("refuses the port of the web server", async () => {
    const gateway = createGateway({ reservedPort: 3000 });

    await expect(gateway.switchTo(3000, commit)).rejects.toMatchObject({
      reason: "portOfPages",
    });
    expect(gateway.failure).toEqual({ port: 3000, reason: "portOfPages" });
  });

  it("classifies why a port cannot be bound", async () => {
    const cases: [unknown, string][] = [
      [{ code: "EADDRINUSE" }, "portInUse"],
      [{ code: "EACCES" }, "permissionDenied"],
      [{ code: "EOTHER" }, "listenFailed"],
      [new Error("plain"), "listenFailed"],
      ["text", "listenFailed"],
      [null, "listenFailed"],
    ];

    for (const [error, reason] of cases) {
      const gateway = createGateway();

      world.listenError = error;
      world.listenFails = true;
      await expect(gateway.switchTo(4100, commit)).rejects.toMatchObject({
        reason,
        cause: error,
      });
      expect(gateway.failure).toEqual({ port: 4100, reason });
    }
  });

  it("clears the failure once a bind succeeds", async () => {
    const gateway = createGateway();

    world.listenError = { code: "EADDRINUSE" };
    world.listenFails = true;
    await expect(gateway.switchTo(4100, commit)).rejects.toBeInstanceOf(
      PicaMobileListenError,
    );
    world.listenFails = false;
    await gateway.switchTo(4100, commit);

    expect(gateway.failure).toBeNull();
  });

  it("logs errors of a listening server", async () => {
    await createGateway().switchTo(4100, commit);

    const error = new Error("late");

    servers()[0]?.emit("error", error);

    expect(logCaughtError).toHaveBeenCalledWith("PicaMobileGateway", error);
  });
});

describe("PicaMobileGateway moving and closing", () => {
  it("only stores the port when it already listens there", async () => {
    const gateway = createGateway();
    const store = vi.fn(commit);

    await gateway.switchTo(4100, commit);
    await gateway.switchTo(4100, store);

    expect(store).toHaveBeenCalledOnce();
    expect(servers()).toHaveLength(1);
  });

  it("closes the new listener and keeps the old one when storing fails", async () => {
    const gateway = createGateway();

    await gateway.switchTo(4100, commit);
    await expect(
      gateway.switchTo(4200, () => Promise.reject(new Error("not stored"))),
    ).rejects.toThrow("not stored");

    expect(gateway.port).toBe(4100);
    expect(
      stub<{ close: ReturnType<typeof vi.fn> }>(world.sockets[1]).close,
    ).toHaveBeenCalledOnce();
  });

  it("closes the old listener and its connections after a move", async () => {
    const gateway = createGateway();

    await gateway.switchTo(4100, commit);
    upgrade(0, {});
    await gateway.switchTo(4200, commit);

    expect(gateway.port).toBe(4200);
    expect(connections()[0]?.closeGoingAway).toHaveBeenCalledWith(
      "Pica Mobile port changed",
    );
    expect(servers()[0]?.closeIdleConnections).toHaveBeenCalled();
  });

  it("cuts off connections that outlast the grace period", async () => {
    vi.useFakeTimers();
    world.deferClose = true;

    const gateway = createGateway();

    await gateway.switchTo(4100, commit);

    const closing = gateway.close();

    await vi.advanceTimersByTimeAsync(3_000);

    expect(servers()[0]?.closeAllConnections).toHaveBeenCalledOnce();

    servers()[0]?.closeCallback?.();
    await closing;

    expect(gateway.port).toBeNull();
  });

  it("closes without a listener and then refuses to listen", async () => {
    const gateway = createGateway();

    await gateway.close();

    await expect(gateway.switchTo(4100, commit)).rejects.toMatchObject({
      reason: "listenFailed",
    });
  });
});

describe("PicaMobileGateway upgrades", () => {
  it("accepts a connection with the facts of its handshake", async () => {
    const dashboard = stub<PicaMobileGatewayOptions["dashboard"]>({});
    const gateway = createGateway({ dashboard });

    await gateway.switchTo(4100, commit);
    upgrade(0, {
      host: "Example.com",
      agent: "u".repeat(300),
      address: "10.1.1.1",
    });

    const connection = connections()[0];

    expect(gateway.connectionCount).toBe(1);
    expect(connection?.start).toHaveBeenCalledOnce();
    expect(connection?.options).toMatchObject({
      origin: { clientAddress: "10.1.1.1", userAgent: "u".repeat(200) },
      handshakeOrigin: "http://example.com",
      serverVersion: "1.2.3",
      dashboard,
    });
  });

  it("streams live answers to a connection only on request", async () => {
    const answers = stub<PicaMobileGatewayOptions["answers"]>({});

    await createGateway({ answers }).switchTo(4100, commit);
    upgrade(0, {});

    expect(connections()[0]?.options).toMatchObject({
      answers,
      streamMode: "on_request",
    });
  });

  it("leaves unknown handshake facts out", async () => {
    await createGateway().switchTo(4100, commit);
    upgrade(0, {});
    upgrade(0, { host: "" });
    upgrade(0, { host: "a b" });
    upgrade(0, { host: "user@example.com" });
    upgrade(0, { host: "example.com", agent: ["x"] });

    for (const connection of connections()) {
      expect(connection.options).toMatchObject({
        origin: { clientAddress: null, userAgent: null },
      });
    }

    expect(
      connections().map((connection) => connection.options.handshakeOrigin),
    ).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      "http://example.com",
    ]);
  });

  it("refuses other paths", async () => {
    await createGateway().switchTo(4100, commit);

    for (const url of [undefined, "/other", "http://"]) {
      const socket = upgrade(0, { url });

      expect(socket.end).toHaveBeenCalledWith(
        expect.stringContaining("404 Not Found"),
      );
    }

    expect(connections()).toHaveLength(0);
  });

  it("refuses a peer the core did not relay", async () => {
    const relay = stub<PicaMobileRelay>({ admit: () => null });

    await createGateway({ relay }).switchTo(4100, commit);

    expect(upgrade(0, {}).end).toHaveBeenCalledWith(
      expect.stringContaining("403 Forbidden"),
    );
  });

  it("takes the address the core reports", async () => {
    const relay = stub<PicaMobileRelay>({ admit: () => "203.0.113.5" });

    await createGateway({ relay }).switchTo(4100, commit);
    upgrade(0, {});

    expect(connections()[0]?.options).toMatchObject({
      origin: { clientAddress: "203.0.113.5" },
    });
  });

  it("refuses connections beyond the limit", async () => {
    await createGateway().switchTo(4100, commit);

    for (let count = 0; count < 100; count += 1) {
      upgrade(0, {});
    }

    const socket = upgrade(0, {});

    expect(connections()).toHaveLength(100);
    expect(socket.end).toHaveBeenCalledWith(
      expect.stringContaining("503 Service Unavailable"),
    );
  });

  it("destroys a socket that fails during the handshake", async () => {
    await createGateway().switchTo(4100, commit);

    const socket = upgrade(0, {});

    socket.emit("error", new Error("reset"));

    expect(socket.destroy).toHaveBeenCalledOnce();
  });
});

describe("PicaMobileGateway connections", () => {
  async function open(): Promise<{
    gateway: PicaMobileGateway;
    connection: ConnectionShape;
  }> {
    const gateway = createGateway();

    await gateway.switchTo(4100, commit);
    upgrade(0, {});

    return { gateway, connection: connections()[0] };
  }

  it("hands text frames of every raw form to the connection", async () => {
    const { connection } = await open();
    const { channel } = connection;

    channel.emit("message", Buffer.from("one"), false);
    channel.emit("message", [Buffer.from("t"), Buffer.from("wo")], false);
    channel.emit("message", new TextEncoder().encode("three").buffer, false);

    expect(connection.receiveText.mock.calls).toEqual([
      ["one"],
      ["two"],
      ["three"],
    ]);
  });

  it("hands binary frames and pongs to the connection", async () => {
    const { connection } = await open();

    connection.channel.emit("message", Buffer.from("x"), true);
    connection.channel.emit("pong");

    expect(connection.receiveBinary).toHaveBeenCalledOnce();
    expect(connection.receivePong).toHaveBeenCalledOnce();
  });

  it("logs a channel error", async () => {
    const { connection } = await open();
    const error = new Error("broken");

    connection.channel.emit("error", error);

    expect(logCaughtError).toHaveBeenCalledWith("PicaMobileGateway", error);
  });

  it("forgets a connection once its channel closes", async () => {
    const { gateway, connection } = await open();

    connection.channel.emit("close", 1006);

    expect(gateway.connectionCount).toBe(0);
    expect(connection.stop).toHaveBeenCalledWith(1006);
  });
});

describe("PicaMobileGateway requests", () => {
  interface ResponseDouble {
    writeHead: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  }

  function request(
    options: Partial<PicaMobileGatewayOptions>,
  ): Promise<ResponseDouble> {
    return answer(options, "/anything");
  }

  async function answer(
    options: Partial<PicaMobileGatewayOptions>,
    url: string,
  ): Promise<ResponseDouble> {
    const response: ResponseDouble = { writeHead: vi.fn(), end: vi.fn() };

    await createGateway(options).switchTo(4100, commit);
    servers()[0]?.emit(
      "request",
      stub<IncomingMessage>({ url, socket: { remoteAddress: undefined } }),
      stub<ServerResponse>(response),
    );

    return response;
  }

  it("tells everything else to upgrade", async () => {
    const response = await request({});

    expect(response.writeHead).toHaveBeenCalledWith(
      426,
      expect.objectContaining({ Upgrade: "websocket" }),
    );
    expect(response.end).toHaveBeenCalledWith(
      "Pica Mobile speaks WebSocket only.",
    );
  });

  it("serves a file endpoint that claims the request", async () => {
    const providers = {
      chat: stub<PicaMobileGatewayOptions["chat"]>({}),
      conversations: stub<PicaMobileGatewayOptions["conversations"]>({}),
      attachments: () => Promise.reject(new Error("unused")),
    };
    const claims = ["files", "voices", "attachments"] as const;

    for (const claim of claims) {
      world.handled = { files: false, voices: false, attachments: false };
      world.handled[claim] = true;

      const response = await request(providers);

      expect(response.writeHead).not.toHaveBeenCalled();
    }

    world.handled = { files: false, voices: false, attachments: false };
    expect((await request(providers)).writeHead).toHaveBeenCalledWith(
      426,
      expect.anything(),
    );
  });

  it("forbids a request the core did not relay", async () => {
    const relay = stub<PicaMobileRelay>({ admit: () => null });
    const response = await request({ relay });

    expect(response.writeHead).toHaveBeenCalledWith(403, expect.anything());
    expect(response.end).toHaveBeenCalledWith("Forbidden");
  });

  it("answers the probe of the core", async () => {
    const relay = stub<PicaMobileRelay>({
      admit: () => "10.0.0.2",
      receiveProbe: (url: string | undefined) => url === "/anything",
    });
    const response = await request({ relay });

    expect(response.writeHead).toHaveBeenCalledWith(204, {
      "Cache-Control": "no-store",
    });
  });

  it("falls through when the relay sees no probe", async () => {
    const relay = stub<PicaMobileRelay>({
      admit: () => "10.0.0.2",
      receiveProbe: () => false,
    });
    const response = await request({ relay });

    expect(response.writeHead).toHaveBeenCalledWith(426, expect.anything());
  });
});
