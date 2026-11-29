import { expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({
  launch: vi.fn(),
  publicBrowserUrl: vi.fn(),
  readPublicPage: vi.fn(),
}));

vi.mock("./PicaBrowserSandbox", () => ({
  launchPicaBrowser: boundaries.launch,
}));
vi.mock("./PicaBrowserNetwork", () => ({
  publicBrowserUrl: boundaries.publicBrowserUrl,
  readPublicPage: boundaries.readPublicPage,
}));
vi.mock("./PicaAdminFiles", () => ({
  adminScope: (context: { userId: string; runId: string }) =>
    `${context.userId}/${context.runId}`,
}));

import { PicaAdminBrowser } from "./PicaAdminBrowser";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaBrowserAction, PicaBrowserOpen } from "./PicaAdminContracts";
import type { Mock } from "vitest";

type Handler = (...values: never[]) => unknown;

interface Fakes {
  readonly browser: {
    close: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    newContext: ReturnType<typeof vi.fn>;
  };
  readonly page: {
    goto: Mock<() => Promise<void>>;
    on: ReturnType<typeof vi.fn>;
    title: ReturnType<typeof vi.fn>;
    locator: ReturnType<typeof vi.fn>;
  };
  readonly locator: {
    count: ReturnType<typeof vi.fn>;
    getAttribute: ReturnType<typeof vi.fn>;
    fill: ReturnType<typeof vi.fn>;
    click: ReturnType<typeof vi.fn>;
    innerText: ReturnType<typeof vi.fn>;
  };
  readonly isolated: {
    on: ReturnType<typeof vi.fn>;
    route: ReturnType<typeof vi.fn>;
    routeWebSocket: ReturnType<typeof vi.fn>;
    newPage: ReturnType<typeof vi.fn>;
    setDefaultTimeout: ReturnType<typeof vi.fn>;
    setDefaultNavigationTimeout: ReturnType<typeof vi.fn>;
  };
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function contextOf(
  overrides: Partial<RuntimeExecutionContext> = {},
): RuntimeExecutionContext {
  return {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize: async () => undefined,
    ...overrides,
  };
}

function fakesOf(): Fakes {
  const locator = {
    count: vi.fn(async () => 1),
    getAttribute: vi.fn(async () => null),
    fill: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    innerText: vi.fn(async () => "Body text"),
  };
  const page = {
    goto: vi.fn(async () => undefined),
    on: vi.fn(),
    title: vi.fn(async () => "Title"),
    locator: vi.fn(() => locator),
  };
  const isolated = {
    on: vi.fn(),
    route: vi.fn(async () => undefined),
    routeWebSocket: vi.fn(async () => undefined),
    newPage: vi.fn(async () => page),
    setDefaultTimeout: vi.fn(),
    setDefaultNavigationTimeout: vi.fn(),
  };
  const browser = {
    close: vi.fn(async () => undefined),
    once: vi.fn(),
    newContext: vi.fn(async () => isolated),
  };
  boundaries.launch.mockResolvedValue(browser);
  return { browser, page, locator, isolated };
}

function handlerOf(mock: ReturnType<typeof vi.fn>, index = 0): Handler {
  return mock.mock.calls[0][index] as Handler;
}

function urlInput(overrides: Partial<PicaBrowserOpen> = {}): PicaBrowserOpen {
  return {
    task: "look",
    url: "https://example.com/",
    file: null,
    ...overrides,
  };
}

function actionOf(
  browserId: string,
  overrides: Partial<PicaBrowserAction>,
): PicaBrowserAction {
  return {
    browserId,
    action: "view",
    selector: null,
    text: null,
    ...overrides,
  };
}

async function openOne(
  browser: PicaAdminBrowser,
  context = contextOf(),
  input = urlInput(),
  local: string | null = null,
): Promise<{ browserId: string }> {
  return doubleOf<{ browserId: string }>(
    await browser.open(context, input, local),
  );
}

boundariesDefaults();

function boundariesDefaults(): void {
  boundaries.publicBrowserUrl.mockImplementation(
    (value: string) => new URL(value),
  );
}

it("opens a public page and observes it", async () => {
  const fakes = fakesOf();
  const result = await new PicaAdminBrowser().open(
    contextOf(),
    urlInput(),
    null,
  );

  expect(result).toMatchObject({
    task: "look",
    target: "https://example.com/",
    title: "Title",
    content: "Body text",
  });
  expect(result).toHaveProperty(
    "trust",
    expect.stringContaining("UNTRUSTED_DATA"),
  );
  expect(fakes.page.goto).toHaveBeenCalledWith("https://example.com/", {
    waitUntil: "domcontentloaded",
  });
  expect(fakes.browser.newContext).toHaveBeenCalledWith(
    expect.objectContaining({ javaScriptEnabled: true }),
  );
});

it("opens a local file without scripts", async () => {
  const fakes = fakesOf();

  await openOne(
    new PicaAdminBrowser(),
    contextOf(),
    urlInput({ url: null, file: "a.html" }),
    "<p>x</p>",
  );

  expect(fakes.browser.newContext).toHaveBeenCalledWith(
    expect.objectContaining({ javaScriptEnabled: false }),
  );
  expect(fakes.page.goto).toHaveBeenCalledWith(
    "https://pica-document.invalid/",
    expect.anything(),
  );
});

it("requires exactly one target", async () => {
  fakesOf();
  const browser = new PicaAdminBrowser();

  await expect(
    browser.open(contextOf(), urlInput({ url: null }), null),
  ).rejects.toMatchObject({ message: "TARGET_REQUIRED" });
  await expect(
    browser.open(contextOf(), urlInput({ file: "a.html" }), null),
  ).rejects.toMatchObject({ message: "TARGET_REQUIRED" });
});

it("limits the open browsers to four", async () => {
  fakesOf();
  const browser = new PicaAdminBrowser();

  for (let index = 0; index < 4; index += 1) await openOne(browser);

  await expect(openOne(browser)).rejects.toMatchObject({
    message: "RESOURCE_LIMIT",
  });
});

it("closes the browser and rethrows when navigation fails", async () => {
  const fakes = fakesOf();
  fakes.page.goto.mockRejectedValue(new Error("boom"));
  const browser = new PicaAdminBrowser();

  await expect(openOne(browser)).rejects.toThrow("boom");
  expect(fakes.browser.close).toHaveBeenCalledTimes(1);
  await expect(openOne(browser)).rejects.toThrow("boom");
});

it("keeps sessions of other browsers when one open fails", async () => {
  const first = fakesOf();
  const browser = new PicaAdminBrowser();
  const kept = await openOne(browser);
  const second = fakesOf();
  second.page.goto.mockRejectedValue(new Error("boom"));

  await expect(openOne(browser)).rejects.toThrow("boom");
  await browser.action(contextOf(), actionOf(kept.browserId, {}));
  expect(first.browser.close).not.toHaveBeenCalled();
});

it("reports the refusal recorded by the request policy", async () => {
  const fakes = fakesOf();
  fakes.page.goto.mockImplementation(async () => {
    const abort = vi.fn(async () => undefined);
    await handlerOf(
      fakes.isolated.route,
      1,
    )(
      doubleOf<never>({
        request: () => ({ url: () => "x", method: () => "GET" }),
        abort,
      }),
    );
    throw new Error("net::ERR_FAILED");
  });
  boundaries.publicBrowserUrl
    .mockImplementationOnce((value: string) => new URL(value))
    .mockImplementationOnce(() => {
      throw new Error("bad");
    });

  await expect(openOne(new PicaAdminBrowser())).rejects.toMatchObject({
    message: "URL_DENIED",
  });
});

it("fails when the signal aborted before the context exists", async () => {
  const fakes = fakesOf();
  const controller = new AbortController();
  controller.abort();

  await expect(
    openOne(new PicaAdminBrowser(), contextOf({ signal: controller.signal })),
  ).rejects.toThrow();
  expect(fakes.browser.close).toHaveBeenCalled();
});

it("fails when the signal aborted during navigation", async () => {
  const fakes = fakesOf();
  const controller = new AbortController();
  fakes.page.goto.mockImplementation(async () => controller.abort());

  await expect(
    openOne(new PicaAdminBrowser(), contextOf({ signal: controller.signal })),
  ).rejects.toThrow();
});

it("closes the browser when the signal aborts and tolerates close errors", async () => {
  const fakes = fakesOf();
  fakes.browser.close.mockRejectedValue(new Error("gone"));
  const controller = new AbortController();
  const signal = controller.signal;
  const remove = vi.spyOn(signal, "removeEventListener");
  await openOne(new PicaAdminBrowser(), contextOf({ signal }));

  controller.abort();
  await Promise.resolve();
  handlerOf(fakes.browser.once, 1)();

  expect(fakes.browser.close).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
});

it("closes popups, dismisses dialogs and sockets", async () => {
  const fakes = fakesOf();
  await openOne(new PicaAdminBrowser());
  const close = vi.fn(async () => undefined);
  const failing = vi.fn(async () => {
    throw new Error("x");
  });
  const popup = handlerOf(fakes.isolated.on, 1);
  popup(doubleOf<never>({ close }));
  popup(doubleOf<never>({ close: failing }));
  fakes.isolated.on.mock.calls[0][1](fakes.page);
  const dialog = handlerOf(fakes.page.on, 1);
  const dismiss = vi.fn(async () => undefined);
  dialog(doubleOf<never>({ dismiss }));
  dialog(doubleOf<never>({ dismiss: failing }));
  const closeSocket = vi.fn();
  handlerOf(
    fakes.isolated.routeWebSocket,
    1,
  )(doubleOf<never>({ close: closeSocket }));

  expect(close).toHaveBeenCalledTimes(1);
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(closeSocket).toHaveBeenCalledTimes(1);
});

it("views, clicks and fills one unique selector", async () => {
  const fakes = fakesOf();
  fakes.locator.innerText.mockResolvedValue("x".repeat(13_000));
  fakes.locator.getAttribute.mockResolvedValue("text");
  const browser = new PicaAdminBrowser();
  const { browserId } = await openOne(browser);

  const viewed = await browser.action(contextOf(), actionOf(browserId, {}));
  await browser.action(
    contextOf(),
    actionOf(browserId, { action: "click", selector: "#a" }),
  );
  await browser.action(
    contextOf(),
    actionOf(browserId, { action: "fill", selector: "#a", text: "hello" }),
  );

  expect(doubleOf<{ content: string }>(viewed).content).toHaveLength(12_000);
  expect(fakes.locator.click).toHaveBeenCalledTimes(1);
  expect(fakes.locator.fill).toHaveBeenCalledWith("hello");
});

it("fills a field without a type attribute", async () => {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  const { browserId } = await openOne(browser);

  await browser.action(
    contextOf(),
    actionOf(browserId, { action: "fill", selector: "#a", text: "hi" }),
  );

  expect(fakes.locator.fill).toHaveBeenCalledWith("hi");
});

it("refuses actions without a usable selector", async () => {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  const { browserId } = await openOne(browser);

  await expect(
    browser.action(contextOf(), actionOf(browserId, { action: "click" })),
  ).rejects.toMatchObject({ message: "SELECTOR_REQUIRED" });
  fakes.locator.count.mockResolvedValue(2);
  await expect(
    browser.action(
      contextOf(),
      actionOf(browserId, { action: "click", selector: "#a" }),
    ),
  ).rejects.toMatchObject({ message: "SELECTOR_NOT_UNIQUE" });
});

it("refuses to fill credentials", async () => {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  const { browserId } = await openOne(browser);
  const fill = (text: string | null): ReturnType<PicaAdminBrowser["action"]> =>
    browser.action(
      contextOf(),
      actionOf(browserId, { action: "fill", selector: "#a", text }),
    );

  await expect(fill(null)).rejects.toMatchObject({
    message: "CREDENTIAL_DENIED",
  });
  await expect(fill("Bearer abcdefghijkl")).rejects.toMatchObject({
    message: "CREDENTIAL_DENIED",
  });
  fakes.locator.getAttribute.mockResolvedValue(" Password ");
  await expect(fill("fine")).rejects.toMatchObject({
    message: "CREDENTIAL_DENIED",
  });
  expect(fakes.locator.fill).not.toHaveBeenCalled();
});

it("closes a browser on request and then denies it", async () => {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  const { browserId } = await openOne(browser);

  await expect(
    browser.action(contextOf(), actionOf(browserId, { action: "close" })),
  ).resolves.toEqual({ browserId, status: "closed" });
  expect(fakes.browser.close).toHaveBeenCalled();
  await expect(
    browser.action(contextOf(), actionOf(browserId, {})),
  ).rejects.toMatchObject({ message: "SESSION_DENIED" });
});

it("denies another scope and closes only the own scope", async () => {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  const mine = await openOne(browser);
  const other = contextOf({ runId: "r2" });
  const foreign = fakesOf();
  await openOne(browser, other);

  await expect(
    browser.action(other, actionOf(mine.browserId, {})),
  ).rejects.toMatchObject({ message: "SESSION_DENIED" });
  await browser.closeScope(contextOf());

  expect(fakes.browser.close).toHaveBeenCalledTimes(1);
  expect(foreign.browser.close).not.toHaveBeenCalled();
});

it("refuses to observe after the policy recorded a refusal", async () => {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  const { browserId } = await openOne(browser);
  const route = handlerOf(fakes.isolated.route, 1);
  const abort = vi.fn(async () => {
    throw new Error("closed");
  });
  boundaries.publicBrowserUrl.mockImplementationOnce(() => {
    throw new Error("bad url");
  });

  await route(
    doubleOf<never>({
      request: () => ({ url: () => "https://bad/", method: () => "GET" }),
      abort,
    }),
  );

  await expect(
    browser.action(contextOf(), actionOf(browserId, {})),
  ).rejects.toMatchObject({ message: "URL_DENIED" });
});

interface RouteDouble {
  readonly route: never;
  readonly fulfill: ReturnType<typeof vi.fn>;
  readonly abort: ReturnType<typeof vi.fn>;
}

function routeOf(url: string, method = "GET"): RouteDouble {
  const fulfill = vi.fn(async () => undefined);
  const abort = vi.fn(async () => undefined);
  return {
    route: doubleOf<never>({
      request: () => ({ url: () => url, method: () => method }),
      fulfill,
      abort,
    }),
    fulfill,
    abort,
  };
}

async function openForRoutes(
  context = contextOf(),
  local: string | null = null,
): Promise<{ fakes: Fakes; route: Handler; browser: PicaAdminBrowser }> {
  const fakes = fakesOf();
  const browser = new PicaAdminBrowser();
  await openOne(
    browser,
    context,
    local === null ? urlInput() : urlInput({ url: null, file: "a.html" }),
    local,
  );
  return { fakes, route: handlerOf(fakes.isolated.route, 1), browser };
}

it("serves a local document with a restrictive policy", async () => {
  const { route } = await openForRoutes(contextOf(), "<p>doc</p>");
  const good = routeOf("https://pica-document.invalid/");
  const bad = routeOf("https://example.com/");

  await route(good.route);
  await route(bad.route);

  expect(good.fulfill).toHaveBeenCalledWith(
    expect.objectContaining({ body: "<p>doc</p>", contentType: "text/html" }),
  );
  expect(bad.abort).toHaveBeenCalled();
});

it("serves a public page of the target origin through the pinned reader", async () => {
  const { route } = await openForRoutes();
  boundaries.readPublicPage.mockResolvedValue({
    body: Buffer.from("b"),
    contentType: "text/css",
    status: 201,
  });
  const good = routeOf("https://example.com/style.css");

  await route(good.route);

  expect(good.fulfill).toHaveBeenCalledWith(
    expect.objectContaining({ status: 201, contentType: "text/css" }),
  );
});

it("aborts requests to another origin or with another method", async () => {
  const { route } = await openForRoutes();
  const foreign = routeOf("https://other.example.com/");
  const post = routeOf("https://example.com/", "POST");

  await route(foreign.route);
  await route(post.route);

  expect(foreign.abort).toHaveBeenCalled();
  expect(post.abort).toHaveBeenCalled();
  expect(boundaries.readPublicPage).not.toHaveBeenCalled();
});

it("aborts when authorisation fails or the request count is exceeded", async () => {
  const authorize = vi.fn(async () => undefined);
  const { route } = await openForRoutes(contextOf({ authorize }));
  boundaries.readPublicPage.mockResolvedValue({
    body: Buffer.from(""),
    contentType: "text/plain",
    status: 200,
  });
  const last = routeOf("https://example.com/");

  for (let index = 0; index < 100; index += 1)
    await route(routeOf("https://example.com/").route);
  await route(last.route);

  expect(last.abort).toHaveBeenCalled();
  expect(last.fulfill).not.toHaveBeenCalled();
});

it("aborts when the reader fails or the signal aborts meanwhile", async () => {
  const controller = new AbortController();
  const { route } = await openForRoutes(
    contextOf({ signal: controller.signal }),
  );
  const failing = routeOf("https://example.com/");
  boundaries.readPublicPage.mockRejectedValueOnce(new Error("net"));
  await route(failing.route);
  const aborting = routeOf("https://example.com/");
  boundaries.readPublicPage.mockImplementationOnce(async () => {
    controller.abort();
    return { body: Buffer.from(""), contentType: "text/plain", status: 200 };
  });
  await route(aborting.route);

  expect(failing.abort).toHaveBeenCalled();
  expect(aborting.abort).toHaveBeenCalled();
  expect(aborting.fulfill).not.toHaveBeenCalled();
});

it("records an empty target when the input changes while opening", async () => {
  fakesOf();
  let reads = 0;
  const input = {
    task: "look",
    file: null,
    get url(): string | null {
      reads += 1;
      return reads <= 3 ? "https://example.com/" : null;
    },
  };

  await expect(
    new PicaAdminBrowser().open(contextOf(), input, null),
  ).resolves.toMatchObject({ target: "" });
});
