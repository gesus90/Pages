import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PICA_BROWSER_PRESETS, PicaBrowserSession } from "./PicaBrowserSession";

import type { PicaBrowserSessionInit } from "./PicaBrowserSession";
import type { PicaBrowserProxyHost } from "./PicaBrowserProxy";
import type { Mock } from "vitest";

const harness = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  transportClose: vi.fn(),
  hosts: [] as unknown[],
  handle: vi.fn(),
  takeRefusal: vi.fn(() => "REFUSED"),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: harness.logCaughtError,
}));
vi.mock("./PicaBrowserTransport", () => ({
  PicaBrowserTransport: class {
    public close = harness.transportClose;
  },
}));
vi.mock("./PicaBrowserProxy", () => ({
  PICA_BROWSER_NETWORK_LIMITS: { responseBytes: 1, requestMilliseconds: 1 },
  PicaBrowserProxy: class {
    public handle = harness.handle;
    public takeRefusal = harness.takeRefusal;
    public constructor(host: unknown) {
      harness.hosts.push(host);
    }
  },
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

type Handler = (...values: never[]) => unknown;

class FakePage {
  public static isCloseFailing = false;
  public readonly handlers = new Map<string, Handler>();
  public readonly close = vi.fn(async () => {
    if (FakePage.isCloseFailing) throw new Error("gone");
  });
  public readonly setViewportSize = vi.fn(async () => undefined);
  public readonly main = {};
  public currentUrl = "https://example.org/start";
  public currentTitle: () => Promise<string> = async () => "Start";

  /** Records a page event handler. */
  public on(event: string, handler: Handler): void {
    this.handlers.set(event, handler);
  }

  /** Invokes a recorded page handler. */
  public emit(event: string, ...values: unknown[]): unknown {
    return (this.handlers.get(event) as (...input: unknown[]) => unknown)(
      ...values,
    );
  }

  /** Returns the current page URL. */
  public url(): string {
    return this.currentUrl;
  }

  /** Returns the current page title. */
  public title(): Promise<string> {
    return this.currentTitle();
  }

  /** Returns the main frame. */
  public mainFrame(): object {
    return this.main;
  }
}

class FakeContext {
  public readonly handlers = new Map<string, Handler>();
  public readonly pages: FakePage[] = [];
  public readonly close = vi.fn(async () => undefined);
  public readonly setDefaultTimeout = vi.fn();
  public readonly setDefaultNavigationTimeout = vi.fn();
  public readonly storageState = vi.fn(async () => ({
    cookies: [],
    origins: [],
  }));
  public readonly socket = { close: vi.fn() };
  public routeHandler: Handler | null = null;

  /** Records a context event handler. */
  public on(event: string, handler: Handler): void {
    this.handlers.set(event, handler);
  }

  /** Hands the mocked socket to its handler. */
  public async routeWebSocket(
    pattern: string,
    handler: (socket: { close: () => void }) => void,
  ): Promise<void> {
    void pattern;
    handler(this.socket);
  }

  /** Records the network route handler. */
  public async route(pattern: string, handler: Handler): Promise<void> {
    void pattern;
    this.routeHandler = handler;
  }

  /** Creates a page and announces it to the session. */
  public async newPage(): Promise<FakePage> {
    const page = new FakePage();
    this.pages.push(page);
    // Playwright announces the page before newPage resolves.
    (this.handlers.get("page") as (value: FakePage) => void)(page);
    return page;
  }
}

interface Rig {
  readonly session: PicaBrowserSession;
  readonly contexts: FakeContext[];
  readonly browser: {
    newContext: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  readonly controller: AbortController;
  readonly authorize: ReturnType<typeof vi.fn>;
}

function rigOf(overrides: Partial<PicaBrowserSessionInit> = {}): Rig {
  const contexts: FakeContext[] = [];
  const browser = {
    newContext: vi.fn(async () => {
      const context = new FakeContext();
      contexts.push(context);
      return context;
    }),
    close: vi.fn(async () => undefined),
  };
  const controller = new AbortController();
  const authorize = vi.fn(async () => undefined);
  const session = new PicaBrowserSession({
    userId: "u1",
    scope: "scope",
    conversationId: "c1",
    task: "Look  at\nthe page",
    profile: null,
    device: "desktop",
    browser: doubleOf(browser),
    origins: () => doubleOf({ pages: [], services: [] }),
    authorize,
    signal: controller.signal,
    ...overrides,
  });
  return { session, contexts, browser, controller, authorize };
}

async function startedRig(
  overrides: Partial<PicaBrowserSessionInit> = {},
): Promise<Rig & { context: FakeContext; page: FakePage }> {
  const rig = rigOf(overrides);
  await rig.session.start();
  const context = rig.contexts[0];
  return { ...rig, context, page: context.pages[0] };
}

function fileOf(
  name: string,
  size: number,
): { fileName: string; contentType: string; bytes: Buffer; url: string } {
  return {
    fileName: name,
    contentType: "text/plain",
    bytes: Buffer.alloc(size),
    url: "https://example.org/f",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.hosts.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

it("starts an isolated desktop context with the proxy and its host", async () => {
  const { session, context, page, browser, authorize } = await startedRig();

  expect(browser.newContext).toHaveBeenCalledWith(
    expect.objectContaining({
      viewport: PICA_BROWSER_PRESETS.desktop,
      isMobile: false,
      acceptDownloads: false,
    }),
  );
  expect(browser.newContext.mock.calls[0][0]).not.toHaveProperty(
    "storageState",
  );
  expect(context.socket.close).toHaveBeenCalledTimes(1);
  expect(session.requireContext()).toBe(context);
  expect(session.activePage()).toBe(page);
  expect(session.openPages()).toEqual([page]);
  expect(session.signal.aborted).toBe(false);
  expect(session.currentDevice).toBe("desktop");
  expect(session.allowedOrigins()).toEqual({ pages: [], services: [] });

  const route = {};
  await context.routeHandler?.(route as never);
  expect(harness.handle).toHaveBeenCalledWith(route);

  const host = harness.hosts[0] as PicaBrowserProxyHost;
  expect(host.hasOwnAccount).toBe(false);
  expect(host.areWritesApproved()).toBe(false);
  session.areLocalWritesApproved = true;
  expect(host.areWritesApproved()).toBe(true);
  session.areLocalWritesApproved = false;
  session.takeOver();
  expect(host.areWritesApproved()).toBe(true);
  expect(host.authorize).toBe(authorize);
  host.note("from proxy");
  host.capture(fileOf("a.txt", 3));
  expect(session.takeNotes()).toEqual([
    "from proxy",
    'Downloaded "a.txt" (3 bytes).',
  ]);
  expect(session.takeRefusal()).toBe("REFUSED");
});

it("starts a mobile context with saved storage for an agent", async () => {
  const storage = { cookies: [], origins: [] };
  const rig = rigOf({ device: "mobile", isAgent: true });
  await rig.session.start(storage);

  expect(rig.browser.newContext).toHaveBeenCalledWith(
    expect.objectContaining({ isMobile: true, storageState: storage }),
  );
  expect((harness.hosts[0] as PicaBrowserProxyHost).hasOwnAccount).toBe(true);
});

it("refuses calls before the start and after the close", async () => {
  const rig = rigOf();

  expect(rig.session.takeRefusal()).toBeNull();
  expect(() => rig.session.requireContext()).toThrow("BROWSER_CLOSED");
  expect(() => rig.session.activePage()).toThrow("BROWSER_CLOSED");
  await expect(rig.session.admit(rig.controller.signal)).rejects.toThrow(
    "BROWSER_CLOSED",
  );
  expect(rig.session.view().url).toBe("");
});

it("switches tabs and drops closed ones", async () => {
  const { session, context, page } = await startedRig();
  const second = await context.newPage();

  expect(session.activePage()).toBe(second);
  expect(session.activate(0)).toBe(page);
  expect(session.activePage()).toBe(page);
  expect(() => session.activate(5)).toThrow("TAB_NOT_FOUND");
  expect(session.tabList().map((tab) => tab.isActive)).toEqual([true, false]);

  session.activate(1);
  second.emit("close");
  expect(session.activePage()).toBe(page);
  second.emit("close");
  page.emit("close");
  expect(session.openPages()).toEqual([]);
  expect(() => session.activePage()).toThrow("BROWSER_CLOSED");
  expect(session.takeNotes()).toEqual(["A new tab opened (tab 1)."]);
});

it("closes tabs beyond the limit and adopts a page once", async () => {
  const { session, context } = await startedRig();
  for (let count = 0; count < 7; count += 1) await context.newPage();
  const extra = await context.newPage();
  const known = context.pages[1];
  (context.handlers.get("page") as (value: FakePage) => void)(known);

  expect(session.openPages()).toHaveLength(8);
  expect(extra.close).toHaveBeenCalledTimes(1);
  expect(session.takeNotes()).toContain(
    "A new tab was closed: too many tabs are open.",
  );
  FakePage.isCloseFailing = true;
  await context.newPage();
  FakePage.isCloseFailing = false;
});

it("notes console and page errors and navigation failures", async () => {
  const { session, page } = await startedRig();
  const response = (
    status: number,
    isNavigation: boolean,
    frame: object,
  ): {
    request: () => { isNavigationRequest: () => boolean };
    status: () => number;
    frame: () => object;
    url: () => string;
  } => ({
    request: () => ({ isNavigationRequest: () => isNavigation }),
    status: () => status,
    frame: () => frame,
    url: () => "https://example.org/missing?x=1",
  });

  page.emit("console", { type: () => "log", text: () => "fine" });
  page.emit("console", { type: () => "error", text: () => "bad" });
  page.emit("pageerror", { message: "boom" });
  page.emit("response", response(404, true, page.main));
  page.emit("response", response(200, true, page.main));
  page.emit("response", response(404, false, page.main));
  page.emit("response", response(404, true, {}));

  expect(session.takeNotes()).toEqual([
    "Console error: bad",
    "Page error: boom",
    "HTTP 404 for example.org/missing.",
  ]);
});

it("forgets sensitive pages when they load again", async () => {
  const { session, page } = await startedRig();
  session.sensitivePages.add(page as never);

  page.emit("load");

  expect(session.sensitivePages.has(page as never)).toBe(false);
});

it("answers dialogs by the chosen answer or a safe default", async () => {
  const { session, page } = await startedRig();
  const dialog = (
    type: string,
  ): {
    type: () => string;
    message: () => string;
    accept: Mock<() => Promise<void>>;
    dismiss: Mock<() => Promise<void>>;
  } => ({
    type: () => type,
    message: () => "Sure?",
    accept: vi.fn(async () => undefined),
    dismiss: vi.fn(async () => undefined),
  });
  const alert = dialog("alert");
  const confirm = dialog("confirm");
  const chosen = dialog("confirm");
  const failing = dialog("alert");
  failing.accept.mockRejectedValue(new Error("closed"));

  await page.emit("dialog", alert);
  await page.emit("dialog", confirm);
  session.dialogAnswer = "accept";
  await page.emit("dialog", chosen);
  await page.emit("dialog", failing);

  expect(alert.accept).toHaveBeenCalledTimes(1);
  expect(confirm.dismiss).toHaveBeenCalledTimes(1);
  expect(chosen.accept).toHaveBeenCalledTimes(1);
  expect(harness.logCaughtError).toHaveBeenCalledTimes(1);
  expect(session.takeNotes()).toContain(
    'A confirm dialog "Sure?" was dismissed.',
  );
});

it("waits for the administrator before a call may run", async () => {
  vi.useFakeTimers();
  const { session, controller } = await startedRig();
  const signal = controller.signal;

  await session.admit(signal);
  session.pause();
  const resumed = session.admit(signal);
  await vi.advanceTimersByTimeAsync(400);
  session.resume();
  await vi.advanceTimersByTimeAsync(200);
  await expect(resumed).resolves.toBeUndefined();

  session.pause();
  const paused = expect(session.admit(signal)).rejects.toThrow(
    "PAUSED_BY_ADMIN",
  );
  await vi.advanceTimersByTimeAsync(21_000);
  await paused;

  session.resume();
  session.takeOver();
  const taken = expect(session.admit(signal)).rejects.toThrow(
    "ADMIN_HAS_CONTROL",
  );
  await vi.advanceTimersByTimeAsync(21_000);
  await taken;
});

it("stops waiting when the job ends or the browser stops", async () => {
  vi.useFakeTimers();
  const { session } = await startedRig();
  const job = new AbortController();
  session.pause();
  const ended = expect(session.admit(job.signal)).rejects.toThrow("job over");
  job.abort(new Error("job over"));
  await vi.advanceTimersByTimeAsync(300);
  await ended;

  await session.stop();
  await expect(session.admit(job.signal)).rejects.toThrow("STOPPED_BY_ADMIN");
});

it("moves through the control states", async () => {
  const { session } = await startedRig();
  const states = (): string => session.currentState;

  session.resume();
  session.handBack();
  expect(states()).toBe("running");
  session.pause();
  session.pause();
  expect(states()).toBe("paused");
  session.takeOver();
  expect(states()).toBe("takeover");
  session.takeOver();
  session.requestHandover("Please sign in  now");
  expect(session.handoverReason).toBe("Please sign in now");
  session.handBack();
  expect(session.handoverReason).toBeNull();
  expect(states()).toBe("running");
  session.requestHandover("again");
  expect(states()).toBe("takeover");

  await session.stop();
  await session.stop();
  session.requestHandover("late");
  expect(states()).toBe("stopped");
  expect(session.view().actions.at(-1)?.summary).toContain("Asked");
});

it("keeps the newest actions and notes within their limits", async () => {
  const { session } = await startedRig();
  for (let count = 0; count < 65; count += 1)
    session.record("pica", `Step ${count}`, "completed");
  for (let count = 0; count < 15; count += 1) session.note(`Note ${count}`);
  session.note("Note 14");
  session.note("long ".repeat(100));

  const view = session.view();
  expect(view.actions).toHaveLength(60);
  expect(view.actionCount).toBe(65);
  expect(session.takeNotes()).toHaveLength(12);
  expect(session.takeNotes()).toEqual([]);
});

it("stores frames and lets one capture run at a time", async () => {
  const { session } = await startedRig();

  expect(session.currentFrame()).toBeNull();
  expect(session.storeFrame(Buffer.from("a"))).toBe(1);
  expect(session.storeFrame(Buffer.from("b"))).toBe(2);
  expect(session.currentFrame()?.version).toBe(2);
  expect(session.beginCapture()).toBe(true);
  expect(session.beginCapture()).toBe(false);
  session.endCapture();
  expect(session.beginCapture()).toBe(true);
  session.touch();
  expect(session.idleFor()).toBeGreaterThanOrEqual(0);
});

it("keeps downloads within their limits and not for agents", async () => {
  const { session } = await startedRig();
  const host = harness.hosts[0] as PicaBrowserProxyHost;

  host.capture(fileOf("a.txt", 1));
  host.capture(fileOf("huge.bin", 26 * 1024 * 1024));
  for (let count = 0; count < 3; count += 1)
    host.capture(fileOf(`m${count}.bin`, 24 * 1024 * 1024));
  expect(session.storedDownloads().map((entry) => entry.fileName)).toEqual([
    "a.txt",
    "m0.bin",
    "m1.bin",
    "m2.bin",
  ]);
  expect(session.view().downloads[0]).not.toHaveProperty("bytes");
  expect(
    session.takeNotes().filter((note) => note.includes("refused")),
  ).toEqual(['Download "huge.bin" was refused: too large.']);

  const many = await startedRig();
  const manyHost = harness.hosts[1] as PicaBrowserProxyHost;
  for (let count = 0; count < 21; count += 1)
    manyHost.capture(fileOf(`f${count}`, 1));
  expect(many.session.storedDownloads()).toHaveLength(20);

  const agent = await startedRig({ isAgent: true });
  (harness.hosts[2] as PicaBrowserProxyHost).capture(fileOf("a", 1));
  expect(agent.session.storedDownloads()).toEqual([]);
  expect(agent.session.takeNotes()).toEqual([
    "Downloads are disabled for agent browsers.",
  ]);
});

it("refreshes tab titles and survives slow or failing tabs", async () => {
  const { session, context, page } = await startedRig();
  const slow = await context.newPage();
  const failing = await context.newPage();
  slow.currentTitle = () => new Promise(() => undefined);
  failing.currentTitle = async () => {
    throw new Error("detached");
  };

  await session.refreshTitles();

  expect(session.tabList()[0].title).toBe("Start");
  expect(session.tabList()[1].title).toBe("");
  expect(harness.logCaughtError).toHaveBeenCalledTimes(1);
  expect(page.url()).toBe("https://example.org/start");
});

it("describes the browser for the live view", async () => {
  const { session } = await startedRig({
    isAgent: true,
    ownerName: "Agent",
    profile: "work",
  });
  await session.refreshTitles();
  const view = session.view();

  expect(view).toMatchObject({
    isAgent: true,
    ownerName: "Agent",
    chatSessionId: "c1",
    task: "Look at the page",
    url: "https://example.org/start",
    title: "Start",
    frameVersion: 0,
    profile: "work",
  });

  const anonymous = await startedRig({ conversationId: "" });
  const plain = anonymous.session.view();
  expect(plain).not.toHaveProperty("isAgent");
  expect(plain).not.toHaveProperty("chatSessionId");
});

it("switches the device with the same storage and resizes the tab", async () => {
  const { session, context, page } = await startedRig();
  const storage = { cookies: [], origins: [] };
  context.storageState.mockResolvedValue(storage);

  await expect(session.changeDevice("mobile")).resolves.toBe(
    "https://example.org/start",
  );
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(session.currentDevice).toBe("mobile");
  expect(session.view()).toMatchObject(PICA_BROWSER_PRESETS.mobile);
  expect(session.openPages()).toHaveLength(1);

  await session.resize(500, 600);
  const next = session.activePage() as unknown as FakePage;
  expect(next.setViewportSize).toHaveBeenCalledWith({
    width: 500,
    height: 600,
  });
  expect(session.view()).toMatchObject({ width: 500, height: 600 });
  await expect(session.storage()).resolves.toEqual(storage);
  expect(page.setViewportSize).not.toHaveBeenCalled();
});

it("closes everything once and keeps the last address", async () => {
  const { session, browser, page, controller } = await startedRig();
  page.currentUrl = "https://example.org/last";
  browser.close.mockRejectedValueOnce(new Error("crashed"));

  const first = session.close();
  expect(session.close()).toBe(first);
  await first;

  expect(session.currentState).toBe("stopped");
  expect(session.signal.aborted).toBe(true);
  expect(harness.transportClose).toHaveBeenCalledTimes(1);
  expect(harness.logCaughtError).toHaveBeenCalledTimes(1);
  expect(session.view().url).toBe("https://example.org/last");
  expect(controller.signal.aborted).toBe(false);
});

it("closes when the job signal aborts", async () => {
  const { session, controller, browser } = await startedRig();

  controller.abort("done");
  await session.close();

  expect(browser.close).toHaveBeenCalledTimes(1);
  expect(session.currentState).toBe("stopped");
});

it("closes a session that never started", async () => {
  const { session, browser } = rigOf();

  await session.close();

  expect(browser.close).toHaveBeenCalledTimes(1);
});

it("skips the shutdown of a session that is already marked closed", async () => {
  const { session, browser } = rigOf();
  Reflect.set(session, "isClosed", true);

  await session.close();

  expect(browser.close).not.toHaveBeenCalled();
});

it("keeps the active tab when another tab closes", async () => {
  const { session, context, page } = await startedRig();
  const second = await context.newPage();
  session.activate(0);

  second.emit("close");

  expect(session.activePage()).toBe(page);
  expect(session.tabList()).toHaveLength(1);
});
