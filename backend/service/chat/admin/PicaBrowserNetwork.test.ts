import { EventEmitter } from "node:events";

import { beforeEach, expect, it, vi } from "vitest";

import type * as BrowserNetwork from "./PicaBrowserNetwork";

const network = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
}));

vi.mock("node:dns/promises", () => ({ lookup: network.lookup }));
vi.mock("node:https", () => ({ request: network.request }));
vi.mock("node:os", () => ({
  hostname: () => "Pages-Host",
  networkInterfaces: () => ({
    eth0: [
      { family: "IPv4", address: "192.0.2.77" },
      { family: "IPv6", address: "fe80::1" },
    ],
    lo: undefined,
  }),
}));

async function load(): Promise<typeof BrowserNetwork> {
  vi.resetModules();
  return import("./PicaBrowserNetwork");
}

type ResponseHandler = (response: FakeResponse) => void;

class FakeResponse extends EventEmitter {
  public statusCode: number | undefined = 200;
  public headers: Record<string, string> = {};
  public readonly destroy = vi.fn((error?: Error) => {
    if (error) this.emit("error", error);
  });
}

class FakeRequest extends EventEmitter {
  public readonly end = vi.fn();
  public readonly destroy = vi.fn((error?: Error) => {
    this.emit("error", error);
  });
}

function answer(...addresses: string[]): void {
  network.lookup.mockResolvedValue(
    addresses.map((address) => ({ address, family: 4 })),
  );
}

function connect(): { response: FakeResponse; connection: FakeRequest } {
  const response = new FakeResponse();
  const connection = new FakeRequest();
  network.request.mockImplementation(
    (url: URL, options: unknown, handler: ResponseHandler) => {
      void url;
      void options;
      queueMicrotask(() => handler(response));
      return connection;
    },
  );
  return { response, connection };
}

async function read(
  signal = new AbortController().signal,
): ReturnType<typeof BrowserNetwork.readPublicPage> {
  const { readPublicPage } = await load();
  return readPublicPage({ url: new URL("https://example.com/a"), signal });
}

beforeEach(() => {
  answer("93.184.216.34");
});

it("accepts a public https address", async () => {
  const { publicBrowserUrl } = await load();

  expect(publicBrowserUrl("https://example.com/a").href).toBe(
    "https://example.com/a",
  );
});

it("denies local, credentialed, literal and non-https targets", async () => {
  const { publicBrowserUrl } = await load();

  for (const input of [
    "http://example.com/",
    "https://example.com:8443/",
    "https://user@example.com/",
    "https://:pw@example.com/",
    "https://93.184.216.34/",
    "https://[::1]/",
    "https://intranet/",
    "https://app.localhost/",
    "https://app.internal/",
    "https://PAGES-HOST/",
  ])
    expect(() => publicBrowserUrl(input), input).toThrow("URL_DENIED");
  expect(() => publicBrowserUrl("not a url")).toThrow();
});

it("returns the first public answer", async () => {
  const { resolvePublicAddress } = await load();
  answer("93.184.216.34", "93.184.216.35");

  await expect(resolvePublicAddress("example.com")).resolves.toBe(
    "93.184.216.34",
  );
});

it("denies empty, private and interface answers", async () => {
  const { resolvePublicAddress } = await load();

  for (const addresses of [
    [],
    ["10.0.0.5"],
    ["93.184.216.34", "127.0.0.1"],
    ["192.0.2.77"],
  ]) {
    answer(...addresses);
    await expect(resolvePublicAddress("example.com")).rejects.toMatchObject({
      message: "URL_DENIED",
    });
  }
});

it("protects the addresses of observed Pages origins", async () => {
  const { protectPagesOrigin, publicBrowserUrl, resolvePublicAddress } =
    await load();
  protectPagesOrigin("https://pages.example.org");
  protectPagesOrigin("http://198.19.0.9");
  protectPagesOrigin("http://198.51.100.9");
  protectPagesOrigin("http://pages.localhost");
  protectPagesOrigin("http://printer.local");
  network.lookup.mockImplementation(async (host: string) => [
    {
      address: host === "pages.example.org" ? "93.184.216.99" : "93.184.216.1",
    },
  ]);

  await expect(resolvePublicAddress("example.com")).resolves.toBe(
    "93.184.216.1",
  );
  expect(network.lookup).not.toHaveBeenCalledWith(
    "pages.localhost",
    expect.anything(),
  );
  expect(network.lookup).not.toHaveBeenCalledWith(
    "printer.local",
    expect.anything(),
  );
  network.lookup.mockResolvedValue([{ address: "93.184.216.99" }]);
  await expect(resolvePublicAddress("other.com")).rejects.toMatchObject({
    message: "URL_DENIED",
  });
  expect(() => publicBrowserUrl("https://pages.example.org/")).toThrow(
    "URL_DENIED",
  );
});

it("protects a literal address of a Pages origin", async () => {
  const { protectPagesOrigin, resolvePublicAddress } = await load();
  protectPagesOrigin("http://93.184.216.50");
  answer("93.184.216.50");

  await expect(resolvePublicAddress("example.com")).rejects.toMatchObject({
    message: "URL_DENIED",
  });
});

it("reads a page pinned to the resolved address", async () => {
  const { response } = connect();
  response.headers = { "content-type": "text/html" };
  const pending = read();
  await vi.waitFor(() => expect(network.request).toHaveBeenCalled());
  response.emit("data", Buffer.from("ab"));
  response.emit("data", Buffer.from("cd"));
  response.emit("end");

  await expect(pending).resolves.toEqual({
    body: Buffer.from("abcd"),
    contentType: "text/html",
    status: 200,
  });
  const options = network.request.mock.calls[0][1] as { hostname: string };
  expect(options.hostname).toBe("93.184.216.34");
});

it("defaults the content type and status", async () => {
  const { response } = connect();
  response.statusCode = undefined;
  const pending = read();
  await vi.waitFor(() => expect(network.request).toHaveBeenCalled());
  response.emit("end");

  await expect(pending).resolves.toMatchObject({
    contentType: "text/plain",
    status: 502,
  });
});

it("refuses redirects", async () => {
  const { response } = connect();
  response.statusCode = 302;

  await expect(read()).rejects.toMatchObject({ message: "REDIRECT_DENIED" });
  expect(response.destroy).toHaveBeenCalled();
});

it("refuses bodies above one megabyte", async () => {
  const { response } = connect();
  const pending = read();
  await vi.waitFor(() => expect(network.request).toHaveBeenCalled());
  response.emit("data", Buffer.alloc(1_000_001));

  await expect(pending).rejects.toMatchObject({ message: "RESULT_TOO_LARGE" });
});

it("destroys the connection on timeout", async () => {
  const { connection } = connect();
  const pending = read();
  await vi.waitFor(() => expect(network.request).toHaveBeenCalled());
  connection.emit("timeout");

  await expect(pending).rejects.toMatchObject({ message: "BROWSER_TIMEOUT" });
});

it("stops when the signal aborted during resolution", async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(read(controller.signal)).rejects.toThrow();
  expect(network.request).not.toHaveBeenCalled();
});

it("ignores new origins beyond the cap of known hosts", async () => {
  const { protectPagesOrigin, publicBrowserUrl } = await load();

  for (let index = 0; index < 120; index += 1)
    protectPagesOrigin(`https://h${index}.example.net`);

  expect(() => publicBrowserUrl("https://h0.example.net/")).toThrow(
    "URL_DENIED",
  );
  expect(publicBrowserUrl("https://h119.example.net/").hostname).toBe(
    "h119.example.net",
  );
});
