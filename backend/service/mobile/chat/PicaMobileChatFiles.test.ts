import { PassThrough, Readable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { PICA_MOBILE_CHAT_ATTACHMENTS_PATH } from "@/definition/PicaMobile";

import {
  authenticatePicaMobileBearer,
  PicaMobileChatFiles,
  readPicaMobileFileOrigin,
} from "./PicaMobileChatFiles";

import type { IncomingMessage, ServerResponse } from "node:http";
import type { PicaMobileAuthenticator } from "../PicaMobileAuthenticator";
import type {
  PicaMobileChatFileOutcome,
  PicaMobileChatProvider,
} from "./PicaMobileChatProvider";

const logCaughtError = vi.hoisted(() => vi.fn());
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const BASE = PICA_MOBILE_CHAT_ATTACHMENTS_PATH;

function request(
  method: string,
  url: string,
  headers: Record<string, string> = { authorization: "Bearer tok" },
): IncomingMessage {
  return stub<IncomingMessage>({
    method,
    url,
    headers,
    socket: { remoteAddress: "10.0.0.1" },
  });
}

interface ResponseDouble {
  readonly response: ServerResponse;
  readonly writeHead: ReturnType<typeof vi.fn>;
  readonly end: ReturnType<typeof vi.fn>;
  readonly destroy: ReturnType<typeof vi.fn>;
  readonly done: Promise<void>;
}

function responseDouble(headersSent = false): ResponseDouble {
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const writeHead = vi.fn();
  const end = vi.fn(() => finish());
  const destroy = vi.fn(() => finish());
  return {
    response: stub<ServerResponse>({ writeHead, end, destroy, headersSent }),
    writeHead,
    end,
    destroy,
    done,
  };
}

interface ChatDouble {
  readonly upload: Mock<PicaMobileChatProvider["upload"]>;
  readonly download: Mock<PicaMobileChatProvider["download"]>;
  readonly discard: Mock<PicaMobileChatProvider["discard"]>;
}

function setup(
  outcome: PicaMobileChatFileOutcome = { kind: "discarded" },
  authenticated = true,
): {
  files: PicaMobileChatFiles;
  chat: ChatDouble;
  authenticate: ReturnType<typeof vi.fn>;
} {
  const authenticate = vi.fn(async () =>
    authenticated ? { ok: true, user: { id: "u1" } } : { ok: false },
  );
  const chat: ChatDouble = {
    upload: vi.fn<PicaMobileChatProvider["upload"]>(async () => outcome),
    download: vi.fn<PicaMobileChatProvider["download"]>(async () => outcome),
    discard: vi.fn<PicaMobileChatProvider["discard"]>(async () => outcome),
  };
  return {
    files: new PicaMobileChatFiles({
      authenticator: stub<PicaMobileAuthenticator>({ authenticate }),
      chat: stub<PicaMobileChatProvider>(chat),
    }),
    chat,
    authenticate,
  };
}

function body(double: ResponseDouble): Record<string, unknown> {
  return JSON.parse(String(double.end.mock.calls[0]?.[0])) as Record<
    string,
    unknown
  >;
}

describe("readPicaMobileFileOrigin", () => {
  it("shortens the user agent and tolerates none", () => {
    expect(
      readPicaMobileFileOrigin(
        request("GET", "/", { "user-agent": "a".repeat(300) }),
        "1.2.3.4",
      ),
    ).toEqual({ clientAddress: "1.2.3.4", userAgent: "a".repeat(200) });
    expect(readPicaMobileFileOrigin(request("GET", "/", {}), null)).toEqual({
      clientAddress: null,
      userAgent: null,
    });
  });
});

describe("authenticatePicaMobileBearer", () => {
  const origin = { clientAddress: null, userAgent: null };

  it("accepts a valid token", async () => {
    const { authenticate } = setup();
    await expect(
      authenticatePicaMobileBearer(
        stub<PicaMobileAuthenticator>({ authenticate }),
        request("GET", "/"),
        origin,
      ),
    ).resolves.toEqual({ userId: "u1", sessionToken: "tok" });
  });

  it("refuses a missing, malformed or rejected token", async () => {
    const { authenticate } = setup(undefined, false);
    const authenticator = stub<PicaMobileAuthenticator>({ authenticate });
    const rejected: Record<string, string>[] = [
      {},
      { authorization: "Basic x" },
    ];
    for (const headers of rejected) {
      await expect(
        authenticatePicaMobileBearer(
          authenticator,
          request("GET", "/", headers),
          origin,
        ),
      ).resolves.toBeNull();
    }
    expect(authenticate).not.toHaveBeenCalled();
    await expect(
      authenticatePicaMobileBearer(authenticator, request("GET", "/"), origin),
    ).resolves.toBeNull();
  });
});

describe("PicaMobileChatFiles.handle routing", () => {
  it("ignores foreign addresses and methods", () => {
    const { files } = setup();
    const double = responseDouble();
    for (const [method, url] of [
      ["PUT", "/other"],
      ["GET", BASE],
      ["POST", `${BASE}/a`],
      ["GET", `${BASE}/`],
      ["GET", `${BASE}/a/b`],
      ["GET", "http://["],
    ] as const) {
      expect(files.handle(request(method, url), double.response)).toBe(false);
    }
    expect(
      files.handle(
        stub<IncomingMessage>({ method: "GET", headers: {}, socket: {} }),
        double.response,
      ),
    ).toBe(false);
  });
});

describe("PicaMobileChatFiles.handle transfers", () => {
  it("uploads with the session, name and content length", async () => {
    const { files, chat } = setup({
      kind: "stored",
      attachment: stub({ id: "a" }),
    });
    const double = responseDouble();
    const incoming = request("PUT", `${BASE}?session=s1&name=f.txt`, {
      authorization: "Bearer tok",
      "content-length": "12",
    });
    expect(files.handle(incoming, double.response)).toBe(true);
    await double.done;
    expect(chat.upload).toHaveBeenCalledWith(
      { userId: "u1", sessionToken: "tok" },
      {
        sessionId: "s1",
        file: { fileName: "f.txt", contentLength: 12, body: incoming },
      },
    );
    expect(double.writeHead.mock.calls[0]?.[0]).toBe(200);
    expect(body(double)).toEqual({ ok: true, attachment: { id: "a" } });
  });

  it("uploads without session, name or length", async () => {
    const { files, chat } = setup({ kind: "discarded" });
    const double = responseDouble();
    files.handle(
      request("PUT", BASE, { authorization: "Bearer tok" }),
      double.response,
      null,
    );
    await double.done;
    expect(chat.upload.mock.calls[0]?.[1]).toMatchObject({
      sessionId: null,
      file: { fileName: "", contentLength: null },
    });
    expect(body(double)).toEqual({ ok: true });
  });

  it("falls back to no address when the socket has none", async () => {
    const { files, authenticate } = setup({ kind: "discarded" });
    const double = responseDouble();
    files.handle(
      stub<IncomingMessage>({
        method: "DELETE",
        url: `${BASE}/att`,
        headers: { authorization: "Bearer tok" },
        socket: {},
      }),
      double.response,
    );
    await double.done;
    expect(authenticate.mock.calls[0]?.[1]).toEqual({
      clientAddress: null,
      userAgent: null,
    });
  });

  it("discards an attachment", async () => {
    const { files, chat } = setup({ kind: "discarded" });
    const double = responseDouble();
    files.handle(request("DELETE", `${BASE}/att`), double.response);
    await double.done;
    expect(chat.discard).toHaveBeenCalledWith(expect.anything(), "att");
  });

  it("downloads an attachment as a stream", async () => {
    const stream = Readable.from(["data"]);
    const { files, chat } = setup({
      kind: "opened",
      attachment: stub({
        fileName: "f.txt",
        contentType: "text/plain",
        size: 4,
      }),
      stream,
    });
    const sink = new PassThrough();
    const writeHead = vi.fn();
    const response = Object.assign(sink, { writeHead });
    const finished = new Promise<void>((resolve) => sink.on("finish", resolve));
    sink.resume();
    files.handle(request("GET", `${BASE}/att`), stub<ServerResponse>(response));
    await finished;
    expect(chat.download).toHaveBeenCalledWith(expect.anything(), "att");
    expect(writeHead.mock.calls[0]?.[0]).toBe(200);
    expect(writeHead.mock.calls[0]?.[1]).toMatchObject({
      "Content-Length": "4",
    });
  });
});

describe("PicaMobileChatFiles.handle answers", () => {
  it("answers failures with their status", async () => {
    for (const [code, status] of [
      ["fileTooLarge", 413],
      ["attachmentMissing", 404],
      ["other", 400],
    ] as const) {
      const { files } = setup({ kind: "failed", code });
      const double = responseDouble();
      files.handle(request("DELETE", `${BASE}/att`), double.response);
      await double.done;
      expect(double.writeHead.mock.calls[0]?.[0]).toBe(status);
      expect(body(double)).toEqual({ ok: false, error: code });
    }
  });

  it("answers an ended session and a missing token with 401", async () => {
    const ended = setup({ kind: "sessionEnded" });
    const first = responseDouble();
    ended.files.handle(request("DELETE", `${BASE}/att`), first.response);
    await first.done;
    expect(first.writeHead.mock.calls[0]?.[0]).toBe(401);
    const denied = setup(undefined, false);
    const second = responseDouble();
    denied.files.handle(request("DELETE", `${BASE}/att`), second.response);
    await second.done;
    expect(second.writeHead.mock.calls[0]?.[0]).toBe(401);
    expect(denied.chat.discard).not.toHaveBeenCalled();
  });

  it("limits an account to four transfers at once", async () => {
    const { files, chat } = setup();
    const release: (() => void)[] = [];
    chat.discard.mockImplementation(
      () =>
        new Promise((resolve) => {
          release.push(() => resolve({ kind: "discarded" }));
        }),
    );
    const doubles = Array.from({ length: 5 }, () => responseDouble());
    for (const double of doubles) {
      files.handle(request("DELETE", `${BASE}/att`), double.response);
    }
    const fifth = doubles[4];
    await fifth?.done;
    expect(fifth?.writeHead.mock.calls[0]?.[0]).toBe(429);
    release.forEach((resolve) => resolve());
    await Promise.all(doubles.slice(0, 4).map((double) => double.done));
    // A freed place accepts the next transfer; the count of 1 left is kept.
    const again = responseDouble();
    chat.discard.mockImplementation(async () => ({ kind: "discarded" }));
    files.handle(request("DELETE", `${BASE}/att`), again.response);
    await again.done;
    expect(again.writeHead.mock.calls[0]?.[0]).toBe(200);
  });

  it("answers 500 when serving breaks before the headers", async () => {
    const { files, chat } = setup();
    chat.discard.mockRejectedValue(new Error("boom"));
    const double = responseDouble();
    files.handle(request("DELETE", `${BASE}/att`), double.response);
    await double.done;
    expect(logCaughtError).toHaveBeenCalled();
    expect(double.writeHead.mock.calls[0]?.[0]).toBe(500);
  });

  it("destroys the response when serving breaks after the headers", async () => {
    const { files, chat } = setup();
    chat.discard.mockRejectedValue(new Error("boom"));
    const double = responseDouble(true);
    files.handle(request("DELETE", `${BASE}/att`), double.response);
    await double.done;
    expect(double.destroy).toHaveBeenCalled();
  });
});
