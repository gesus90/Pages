import { beforeEach, expect, it, vi } from "vitest";

import { PicaAdminError } from "../admin/PicaAdminContracts";
import {
  browserRequestCookies,
  detectDownload,
  PICA_BROWSER_NETWORK_LIMITS,
  PicaBrowserProxy,
} from "./PicaBrowserProxy";

import type { BrowserContext, Request, Route } from "playwright-core";
import type { PicaBrowserProxyHost } from "./PicaBrowserProxy";
import type {
  PicaBrowserTransport,
  PicaBrowserUpstreamResponse,
} from "./PicaBrowserTransport";

const { requireWriteApproval, resolveBrowserTarget } = vi.hoisted(() => ({
  requireWriteApproval: vi.fn(),
  resolveBrowserTarget: vi.fn(),
}));

vi.mock("./PicaBrowserTargets", () => ({
  requireWriteApproval,
  resolveBrowserTarget,
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface RequestOptions {
  readonly url?: string;
  readonly method?: string;
  readonly isNavigation?: boolean;
  readonly pageUrl?: string | Error;
}

function requestOf(options: RequestOptions = {}): Request {
  const pageUrl = options.pageUrl ?? "https://pages.example/";
  return doubleOf<Request>({
    url: () => options.url ?? "https://example.org/dir/file.bin",
    method: () => options.method ?? "GET",
    isNavigationRequest: () => options.isNavigation ?? false,
    allHeaders: async () => ({ accept: "*/*" }),
    postDataBuffer: () => null,
    frame: () => ({
      page: () => ({
        url: () => {
          if (pageUrl instanceof Error) throw pageUrl;
          return pageUrl;
        },
      }),
    }),
  });
}

function answerOf(
  headers: PicaBrowserUpstreamResponse["headers"] = {},
  overrides: Partial<PicaBrowserUpstreamResponse> = {},
): PicaBrowserUpstreamResponse {
  return { status: 200, headers, body: Buffer.from("data"), ...overrides };
}

it("ignores answers that are not downloads", () => {
  const navigation = requestOf({ isNavigation: true });

  expect(detectDownload(navigation, answerOf({}, { status: 199 }))).toBeNull();
  expect(detectDownload(navigation, answerOf({}, { status: 302 }))).toBeNull();
  expect(detectDownload(navigation, answerOf({}, { status: 204 }))).toBeNull();
  expect(detectDownload(requestOf(), answerOf({ "content-type": "a/b" }))).toBe(
    null,
  );
  for (const type of ["", "text/html", "image/png", "application/json"])
    expect(
      detectDownload(navigation, answerOf({ "content-type": type })),
    ).toBeNull();
});

it("detects attachments and unrenderable navigations", () => {
  const navigation = requestOf({ isNavigation: true });

  expect(
    detectDownload(
      navigation,
      answerOf({
        "content-type": ["application/zip; charset=x"],
        "content-disposition": 'attachment; filename="r p/t.zip"',
      }),
    ),
  ).toMatchObject({
    fileName: "r p_t.zip",
    contentType: "application/zip",
    url: "https://example.org/dir/file.bin",
  });
  expect(
    detectDownload(
      requestOf(),
      answerOf({ "content-disposition": "attachment" }),
    ),
  ).toMatchObject({
    fileName: "file.bin",
    contentType: "application/octet-stream",
  });
  expect(
    detectDownload(navigation, answerOf({ "content-type": "application/pdf" })),
  ).not.toBeNull();
});

it("derives the file name from the disposition header", () => {
  const nameOf = (disposition: string, url?: string): string | undefined =>
    detectDownload(
      requestOf(url ? { url } : {}),
      answerOf({ "content-disposition": `attachment; ${disposition}` }),
    )?.fileName;

  expect(nameOf("filename*=UTF-8''a%20b.txt")).toBe("a b.txt");
  expect(nameOf("filename*=UTF-8''%E0%A4%A")).toBe("_E0_A4_A");
  expect(nameOf("filename=plain.txt")).toBe("plain.txt");
  expect(nameOf("size=1", "https://example.org/")).toBe("download");
});

it("joins the cookies the target may receive", () => {
  const cookies = [
    { name: "pages_session", value: "s" },
    { name: "other", value: "o" },
  ];

  expect(browserRequestCookies(cookies, "pages")).toBe(
    "pages_session=s; other=o",
  );
  expect(browserRequestCookies(cookies, "public")).toBe("other=o");
});

interface Setup {
  readonly proxy: PicaBrowserProxy;
  readonly host: PicaBrowserProxyHost;
  readonly send: ReturnType<typeof vi.fn>;
}

function setup(
  answer: PicaBrowserUpstreamResponse = answerOf(),
  hostOverrides: Partial<PicaBrowserProxyHost> = {},
): Setup {
  const send = vi.fn(async () => answer);
  const host: PicaBrowserProxyHost = {
    signal: new AbortController().signal,
    origins: () => ({ pages: ["https://pages.example"], services: [] }),
    areWritesApproved: () => false,
    authorize: vi.fn(async () => undefined),
    note: vi.fn(),
    capture: vi.fn(),
    ...hostOverrides,
  };
  const context = doubleOf<BrowserContext>({ cookies: async () => [] });
  const proxy = new PicaBrowserProxy(
    host,
    context,
    doubleOf<PicaBrowserTransport>({ send }),
  );
  return { proxy, host, send };
}

function routeOf(request: Request): Route & {
  fulfill: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
} {
  return doubleOf<
    Route & {
      fulfill: ReturnType<typeof vi.fn>;
      abort: ReturnType<typeof vi.fn>;
    }
  >({
    request: () => request,
    fulfill: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resolveBrowserTarget.mockImplementation(async (address: string) => ({
    kind: "public",
    url: new URL(address),
  }));
});

it("fulfills a request with the answer and joined headers", async () => {
  const { proxy, host, send } = setup(
    answerOf({ "set-cookie": ["a=1", "b=2"], vary: ["x", "y"], etag: "e" }),
  );
  const route = routeOf(requestOf());

  await proxy.handle(route);

  expect(route.fulfill).toHaveBeenCalledWith({
    status: 200,
    headers: { "set-cookie": "a=1\nb=2", vary: "x, y", etag: "e" },
    body: Buffer.from("data"),
  });
  expect(host.authorize).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(requireWriteApproval).toHaveBeenCalledWith(
    expect.anything(),
    "GET",
    false,
    false,
  );
});

it("rechecks the right before navigations and writes", async () => {
  const { proxy, host } = setup(answerOf(), { hasOwnAccount: true });

  await proxy.handle(routeOf(requestOf({ isNavigation: true })));
  await proxy.handle(routeOf(requestOf({ method: "POST" })));

  expect(host.authorize).toHaveBeenCalledTimes(2);
});

it("keeps a download on the server and answers empty", async () => {
  const { proxy, host } = setup(
    answerOf({ "content-disposition": "attachment" }),
  );
  const route = routeOf(requestOf());

  await proxy.handle(route);

  expect(host.capture).toHaveBeenCalledTimes(1);
  expect(route.fulfill).toHaveBeenCalledWith({ status: 204 });
});

it("lets only trusted pages reach local origins from the background", async () => {
  resolveBrowserTarget.mockResolvedValue({
    kind: "pages",
    url: new URL("https://pages.example/api"),
  });
  const { proxy, host } = setup();
  const allowed = routeOf(requestOf());
  const navigation = routeOf(requestOf({ isNavigation: true }));
  const foreign = routeOf(requestOf({ pageUrl: "https://evil.example/" }));
  const broken = routeOf(requestOf({ pageUrl: new Error("detached") }));

  await proxy.handle(allowed);
  await proxy.handle(navigation);
  await proxy.handle(foreign);
  await proxy.handle(broken);

  expect(allowed.fulfill).toHaveBeenCalledTimes(1);
  expect(navigation.fulfill).toHaveBeenCalledTimes(1);
  expect(foreign.abort).toHaveBeenCalledWith("blockedbyclient");
  expect(broken.abort).toHaveBeenCalledWith("blockedbyclient");
  expect(host.note).toHaveBeenCalledTimes(2);
  expect(proxy.takeRefusal()).toBe("URL_DENIED");
  expect(proxy.takeRefusal()).toBeNull();
});

it("accepts initiators from the released services", async () => {
  resolveBrowserTarget.mockResolvedValue({
    kind: "service",
    url: new URL("https://svc.example/"),
  });
  const { proxy } = setup(answerOf(), {
    origins: () => ({ pages: [], services: ["https://svc.example"] }),
  });
  const route = routeOf(requestOf({ pageUrl: "https://svc.example/page" }));

  await proxy.handle(route);

  expect(route.fulfill).toHaveBeenCalledTimes(1);
});

it("refuses network failures of navigations with their code", async () => {
  const { proxy, host, send } = setup();
  const failure = Object.assign(new Error("reset"), { code: "ECONNRESET" });
  send.mockRejectedValueOnce(failure);
  const route = routeOf(requestOf({ isNavigation: true }));

  await proxy.handle(route);

  expect(route.abort).toHaveBeenCalledWith("failed");
  expect(host.note).toHaveBeenCalledWith(
    "Request to example.org was refused: ECONNRESET.",
  );
  expect(proxy.takeRefusal()).toBe("ECONNRESET");
});

it("aborts quietly when a background request fails without a code", async () => {
  const { proxy, host, send } = setup();
  send.mockRejectedValueOnce(new Error("plain"));
  send.mockRejectedValueOnce("text");
  const route = routeOf(requestOf());
  route.abort.mockRejectedValue(new Error("closed"));

  await proxy.handle(route);
  await proxy.handle(routeOf(requestOf({ isNavigation: true })));

  expect(host.note).toHaveBeenCalledTimes(1);
  expect(proxy.takeRefusal()).toBe("NETWORK_ERROR");
});

it("stops when the browser signal ended", async () => {
  const controller = new AbortController();
  controller.abort("closed");
  const { proxy, send } = setup(answerOf(), { signal: controller.signal });
  const route = routeOf(requestOf());

  await proxy.handle(route);

  expect(send).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledWith("failed");
});

it("limits the number of requests", async () => {
  const { proxy } = setup();
  const last = routeOf(requestOf());
  for (let count = 0; count < PICA_BROWSER_NETWORK_LIMITS.requests; count += 1)
    await proxy.handle(routeOf(requestOf()));

  await proxy.handle(last);

  expect(last.abort).toHaveBeenCalledWith("blockedbyclient");
  expect(proxy.takeRefusal()).toBe("RESOURCE_LIMIT");
});

it("limits the total bytes of all answers", async () => {
  const huge = doubleOf<Buffer>({
    length: PICA_BROWSER_NETWORK_LIMITS.totalBytes + 1,
  });
  const { proxy } = setup(answerOf({}, { body: huge }));
  const route = routeOf(requestOf());

  await proxy.handle(route);

  expect(route.fulfill).not.toHaveBeenCalled();
  expect(proxy.takeRefusal()).toBe(
    new PicaAdminError("RESOURCE_LIMIT").message,
  );
});
