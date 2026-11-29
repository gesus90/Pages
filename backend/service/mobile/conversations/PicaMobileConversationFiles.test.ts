import { once } from "node:events";
import { PassThrough, Readable, Writable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { PicaMobileConversationFiles } from "./PicaMobileConversationFiles";

import type { ConversationVoice } from "@/definition/Conversation";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PicaMobileAuthenticator } from "../PicaMobileAuthenticator";
import type {
  PicaMobileConversationsProvider,
  PicaMobileVoiceFileOutcome,
} from "./PicaMobileConversationsProvider";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A response double that records what the endpoint writes. */
interface FakeResponse extends Writable {
  headersSent: boolean;
  status: number;
  headers: Record<string, string | number>;
  writeHead(status: number, headers: Record<string, string>): void;
  text(): string;
}

function createResponse(): FakeResponse {
  const body: Buffer[] = [];
  const writable = new Writable({
    write(chunk: Buffer, encoding: BufferEncoding, done: () => void): void {
      body.push(chunk);
      done();
    },
  });
  const response: FakeResponse = Object.assign(writable, {
    headersSent: false,
    status: 0,
    headers: {},
    writeHead(status: number, headers: Record<string, string>): void {
      response.status = status;
      response.headers = headers;
      response.headersSent = true;
    },
    text(): string {
      return Buffer.concat(body).toString();
    },
  });

  return response;
}

function stub<T>(value: unknown): T {
  return value as T;
}

function request(url: string | undefined, method = "GET"): IncomingMessage {
  return stub<IncomingMessage>({
    url,
    method,
    headers: { authorization: "Bearer token", "user-agent": "agent" },
  });
}

const VOICE = "/pica-mobile/conversations/voice";
const voice = stub<ConversationVoice>({ mimeType: "audio/mp4", sizeBytes: 3 });

function authenticator(isValid = true): PicaMobileAuthenticator {
  return stub<PicaMobileAuthenticator>({
    authenticate: async () =>
      isValid
        ? { ok: true, user: { id: "user" }, sessionToken: "token" }
        : { ok: false },
  });
}

function files(
  openVoice: () => Promise<PicaMobileVoiceFileOutcome>,
  isValid = true,
): PicaMobileConversationFiles {
  return new PicaMobileConversationFiles({
    authenticator: authenticator(isValid),
    conversations: stub<PicaMobileConversationsProvider>({ openVoice }),
  });
}

function closed(response: FakeResponse): Promise<void> {
  return new Promise((resolve) => {
    response.on("error", () => undefined);
    response.on("close", resolve);
  });
}

async function exchange(
  endpoint: PicaMobileConversationFiles,
  incoming: IncomingMessage,
): Promise<FakeResponse> {
  const response = createResponse();
  const handled = endpoint.handle(
    incoming,
    stub<ServerResponse>(response),
    "1.2.3.4",
  );

  expect(handled).toBe(true);
  await once(response, "close");

  return response;
}

describe("PicaMobileConversationFiles", () => {
  it("leaves other requests to the caller", () => {
    const endpoint = files(async () => ({ kind: "notFound" }));
    const response = stub<ServerResponse>({});

    for (const incoming of [
      request(undefined),
      request("http://[bad"),
      request(`${VOICE}/abc`, "POST"),
      request("/other/abc"),
      request(`${VOICE}/`),
      request(`${VOICE}/a/b`),
    ])
      expect(endpoint.handle(incoming, response, null)).toBe(false);
  });

  it("streams the audio of a voice message", async () => {
    const endpoint = files(async () => ({
      kind: "opened",
      voice,
      stream: Readable.from([Buffer.from("abc")]),
    }));
    const response = await exchange(endpoint, request(`${VOICE}/m-1`));

    expect(response.status).toBe(200);
    expect(response.headers["Content-Type"]).toBe("audio/mp4");
    expect(response.text()).toBe("abc");
  });

  it("answers 401 without a valid session or when the session ended", async () => {
    const denied = await exchange(
      files(async () => ({ kind: "notFound" }), false),
      request(`${VOICE}/m-1`),
    );
    const ended = await exchange(
      files(async () => ({ kind: "sessionEnded" })),
      request(`${VOICE}/m-1`),
    );

    expect(denied.status).toBe(401);
    expect(ended.status).toBe(401);
    expect(ended.text()).toContain("accessDenied");
  });

  it("answers 404 for a missing message", async () => {
    const response = await exchange(
      files(async () => ({ kind: "notFound" })),
      request(`${VOICE}/m-1`),
    );

    expect(response.status).toBe(404);
  });

  it("limits the transfers of one account and frees their places", async () => {
    const gates: PassThrough[] = [];
    const endpoint = files(async () => {
      const stream = new PassThrough();
      gates.push(stream);
      return { kind: "opened", voice, stream };
    });
    const running: FakeResponse[] = [];

    for (let count = 0; count < 4; count += 1) {
      const response = createResponse();
      endpoint.handle(
        request(`${VOICE}/m-${count}`),
        stub<ServerResponse>(response),
        null,
      );
      running.push(response);
    }
    await vi.waitFor(() => expect(gates).toHaveLength(4));

    const refused = await exchange(endpoint, request(`${VOICE}/m-9`));
    expect(refused.status).toBe(429);

    gates[0]?.end();
    await once(running[0], "close");

    const again = createResponse();
    endpoint.handle(request(`${VOICE}/m-5`), stub<ServerResponse>(again), null);
    await vi.waitFor(() => expect(gates).toHaveLength(5));
    for (const gate of gates) gate.end();
    await once(again, "close");
  });

  it("answers 500 when serving fails before the headers", async () => {
    const response = await exchange(
      files(async () => {
        throw new Error("down");
      }),
      request(`${VOICE}/m-1`),
    );

    expect(response.status).toBe(500);
    expect(response.text()).toContain("general");
  });

  it("destroys the response when serving fails after the headers", async () => {
    const stream = new PassThrough();
    const endpoint = files(async () => ({ kind: "opened", voice, stream }));
    const response = createResponse();

    endpoint.handle(
      request(`${VOICE}/m-1`),
      stub<ServerResponse>(response),
      null,
    );
    await vi.waitFor(() => expect(response.headersSent).toBe(true));
    stream.destroy(new Error("broken"));
    await closed(response);

    expect(response.destroyed).toBe(true);
  });
});
