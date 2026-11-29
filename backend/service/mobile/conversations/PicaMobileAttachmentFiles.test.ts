import { once } from "node:events";
import { PassThrough, Readable, Writable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { PicaMobileAttachmentFiles } from "./PicaMobileAttachmentFiles";

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Mock } from "vitest";
import type { PicaMobileAuthenticator } from "../PicaMobileAuthenticator";
import type { PicaMobileAttachmentServices } from "./PicaMobileAttachmentFiles";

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

function request(
  url: string | undefined,
  method = "GET",
  headers: Record<string, string> = {},
): IncomingMessage {
  const incoming = Readable.from([Buffer.from("payload")]);

  return Object.assign(incoming, {
    url,
    method,
    headers: { authorization: "Bearer token", ...headers },
  }) as unknown as IncomingMessage;
}

const UPLOAD = "/pica-mobile/chat-page-api/files";
const FILES = "/pica-mobile/chat/files/";
const activeUser = {
  id: "user",
  isActive: true,
  mustChangePassword: false,
};
const opened = {
  name: "a.png",
  mimeType: "image/png",
  sizeBytes: 7,
  range: null,
};

type AsyncMock = Mock<(...args: unknown[]) => Promise<unknown>>;

function asyncMock(implementation: () => unknown): AsyncMock {
  return vi.fn<(...args: unknown[]) => Promise<unknown>>(async () =>
    implementation(),
  );
}

interface Setup {
  readonly endpoint: PicaMobileAttachmentFiles;
  readonly attachments: Record<
    "upload" | "uploadThumbnail" | "discard" | "open",
    AsyncMock
  >;
}

function setup(
  options: { isAuthenticated?: boolean; user?: unknown } = {},
): Setup {
  const attachments = {
    upload: asyncMock(() => ({ id: "uploaded" })),
    uploadThumbnail: asyncMock(() => ({ id: "thumb" })),
    discard: asyncMock(() => undefined),
    open: asyncMock(() => ({
      ...opened,
      stream: Readable.from([Buffer.from("payload")]),
    })),
  };
  const services = stub<PicaMobileAttachmentServices>({
    authService: {
      getAuthenticatedUser: async () => options.user ?? activeUser,
    },
    conversationAttachments: attachments,
  });
  const endpoint = new PicaMobileAttachmentFiles({
    authenticator: stub<PicaMobileAuthenticator>({
      authenticate: async () =>
        options.isAuthenticated === false
          ? { ok: false }
          : { ok: true, user: { id: "user" }, sessionToken: "token" },
    }),
    resolveServices: async () => services,
  });

  return { endpoint, attachments };
}

function closed(response: FakeResponse): Promise<void> {
  return new Promise((resolve) => {
    response.on("error", () => undefined);
    response.on("close", resolve);
  });
}

async function exchange(
  endpoint: PicaMobileAttachmentFiles,
  incoming: IncomingMessage,
): Promise<FakeResponse> {
  const response = createResponse();

  expect(
    endpoint.handle(incoming, stub<ServerResponse>(response), "1.2.3.4"),
  ).toBe(true);
  await closed(response);

  return response;
}

describe("PicaMobileAttachmentFiles requests", () => {
  it("leaves other requests to the caller", () => {
    const { endpoint } = setup();
    const response = stub<ServerResponse>({});

    for (const incoming of [
      request(undefined),
      request("http://[bad"),
      request(UPLOAD, "PATCH"),
      request(`${FILES}abc`, "POST"),
      request("/other"),
      request(`${FILES}a/b/c`),
      request(`${FILES}a/original`),
      request(`${FILES}a%20b`),
    ])
      expect(endpoint.handle(incoming, response, null)).toBe(false);
  });

  it("downloads an original with a range and as a download", async () => {
    const { endpoint, attachments } = setup();
    const response = await exchange(
      endpoint,
      request(`${FILES}abc?download=1`, "GET", { range: "bytes=0-3" }),
    );

    expect(response.status).toBe(200);
    expect(response.text()).toBe("payload");
    expect(attachments.open).toHaveBeenCalledWith(activeUser, {
      attachmentId: "abc",
      variant: "original",
      range: { start: 0, end: 3 },
    });
  });

  it("downloads a thumbnail", async () => {
    const { endpoint, attachments } = setup();

    await exchange(endpoint, request(`${FILES}abc/thumbnail`));

    expect(attachments.open).toHaveBeenCalledWith(
      activeUser,
      expect.objectContaining({ variant: "thumbnail", range: null }),
    );
  });
});

describe("PicaMobileAttachmentFiles uploads", () => {
  it("uploads a file with the query values", async () => {
    const { endpoint, attachments } = setup();
    const response = await exchange(
      endpoint,
      request(`${UPLOAD}?conversationId=c&name=n.txt`, "POST", {
        "content-type": "text/plain",
        "content-length": "7",
      }),
    );

    expect(response.status).toBe(200);
    expect(JSON.parse(response.text())).toEqual({
      ok: true,
      attachment: { id: "uploaded" },
    });
    expect(attachments.upload).toHaveBeenCalledWith(
      activeUser,
      { conversationId: "c", name: "n.txt", mimeType: "text/plain" },
      expect.anything(),
    );
  });

  it("uploads with empty defaults when the query is missing", async () => {
    const { endpoint, attachments } = setup();

    await exchange(endpoint, request(UPLOAD, "POST"));

    expect(attachments.upload).toHaveBeenCalledWith(
      activeUser,
      { conversationId: "", name: "", mimeType: "" },
      expect.anything(),
    );
  });

  it("uploads a thumbnail, with and without an attachment ID", async () => {
    const { endpoint, attachments } = setup();

    await exchange(endpoint, request(`${UPLOAD}?attachmentId=a`, "PUT"));
    await exchange(endpoint, request(UPLOAD, "PUT"));

    expect(attachments.uploadThumbnail).toHaveBeenNthCalledWith(
      1,
      activeUser,
      { attachmentId: "a", mimeType: "" },
      expect.anything(),
    );
    expect(attachments.uploadThumbnail).toHaveBeenNthCalledWith(
      2,
      activeUser,
      { attachmentId: "", mimeType: "" },
      expect.anything(),
    );
  });

  it("discards an unsent file", async () => {
    const { endpoint, attachments } = setup();
    const response = await exchange(
      endpoint,
      request(`${UPLOAD}?attachmentId=a`, "DELETE"),
    );

    expect(attachments.discard).toHaveBeenCalledWith(activeUser, "a");
    expect(JSON.parse(response.text())).toEqual({
      ok: true,
      attachment: null,
    });
  });

  it("discards with an empty ID when none is given", async () => {
    const { endpoint, attachments } = setup();

    await exchange(endpoint, request(UPLOAD, "DELETE"));

    expect(attachments.discard).toHaveBeenCalledWith(activeUser, "");
  });
});

describe("PicaMobileAttachmentFiles failures", () => {
  it("answers 401 without a session or for an unusable account", async () => {
    const withoutSession = await exchange(
      setup({ isAuthenticated: false }).endpoint,
      request(`${FILES}abc`),
    );
    const withoutUser = await exchange(
      setup({ user: { ...activeUser, isActive: false } }).endpoint,
      request(`${FILES}abc`),
    );

    expect(withoutSession.status).toBe(401);
    expect(withoutUser.status).toBe(401);
    expect(withoutUser.text()).toContain("accessDenied");
  });

  it("refuses an oversized upload and a thumbnail with 413", async () => {
    const { endpoint } = setup();
    const file = await exchange(
      endpoint,
      request(`${UPLOAD}?conversationId=c`, "POST", {
        "content-length": String(513 * 1024 * 1024),
      }),
    );
    const thumbnail = await exchange(
      endpoint,
      request(`${UPLOAD}?attachmentId=a`, "PUT", {
        "content-length": String(2 * 1024 * 1024),
      }),
    );

    expect(file.status).toBe(413);
    expect(thumbnail.status).toBe(413);
    expect(thumbnail.text()).toContain("too_large");
  });

  it("maps every conversation error code to its status", async () => {
    const codes = {
      forbidden: 403,
      not_found: 404,
      invalid: 400,
      too_large: 413,
      too_long: 400,
      unsupported_format: 415,
    } as const;

    for (const [code, status] of Object.entries(codes)) {
      const { endpoint, attachments } = setup();
      attachments.discard.mockRejectedValue(
        new ConversationError(code as keyof typeof codes),
      );
      const response = await exchange(
        endpoint,
        request(`${UPLOAD}?attachmentId=a`, "DELETE"),
      );

      expect(response.status).toBe(status);
    }
  });
});

describe("PicaMobileAttachmentFiles transfers", () => {
  it("answers 500 for an unexpected failure before the headers", async () => {
    const { endpoint, attachments } = setup();
    attachments.discard.mockRejectedValue(new Error("down"));

    const response = await exchange(
      endpoint,
      request(`${UPLOAD}?attachmentId=a`, "DELETE"),
    );

    expect(response.status).toBe(500);
    expect(response.text()).toContain("general");
  });

  it("destroys the response when a conversation error follows the headers", async () => {
    const { endpoint, attachments } = setup();
    const stream = new PassThrough();
    attachments.open.mockResolvedValue({ ...opened, stream });
    const response = createResponse();

    endpoint.handle(
      request(`${FILES}abc`),
      stub<ServerResponse>(response),
      null,
    );
    await vi.waitFor(() => expect(response.headersSent).toBe(true));
    stream.destroy(new ConversationError("not_found"));
    await closed(response);

    expect(response.destroyed).toBe(true);
  });

  it("limits the transfers of one account and frees their places", async () => {
    const { endpoint, attachments } = setup();
    const gates: PassThrough[] = [];
    attachments.open.mockImplementation(async (): Promise<unknown> => {
      const stream = new PassThrough();
      gates.push(stream);
      return { ...opened, stream };
    });
    const running: FakeResponse[] = [];

    for (let count = 0; count < 4; count += 1) {
      const response = createResponse();
      endpoint.handle(
        request(`${FILES}m-${count}`),
        stub<ServerResponse>(response),
        null,
      );
      running.push(response);
    }
    await vi.waitFor(() => expect(gates).toHaveLength(4));

    const refused = await exchange(endpoint, request(`${FILES}m-9`));
    expect(refused.status).toBe(429);

    gates[0]?.end();
    await closed(running[0]);

    const again = createResponse();
    endpoint.handle(request(`${FILES}m-5`), stub<ServerResponse>(again), null);
    await vi.waitFor(() => expect(gates).toHaveLength(5));
    for (const gate of gates) gate.end();
    await once(again, "close");
  });
});
