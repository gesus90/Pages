import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

import {
  ControlActionError,
  INSTANCE_CONTROL_ACTIONS,
} from "./e2e-control-actions";
import { CONTENT_CONTROL_ACTIONS } from "./e2e-control-content";
import { registerRunSecrets } from "./e2e-report";

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ControlActions, E2eControlHost } from "./e2e-control-actions";

const LOOPBACK = "127.0.0.1";
const TOKEN_BYTES = 32;
const MAXIMUM_BODY_BYTES = 65_536;

/** Every action the endpoint offers; `GET /control/actions` lists them. */
const CONTROL_ACTIONS: ControlActions = {
  ...INSTANCE_CONTROL_ACTIONS,
  ...CONTENT_CONTROL_ACTIONS,
};

/** The answer of the endpoint: a result, or the code of a refusal. */
type ControlReply =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly code: string }
  | { readonly actions: readonly string[] };

function reply(
  response: ServerResponse,
  status: number,
  body: ControlReply,
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > MAXIMUM_BODY_BYTES)
      throw new ControlActionError("request_too_large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The log text of a failed action: its code, and the reason of an unexpected error. */
function describeFailure(error: unknown, code: string): string {
  if (error instanceof ControlActionError) return code;
  return `${code} (${error instanceof Error ? error.message : "unknown error"})`;
}

function readCall(text: string): {
  readonly action: string;
  readonly params: unknown;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ControlActionError("invalid_json");
  }
  if (typeof parsed !== "object" || parsed === null)
    throw new ControlActionError("invalid_request");
  const action: unknown = Reflect.get(parsed, "action");
  if (typeof action !== "string")
    throw new ControlActionError("invalid_request");
  return { action, params: Reflect.get(parsed, "params") };
}

/**
 * The control endpoint of a running instance for the Pica Mobile runner.
 * @remarks
 * It listens on loopback only and answers a request only with the token of
 * the descriptor. `GET /control/actions` lists the actions; `POST /control`
 * with `{ action, params }` runs one and answers `{ ok: true, result }` or
 * `{ ok: false, code }`. Actions run one after another, so two never change
 * the same part of the instance at once. A log line names each action and
 * its outcome, never its parameters or its result.
 */
export class E2eControlServer {
  private readonly host: E2eControlHost;
  private readonly secret = randomBytes(TOKEN_BYTES).toString("base64url");
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private queue: Promise<unknown> = Promise.resolve();
  private address = "";

  private constructor(host: E2eControlHost) {
    this.host = host;
  }

  /**
   * Starts the endpoint on a free loopback port.
   * @param host - The instance the actions work on.
   * @returns The listening endpoint.
   */
  public static async start(host: E2eControlHost): Promise<E2eControlServer> {
    const control = new E2eControlServer(host);
    registerRunSecrets([control.secret]);
    await control.listen();
    return control;
  }

  /** The address of the endpoint, `http://127.0.0.1:<port>`. */
  public get url(): string {
    return this.address;
  }

  /** The bearer token every request has to carry. */
  public get token(): string {
    return this.secret;
  }

  /** Stops accepting requests and ends open connections. */
  public async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, LOOPBACK, () => {
        const address = this.server.address();
        if (address === null || typeof address === "string") {
          reject(new Error("The control endpoint has no port."));
          return;
        }
        this.address = `http://${LOOPBACK}:${String(address.port)}`;
        resolve();
      });
    });
  }

  private isAuthorized(request: IncomingMessage): boolean {
    const given = Buffer.from(request.headers.authorization ?? "");
    const wanted = Buffer.from(`Bearer ${this.secret}`);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const route = new URL(request.url ?? "/", this.address).pathname;
      if (!this.isAuthorized(request)) {
        reply(response, 401, { ok: false, code: "unauthorized" });
        return;
      }
      if (route === "/control/actions" && request.method === "GET") {
        reply(response, 200, { actions: Object.keys(CONTROL_ACTIONS) });
        return;
      }
      if (route === "/control" && request.method === "POST") {
        reply(response, 200, await this.call(await readBody(request)));
        return;
      }
      reply(response, 404, { ok: false, code: "not_found" });
    } catch (error: unknown) {
      const code =
        error instanceof ControlActionError ? error.code : "control_failed";
      reply(response, 400, { ok: false, code });
    }
  }

  private async call(text: string): Promise<ControlReply> {
    const { action, params } = readCall(text);
    // Only own entries are actions; an inherited name such as `constructor`
    // would otherwise run and answer with the instance itself.
    const run = Object.hasOwn(CONTROL_ACTIONS, action)
      ? CONTROL_ACTIONS[action]
      : undefined;
    if (run === undefined) return { ok: false, code: "unknown_action" };
    const pending = this.queue.then(() => run(this.host, params));
    this.queue = pending.catch(() => undefined);
    try {
      const result = await pending;
      console.info(`[android-e2e] Control action ${action}: ok.`);
      return { ok: true, result };
    } catch (error: unknown) {
      const code =
        error instanceof ControlActionError ? error.code : "action_failed";
      console.error(
        `[android-e2e] Control action ${action} failed: ${describeFailure(error, code)}.`,
      );
      return { ok: false, code };
    }
  }
}
