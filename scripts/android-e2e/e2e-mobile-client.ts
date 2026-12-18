import { randomUUID } from "node:crypto";

import WebSocket from "ws";

import type { RawData } from "ws";

const REQUEST_TIMEOUT_MS = 10_000;
const PROTOCOL_VERSION = 1;

/** The answer of the gateway to one request. */
export interface MobileAnswer {
  readonly type: string;
  readonly payload: unknown;
}

/** What `connected` told about the signed-in account. */
export interface MobileSession {
  readonly sessionToken: string;
  readonly capabilities: readonly string[];
}

interface Waiting {
  resolve(answer: MobileAnswer): void;
  reject(error: Error): void;
  readonly timer: NodeJS.Timeout;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/**
 * A client of the Pica Mobile WebSocket, as small as the probe needs it.
 * @remarks
 * It speaks the envelope of version 1 and matches every answer to its
 * request by `requestId`. It never prints a message, so no token reaches a
 * log through it.
 */
export class MobileClient {
  private readonly socket: WebSocket;
  private readonly waiting = new Map<string, Waiting>();

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (frame) => this.receive(frame));
    socket.on("close", () => this.failAll(new Error("The socket closed.")));
    socket.on("error", (error) => this.failAll(error));
  }

  /**
   * Opens the WebSocket.
   * @param address - `ws://host:port/pica-mobile`.
   * @returns The connected client.
   * @throws When the handshake fails or takes longer than the timeout.
   */
  public static async open(address: string): Promise<MobileClient> {
    const socket = new WebSocket(address, {
      handshakeTimeout: REQUEST_TIMEOUT_MS,
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
      socket.once("unexpected-response", (_request, response) =>
        reject(
          new Error(
            `The handshake answered HTTP ${String(response.statusCode)}.`,
          ),
        ),
      );
    });
    return new MobileClient(socket);
  }

  /**
   * Signs in with a password and reads what the gateway offers.
   * @param username - The account.
   * @param password - Its password.
   * @returns The session token and the announced capabilities.
   */
  public async signIn(
    username: string,
    password: string,
  ): Promise<MobileSession> {
    const answer = await this.request("auth", {
      method: "password",
      username,
      password,
    });
    if (
      answer.type !== "connected" ||
      !isRecord(answer.payload) ||
      typeof answer.payload.sessionToken !== "string"
    )
      throw new Error(`Sign-in answered "${answer.type}".`);
    const server = isRecord(answer.payload.server) ? answer.payload.server : {};
    return {
      sessionToken: answer.payload.sessionToken,
      capabilities: stringList(server.capabilities),
    };
  }

  /**
   * Sends one request and waits for its answer.
   * @param type - The message type.
   * @param payload - The payload object.
   * @returns The answer; an `error` message rejects.
   */
  public request(type: string, payload: object): Promise<MobileAnswer> {
    const requestId = `e2e-${randomUUID().slice(0, 8)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        reject(new Error(`"${type}" got no answer in time.`));
      }, REQUEST_TIMEOUT_MS);
      this.waiting.set(requestId, { resolve, reject, timer });
      this.socket.send(
        JSON.stringify({ version: PROTOCOL_VERSION, type, requestId, payload }),
      );
    });
  }

  /** Closes the socket. */
  public close(): void {
    this.socket.close();
  }

  private receive(frame: RawData): void {
    let message: unknown;
    try {
      message = JSON.parse(frame.toString());
    } catch {
      // A frame that is no JSON cannot be an answer to any request.
      return;
    }
    if (!isRecord(message) || typeof message.requestId !== "string") return;
    const waiting = this.waiting.get(message.requestId);
    if (waiting === undefined) return;
    this.waiting.delete(message.requestId);
    clearTimeout(waiting.timer);
    const type = typeof message.type === "string" ? message.type : "";
    if (type === "error")
      waiting.reject(
        new Error(
          `The gateway answered an error: ${describeError(message.payload)}`,
        ),
      );
    else waiting.resolve({ type, payload: message.payload });
  }

  private failAll(error: Error): void {
    for (const [requestId, waiting] of this.waiting) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
      this.waiting.delete(requestId);
    }
  }
}

function describeError(payload: unknown): string {
  if (!isRecord(payload) || typeof payload.code !== "string") return "unknown";
  // `reason` names the Pages code of a refused request, never user content.
  return typeof payload.reason === "string"
    ? `${payload.code} (${payload.reason})`
    : payload.code;
}
