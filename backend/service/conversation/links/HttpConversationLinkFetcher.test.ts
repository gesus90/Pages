import { EventEmitter, once } from "node:events";
import * as http from "node:http";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  HttpConversationLinkFetcher,
  isPublicAddress,
} from "./HttpConversationLinkFetcher";
import * as previewHtml from "./ConversationLinkPreviewHtml";

import type { AddressInfo } from "node:net";
import type * as HttpModule from "node:http";
import type * as PreviewModule from "./ConversationLinkPreviewHtml";
import type {
  ConversationLinkAddress,
  ConversationLinkRequest,
  ConversationLinkResponse,
} from "./HttpConversationLinkFetcher";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(() =>
    Promise.resolve([
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 },
    ]),
  ),
}));
vi.mock("node:http", async (importOriginal) => {
  const original = await importOriginal<typeof HttpModule>();
  return { ...original, request: vi.fn(original.request) };
});
vi.mock("node:https", async () => {
  const original = await import("node:http");
  return {
    request: vi.fn(
      (
        url: URL,
        options: http.RequestOptions,
        callback: (response: IncomingMessage) => void,
      ) => {
        const plain = new URL(url);
        plain.protocol = "http:";
        return original.request(plain, options, callback);
      },
    ),
  };
});
vi.mock("./ConversationLinkPreviewHtml", async (importOriginal) => {
  const original = await importOriginal<typeof PreviewModule>();
  return { readLinkPreview: vi.fn(original.readLinkPreview) };
});

const PUBLIC_ADDRESS: ConversationLinkAddress = {
  address: "93.184.216.34",
  family: 4,
};

function reply(
  overrides: Partial<ConversationLinkResponse> = {},
): ConversationLinkResponse {
  return {
    status: 200,
    contentType: "text/html; charset=utf-8",
    location: null,
    body: new TextEncoder().encode("<title>Hello</title>"),
    isTruncated: false,
    ...overrides,
  };
}

function fetcherFor(
  respond: (
    input: ConversationLinkRequest,
  ) => Promise<ConversationLinkResponse>,
  extra: ConstructorParameters<typeof HttpConversationLinkFetcher>[0] = {},
): {
  fetcher: HttpConversationLinkFetcher;
  request: ReturnType<typeof vi.fn<typeof respond>>;
} {
  const request = vi.fn(respond);
  const fetcher = new HttpConversationLinkFetcher({
    lookup: () => Promise.resolve([PUBLIC_ADDRESS]),
    request,
    ...extra,
  });
  return { fetcher, request };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("judges addresses of the public internet", () => {
  for (const address of [
    "8.8.8.8",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
  ])
    expect(isPublicAddress(address), address).toBe(true);
  for (const address of [
    "127.0.0.1",
    "10.1.1.1",
    "192.168.0.1",
    "169.254.1.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1%eth0",
    "fc00::1",
    "ff02::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1",
    "not an address",
    "",
  ])
    expect(isPublicAddress(address), address).toBe(false);
  expect(isPublicAddress("2606:4700:4700:0:0:0:0:1111")).toBe(true);
  expect(isPublicAddress("1:2:3:4:5:6:7:8")).toBe(true);
});

it("reads the preview of an html page with its charset", async () => {
  const body = new TextEncoder().encode("<title>Grüße</title>");
  const { fetcher, request } = fetcherFor(() =>
    Promise.resolve(reply({ body })),
  );
  expect(await fetcher.fetch("https://example.org/page")).toEqual({
    title: "Grüße",
    description: "",
    imageUrl: null,
  });
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    address: "93.184.216.34",
    family: 4,
    maximumBytes: 1_000_000,
  });
});

it("decodes by the header charset, quoted or unknown", async () => {
  const latin = Uint8Array.from([
    0x3c, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3e, 0xe4, 0x3c, 0x2f, 0x74, 0x69,
    0x74, 0x6c, 0x65, 0x3e,
  ]);
  const quoted = fetcherFor(() =>
    Promise.resolve(
      reply({ body: latin, contentType: 'text/html; charset="iso-8859-1"' }),
    ),
  );
  expect((await quoted.fetcher.fetch("http://example.org/"))?.title).toBe("ä");
  const unknown = fetcherFor(() =>
    Promise.resolve(reply({ contentType: "text/html; charset=nonsense-9" })),
  );
  expect((await unknown.fetcher.fetch("http://example.org/"))?.title).toBe(
    "Hello",
  );
  const none = fetcherFor(() =>
    Promise.resolve(reply({ contentType: "TEXT/HTML" })),
  );
  expect((await none.fetcher.fetch("http://example.org/"))?.title).toBe(
    "Hello",
  );
});

it("refuses addresses that are no plain http(s) url", async () => {
  const { fetcher, request } = fetcherFor(() => Promise.resolve(reply()));
  for (const url of [
    "ftp://example.org/",
    "https://user:pw@example.org/",
    "https://:pw@example.org/",
    "nonsense",
  ])
    expect(await fetcher.fetch(url), url).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("follows redirects up to three times", async () => {
  const redirect = reply({ status: 302, location: "/next", contentType: "" });
  const hops: string[] = [];
  const { fetcher } = fetcherFor((input) => {
    hops.push(input.url.href);
    return Promise.resolve(hops.length < 3 ? redirect : reply());
  });
  expect((await fetcher.fetch("https://example.org/start"))?.title).toBe(
    "Hello",
  );
  expect(hops).toEqual([
    "https://example.org/start",
    "https://example.org/next",
    "https://example.org/next",
  ]);
  const endless = fetcherFor(() => Promise.resolve(redirect));
  expect(await endless.fetcher.fetch("https://example.org/")).toBeNull();
  expect(endless.request).toHaveBeenCalledTimes(4);
});

it("gives up on redirects without a usable target", async () => {
  const missing = fetcherFor(() =>
    Promise.resolve(reply({ status: 301, location: null })),
  );
  expect(await missing.fetcher.fetch("https://example.org/")).toBeNull();
  const foreign = fetcherFor(() =>
    Promise.resolve(reply({ status: 307, location: "ftp://example.org/" })),
  );
  expect(await foreign.fetcher.fetch("https://example.org/")).toBeNull();
});

const ADDRESSES_BY_HOST: ReadonlyMap<
  string,
  readonly ConversationLinkAddress[]
> = new Map([
  ["mixed.test", [PUBLIC_ADDRESS, { address: "10.0.0.1", family: 4 }]],
  ["empty.test", []],
]);

it("checks every address of every hop and resolves host names", async () => {
  const lookup = vi.fn((host: string) =>
    Promise.resolve(ADDRESSES_BY_HOST.get(host) ?? [PUBLIC_ADDRESS]),
  );
  const { fetcher, request } = fetcherFor(() => Promise.resolve(reply()), {
    lookup,
  });
  expect(await fetcher.fetch("https://mixed.test/")).toBeNull();
  expect(await fetcher.fetch("https://empty.test/")).toBeNull();
  expect(await fetcher.fetch("https://127.0.0.1/")).toBeNull();
  expect(await fetcher.fetch("https://[::1]/")).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(await fetcher.fetch("https://good.test/")).not.toBeNull();
  expect(await fetcher.fetch("https://8.8.8.8/")).not.toBeNull();
  expect(await fetcher.fetch("https://[2606:4700:4700::1111]/")).not.toBeNull();
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({
    address: "2606:4700:4700::1111",
    family: 6,
  });
});

it("treats other statuses and other media types as no answer", async () => {
  const missing = fetcherFor(() => Promise.resolve(reply({ status: 404 })));
  expect(await missing.fetcher.fetch("https://example.org/")).toBeNull();
  const image = fetcherFor(() =>
    Promise.resolve(reply({ contentType: "image/png" })),
  );
  expect(await image.fetcher.fetch("https://example.org/")).toBeNull();
});

it("returns null when the time limit passes", async () => {
  const { fetcher } = fetcherFor(
    () => new Promise<ConversationLinkResponse>(() => undefined),
    { timeoutMilliseconds: 5 },
  );
  expect(await fetcher.fetch("https://example.org/")).toBeNull();
  const slowLookup = fetcherFor(() => Promise.resolve(reply()), {
    timeoutMilliseconds: 5,
    lookup: () =>
      new Promise<readonly ConversationLinkAddress[]>(() => undefined),
  });
  expect(await slowLookup.fetcher.fetch("https://example.org/")).toBeNull();
  expect(logCaughtError).not.toHaveBeenCalled();
});

it("rejects at once when the limit passed before the request started", async () => {
  vi.useFakeTimers();
  const { fetcher, request } = fetcherFor(() => Promise.resolve(reply()), {
    timeoutMilliseconds: 10,
    isPublicAddress: () => {
      vi.advanceTimersByTime(10);
      return true;
    },
  });
  expect(await fetcher.fetch("https://8.8.8.8/")).toBeNull();
  expect(request).toHaveBeenCalledOnce();
  expect(logCaughtError).not.toHaveBeenCalled();
});

it("logs only failures that are defects of this server", async () => {
  const failWith = async (error: unknown): Promise<void> => {
    const { fetcher } = fetcherFor(() =>
      Promise.reject(error instanceof Error ? error : new Error(String(error))),
    );
    expect(await fetcher.fetch("https://example.org/")).toBeNull();
  };
  for (const code of [
    "ECONNREFUSED",
    "HPE_INVALID",
    "ERR_TLS_CERT",
    "ERR_SSL_X",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "BAD_SIGNATURE",
  ])
    await failWith(Object.assign(new Error("remote"), { code }));
  expect(logCaughtError).not.toHaveBeenCalled();
  await failWith(new Error("plain"));
  await failWith(Object.assign(new Error("own"), { code: "ERR_INVALID_ARG" }));
  await failWith(Object.assign(new Error("number"), { code: 7 }));
  expect(logCaughtError).toHaveBeenCalledTimes(3);
  const thrown = fetcherFor(() => Promise.reject(new Error("text")));
  expect(await thrown.fetcher.fetch("https://example.org/")).toBeNull();
  expect(logCaughtError).toHaveBeenCalledTimes(4);
});

it("logs a failure while reading the preview", async () => {
  vi.mocked(previewHtml.readLinkPreview).mockImplementationOnce(() => {
    throw new Error("broken");
  });
  const { fetcher } = fetcherFor(() => Promise.resolve(reply()));
  expect(await fetcher.fetch("https://example.org/")).toBeNull();
  expect(logCaughtError).toHaveBeenCalledOnce();
});

it("fetches complete images only", async () => {
  const bytes = Uint8Array.from([1, 2, 3]);
  const image = (
    overrides: Partial<ConversationLinkResponse>,
  ): HttpConversationLinkFetcher =>
    fetcherFor(
      () =>
        Promise.resolve(
          reply({ contentType: "image/png; x=y", body: bytes, ...overrides }),
        ),
      { maximumBytes: 4 },
    ).fetcher;
  expect(await image({}).fetchImage("https://example.org/a.png")).toEqual({
    bytes,
    mimeType: "image/png",
  });
  expect(
    await image({ isTruncated: true }).fetchImage("https://example.org/a.png"),
  ).toBeNull();
  expect(
    await image({ body: new Uint8Array(5) }).fetchImage(
      "https://example.org/a.png",
    ),
  ).toBeNull();
  expect(
    await image({ contentType: "text/html" }).fetchImage(
      "https://example.org/a.png",
    ),
  ).toBeNull();
  expect(await image({}).fetchImage("nonsense")).toBeNull();
});

type Handler = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
) => void;

async function serve(
  handler: Handler,
): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://example.test:${String(port)}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

it("uses the system defaults against a real server", async () => {
  const seen: Array<string | undefined> = [];
  const server = await serve((request, response) => {
    seen.push(request.headers["user-agent"], request.headers.host);
    if (request.url === "/plain") {
      response.writeHead(200);
      response.end("<title>No type</title>");
    } else if (request.url === "/redirect") {
      response.writeHead(302, { Location: "/page" });
      response.end();
    } else if (request.url === "/big") {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<title>Big</title>" + "x".repeat(5000));
    } else {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<title>Real</title>");
    }
  });
  try {
    const fetcher = new HttpConversationLinkFetcher({
      isPublicAddress: () => true,
      maximumBytes: 4000,
    });
    expect((await fetcher.fetch(`${server.origin}/page`))?.title).toBe("Real");
    expect((await fetcher.fetch(`${server.origin}/redirect`))?.title).toBe(
      "Real",
    );
    expect(await fetcher.fetch(`${server.origin}/plain`)).toBeNull();
    expect((await fetcher.fetch(`${server.origin}/big`))?.title).toBe("Big");
    expect(await fetcher.fetchImage(`${server.origin}/page`)).toBeNull();
    expect(seen[0]).toBe("Pages-LinkPreview/1.0");
    expect(seen[1]).toBe(server.origin.replace("http://", ""));
    const secure = new HttpConversationLinkFetcher({
      isPublicAddress: () => true,
    });
    expect(
      (await secure.fetch(server.origin.replace("http:", "https:") + "/page"))
        ?.title,
    ).toBe("Real");
  } finally {
    await server.close();
  }
});

it("refuses private addresses by default", async () => {
  expect(
    await new HttpConversationLinkFetcher().fetch("http://127.0.0.1:9/"),
  ).toBeNull();
  expect(
    await new HttpConversationLinkFetcher().fetch("http://localhost:9/"),
  ).toBeNull();
});

function answerNextRequestWith(response: IncomingMessage): void {
  vi.mocked(http.request).mockImplementationOnce(((
    url: URL,
    options: http.RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) =>
    Object.assign(new EventEmitter(), {
      end: () => {
        callback(response);
      },
    })) as unknown as typeof http.request);
}

function lookupOfLastRequest(): http.RequestOptions["lookup"] {
  const options = vi.mocked(http.request).mock.calls.at(-1)?.[1];
  return typeof options === "object" ? options.lookup : undefined;
}

it("pins every connection lookup to the checked address", async () => {
  const server = await serve((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<title>x</title>");
  });
  try {
    await new HttpConversationLinkFetcher({
      isPublicAddress: () => true,
    }).fetch(`${server.origin}/`);
  } finally {
    await server.close();
  }
  const lookup = lookupOfLastRequest();
  const single = vi.fn();
  const all = vi.fn();
  lookup?.("example.test", { all: false }, single);
  lookup?.("example.test", { all: true }, all);
  expect(single).toHaveBeenCalledWith(null, "127.0.0.1", 4);
  expect(all).toHaveBeenCalledWith(null, [{ address: "127.0.0.1", family: 4 }]);
});

it("copes with a response without status line data and with text chunks", async () => {
  const response = new IncomingMessage(new Socket());
  response.headers["content-type"] = "text/html";
  answerNextRequestWith(response);
  const fetcher = new HttpConversationLinkFetcher({
    lookup: () => Promise.resolve([PUBLIC_ADDRESS]),
    isPublicAddress: () => true,
  });
  expect(await fetcher.fetch("http://example.test/")).toBeNull();
});

it("skips text chunks of a body", async () => {
  const response = new IncomingMessage(new Socket());
  response.statusCode = 200;
  response.headers["content-type"] = "text/html";
  response.setEncoding("utf8");
  response.push("<title>text</title>");
  response.push(Buffer.from("<title>bytes</title>"));
  response.push(null);
  answerNextRequestWith(response);
  const fetcher = new HttpConversationLinkFetcher({
    lookup: () => Promise.resolve([PUBLIC_ADDRESS]),
    isPublicAddress: () => true,
  });
  expect(await fetcher.fetch("http://example.test/")).toBeNull();
});
