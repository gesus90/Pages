import { createServer } from "node:http";
import { promisify } from "node:util";
import { brotliCompress, deflate, gzip } from "node:zlib";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { PicaBrowserTransport } from "./PicaBrowserTransport";

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PicaBrowserUpstreamRequest } from "./PicaBrowserTransport";

const secureRequests = vi.hoisted(() => ({ servernames: [] as unknown[] }));

vi.mock("node:https", async () => {
  const http = await import("node:http");
  return {
    Agent: http.Agent,
    request: (
      options: Record<string, unknown>,
      callback: (response: unknown) => void,
    ) => {
      secureRequests.servernames.push(options.servername);
      return http.request(options, (response) => {
        Object.defineProperty(response, "statusCode", { value: undefined });
        callback(response);
      });
    },
  };
});

const gzipAsync = promisify(gzip);
const deflateAsync = promisify(deflate);
const brotliAsync = promisify(brotliCompress);

let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? "";
    void (async () => {
      if (url === "/echo") {
        response.setHeader("x-seen", JSON.stringify(request.headers));
        response.setHeader("x-undefined", "kept");
        response.end("hello");
        return;
      }
      if (url === "/gzip") {
        response.setHeader("content-encoding", "gzip");
        response.end(await gzipAsync("zipped"));
        return;
      }
      if (url === "/deflate") {
        response.setHeader("content-encoding", "deflate");
        response.end(await deflateAsync("deflated"));
        return;
      }
      if (url === "/br") {
        response.setHeader("content-encoding", "br");
        response.end(await brotliAsync("brotli"));
        return;
      }
      if (url === "/other") {
        response.setHeader("content-encoding", "identity");
        response.end("plain");
        return;
      }
      if (url === "/big") {
        response.end("x".repeat(5000));
        return;
      }
      if (url === "/bomb") {
        response.setHeader("content-encoding", "gzip");
        response.end(await gzipAsync("y".repeat(100_000)));
        return;
      }
      if (url === "/slow") return;
      response.end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.close();
  server.closeAllConnections();
});

function requestOf(
  path: string,
  overrides: Partial<PicaBrowserUpstreamRequest> = {},
): PicaBrowserUpstreamRequest {
  return {
    target: {
      url: new URL(`http://example.test:${port}${path}`),
      kind: "public",
      address: "127.0.0.1",
    },
    method: "GET",
    headers: {},
    cookie: "",
    body: null,
    signal: new AbortController().signal,
    ...overrides,
  };
}

const limits = { responseBytes: 4000, requestMilliseconds: 300 };

it("sends the request with own headers and returns the answer", async () => {
  const transport = new PicaBrowserTransport(limits);
  const answer = await transport.send(
    requestOf("/echo", {
      method: "POST",
      headers: { "X-Page": "1", Cookie: "stolen", Host: "evil" },
      cookie: "a=b",
      body: Buffer.from("body"),
    }),
  );
  const seen = JSON.parse(String(answer.headers["x-seen"])) as Record<
    string,
    string
  >;
  expect(answer.status).toBe(200);
  expect(answer.body.toString()).toBe("hello");
  expect(seen["x-page"]).toBe("1");
  expect(seen.cookie).toBe("a=b");
  expect(seen.host).toBe(`example.test:${port}`);
  expect(seen["content-length"]).toBe("4");
  expect(answer.headers["content-length"]).toBeUndefined();
  transport.close();
});

it("decodes compressed answers", async () => {
  const transport = new PicaBrowserTransport(limits);
  expect((await transport.send(requestOf("/gzip"))).body.toString()).toBe(
    "zipped",
  );
  expect((await transport.send(requestOf("/deflate"))).body.toString()).toBe(
    "deflated",
  );
  expect((await transport.send(requestOf("/br"))).body.toString()).toBe(
    "brotli",
  );
  expect((await transport.send(requestOf("/other"))).body.toString()).toBe(
    "plain",
  );
  transport.close();
});

it("bounds size and time", async () => {
  const transport = new PicaBrowserTransport(limits);
  await expect(transport.send(requestOf("/big"))).rejects.toThrow(
    "RESULT_TOO_LARGE",
  );
  await expect(transport.send(requestOf("/bomb"))).rejects.toThrow();
  await expect(transport.send(requestOf("/slow"))).rejects.toThrow();
  transport.close();
});

it("fails when the connection fails", async () => {
  const transport = new PicaBrowserTransport(limits);
  const closed = requestOf("/echo");
  const url = new URL(`http://example.test:1/echo`);
  await expect(
    transport.send({ ...closed, target: { ...closed.target, url } }),
  ).rejects.toThrow();
  transport.close();
});

it("uses the secure client with the host name of the target", async () => {
  const transport = new PicaBrowserTransport(limits);
  const plain = requestOf("/echo");
  const answer = await transport.send({
    ...plain,
    target: {
      ...plain.target,
      url: new URL(`https://example.test:${port}/echo`),
    },
  });
  expect(answer.status).toBe(502);
  expect(secureRequests.servernames).toEqual(["example.test"]);
  transport.close();
});

it("uses the default port of a target without a port", async () => {
  const transport = new PicaBrowserTransport(limits);
  const plain = requestOf("/echo", { signal: AbortSignal.abort() });
  for (const address of [
    "http://example.test/echo",
    "https://example.test/echo",
  ])
    await expect(
      transport.send({
        ...plain,
        target: { ...plain.target, url: new URL(address) },
      }),
    ).rejects.toThrow();
  transport.close();
});
