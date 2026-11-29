import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PicaAdminError } from "../admin/PicaAdminContracts";
import { PicaOperatorBrowser } from "./PicaOperatorBrowser";

import type { Browser } from "playwright-core";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaBrowserCommand } from "@/definition/PicaBrowser";
import type { PicaBrowserSessionStore } from "./PicaBrowserSessionStore";
import type { PicaOperatorBrowserDependencies } from "./PicaOperatorBrowser";

interface FakeOptions {
  readonly userId: string;
  readonly scope: string;
  readonly conversationId: string;
  readonly task: string;
  readonly profile: string | null;
  readonly isAgent: boolean;
  readonly ownerName?: string;
  readonly device: string;
}

const fakes = vi.hoisted(() => ({
  created: [] as unknown[],
  counter: 0,
  startError: null as Error | null,
}));
const runSessionTool = vi.hoisted(() => vi.fn());
const observePage = vi.hoisted(() => vi.fn());
const captureLiveFrame = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
const checkedAddress = vi.hoisted(() => vi.fn());
const applyAdministratorInput = vi.hoisted(() => vi.fn());
const logEvent = vi.hoisted(() => vi.fn());
const logCaughtError = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logEvent, logCaughtError }));
vi.mock("./PicaBrowserSessionTools", () => ({ runSessionTool }));
vi.mock("./PicaBrowserTakeover", () => ({ applyAdministratorInput }));
vi.mock("./PicaBrowserObservation", () => ({ observePage, captureLiveFrame }));
vi.mock("./PicaBrowserNavigation", () => ({
  navigate,
  checkedAddress,
  browserFailure: (session: unknown, error: unknown) => {
    void session;
    return error instanceof Error ? error : new Error("unknown");
  },
}));
vi.mock("./PicaBrowserSession", () => ({
  PicaBrowserSession: class {
    public readonly id: string;
    public readonly userId: string;
    public readonly scope: string;
    public readonly conversationId: string;
    public readonly options: FakeOptions;
    public currentState = "running";
    public areLocalWritesApproved = false;
    public idle = 0;
    public frame: { capturedAt: number } | null = null;
    public capturing = false;
    public closeError: Error | null = null;
    public readonly downloads = [
      {
        id: "d1",
        fileName: "a.txt",
        contentType: "text/plain",
        bytes: Buffer.from("a"),
      },
    ];
    public readonly start = vi.fn(async () => {
      if (fakes.startError) throw fakes.startError;
    });
    public readonly close = vi.fn(async () => {
      if (this.closeError) throw this.closeError;
    });
    public readonly stop = vi.fn(async () => {
      this.currentState = "stopped";
    });
    public readonly pause = vi.fn();
    public readonly resume = vi.fn();
    public readonly takeOver = vi.fn();
    public readonly handBack = vi.fn();
    public readonly touch = vi.fn();
    public readonly record = vi.fn();
    public readonly refreshTitles = vi.fn(async () => undefined);
    public readonly view = vi.fn(() => ({ id: this.id }));
    public readonly storage = vi.fn(async () => ({ cookies: [], origins: [] }));
    public readonly storeFrame = vi.fn();
    public readonly endCapture = vi.fn(() => {
      this.capturing = false;
    });

    public constructor(options: FakeOptions) {
      fakes.counter += 1;
      this.id = `b${fakes.counter}`;
      this.options = options;
      this.userId = options.userId;
      this.scope = options.scope;
      this.conversationId = options.conversationId;
      fakes.created.push(this);
    }

    /** Returns the last captured frame. */
    public currentFrame(): { capturedAt: number } | null {
      return this.frame;
    }

    /** Starts a capture when none is active. */
    public beginCapture(): boolean {
      if (this.capturing) return false;
      this.capturing = true;
      return true;
    }

    /** Returns the configured idle duration. */
    public idleFor(): number {
      return this.idle;
    }

    /** Returns the stored downloads. */
    public storedDownloads(): unknown[] {
      return this.downloads;
    }
  },
}));

interface FakeSession {
  id: string;
  userId: string;
  scope: string;
  options: FakeOptions;
  currentState: string;
  areLocalWritesApproved: boolean;
  idle: number;
  frame: { capturedAt: number } | null;
  capturing: boolean;
  closeError: Error | null;
  start: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  takeOver: ReturnType<typeof vi.fn>;
  handBack: ReturnType<typeof vi.fn>;
  record: ReturnType<typeof vi.fn>;
  storeFrame: ReturnType<typeof vi.fn>;
  endCapture: ReturnType<typeof vi.fn>;
  storage: ReturnType<typeof vi.fn>;
  touch: ReturnType<typeof vi.fn>;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function lastCreated(): FakeSession {
  return doubleOf<FakeSession>(fakes.created[fakes.created.length - 1]);
}

function loggedUser(userId: string): boolean {
  return logEvent.mock.calls.some((call) => {
    const event: unknown = call[0];
    if (typeof event !== "object" || event === null) return false;
    const metadata: unknown = Reflect.get(event, "metadata");
    return (
      typeof metadata === "object" &&
      metadata !== null &&
      Reflect.get(metadata, "userId") === userId
    );
  });
}

function contextOf(
  overrides: Partial<RuntimeExecutionContext> = {},
): RuntimeExecutionContext {
  return doubleOf<RuntimeExecutionContext>({
    userId: "u1",
    sessionId: "c1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize: vi.fn(),
    ...overrides,
  });
}

const store = {
  list: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
};

function managerOf(
  overrides: Partial<PicaOperatorBrowserDependencies> = {},
): PicaOperatorBrowser {
  return new PicaOperatorBrowser({
    launch: vi.fn(async () => doubleOf<Browser>({})),
    origins: () => ({ pages: ["https://pages.example"], services: [] }),
    store: doubleOf<PicaBrowserSessionStore>(store),
    readFile: vi.fn(async () => ({ content: "" })),
    ...overrides,
  });
}

const task = { task: "look" };

beforeEach(() => {
  vi.useFakeTimers();
  fakes.created.length = 0;
  fakes.counter = 0;
  fakes.startError = null;
  for (const mock of [
    runSessionTool,
    observePage,
    captureLiveFrame,
    navigate,
    checkedAddress,
    applyAdministratorInput,
    logEvent,
    logCaughtError,
    store.list,
    store.read,
    store.save,
    store.remove,
  ])
    mock.mockReset();
  observePage.mockResolvedValue({ text: '{"page":1}', images: [] });
  navigate.mockResolvedValue("Loaded");
  checkedAddress.mockResolvedValue("https://pages.example/x");
  store.list.mockResolvedValue([]);
  store.read.mockResolvedValue({ cookies: [], origins: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

async function openBrowser(
  manager: PicaOperatorBrowser,
  context = contextOf(),
  input: Record<string, unknown> = task,
): Promise<{
  outcome: Awaited<ReturnType<PicaOperatorBrowser["run"]>>;
  session: FakeSession;
}> {
  const outcome = await manager.run("browser_open", input, context);
  return { outcome, session: lastCreated() };
}

it("opens a blank browser and observes it", async () => {
  const manager = managerOf();
  const { outcome, session } = await openBrowser(manager);
  expect(outcome).toMatchObject({ ok: true, result: '{"page":1}' });
  expect(session.options).toMatchObject({
    device: "desktop",
    isAgent: false,
    profile: null,
  });
  expect(session.record).toHaveBeenCalledWith(
    "pica",
    "Opened a browser for: look",
    "completed",
  );
  expect(manager.scopeOf(session.id)).toBe(session.scope);
  expect(manager.scopeOf("none")).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
});

it("opens at an address with a saved profile and a device", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager, contextOf(), {
    task: "t",
    url: "https://pages.example/x",
    profile: "work",
    device: "mobile",
  });
  expect(store.read).toHaveBeenCalledWith("u1", "work");
  expect(session.options).toMatchObject({ device: "mobile", profile: "work" });
  expect(navigate).toHaveBeenCalled();
  expect(session.record).toHaveBeenCalledWith("pica", "Loaded", "completed");
});

it("needs a store for a saved profile", async () => {
  const manager = managerOf({ store: null });
  const { outcome } = await openBrowser(manager, contextOf(), {
    task: "t",
    profile: "work",
  });
  expect(outcome.error).toBe("SESSIONS_UNAVAILABLE");
});

it("opens as the own account of an agent", async () => {
  const selfState = vi.fn(() => ({ cookies: [], origins: [] }));
  const manager = managerOf({
    selfState: doubleOf(selfState),
    ownerName: () => "Agent",
  });
  const { session } = await openBrowser(manager, contextOf(), {
    task: "t",
    profile: "self",
  });
  expect(session.options).toMatchObject({
    profile: "self",
    isAgent: true,
    ownerName: "Agent",
  });
  const denied = await manager.run(
    "browser_open",
    { task: "t", profile: "other" },
    contextOf({ runId: "r2" }),
  );
  expect(denied.error).toBe("SESSION_DENIED");
  await manager.run("browser_open", task, contextOf({ runId: "r3" }));
  expect(selfState).toHaveBeenCalledTimes(2);
});

it("limits the browsers per person and in total", async () => {
  const manager = managerOf();
  await openBrowser(manager, contextOf({ runId: "1" }));
  await openBrowser(manager, contextOf({ runId: "2" }));
  const third = await manager.run(
    "browser_open",
    task,
    contextOf({ runId: "3" }),
  );
  expect(third.error).toBe("RESOURCE_LIMIT");
  await openBrowser(manager, contextOf({ userId: "u2", runId: "4" }));
  await openBrowser(manager, contextOf({ userId: "u2", runId: "5" }));
  const total = await manager.run(
    "browser_open",
    task,
    contextOf({ userId: "u3", runId: "6" }),
  );
  expect(total.error).toBe("RESOURCE_LIMIT");
});

it("closes the browser when starting fails", async () => {
  const manager = managerOf();
  fakes.startError = new PicaAdminError("NAVIGATION_FAILED");
  const outcome = await manager.run("browser_open", task, contextOf());
  expect(outcome.error).toBe("NAVIGATION_FAILED");
  expect(lastCreated().close).toHaveBeenCalled();
});

it("lists profiles of the person, of the own account, or none", async () => {
  store.list.mockResolvedValue([
    { name: "work", origins: ["https://a"], savedAt: "x" },
  ]);
  const stored = await managerOf().run("browser_profiles", {}, contextOf());
  expect(stored.result).toContain("work");
  const own = await managerOf({
    selfState: doubleOf(() => ({ cookies: [], origins: [] })),
  }).run("browser_profiles", {}, contextOf());
  expect(own.result).toContain("self");
  const none = await managerOf({ store: null }).run(
    "browser_profiles",
    {},
    contextOf(),
  );
  expect(none.result).toContain('"sessions":[]');
});

it("delegates other tools and forgets closed browsers", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  runSessionTool.mockImplementation(async (request, host) => {
    void request;
    expect(host.find(session.id)).toBe(session);
    expect(() => host.find("other")).toThrow("SESSION_DENIED");
    host.forget(session);
    await host.readFile(contextOf(), "a");
    return { ok: true, result: "done", error: null };
  });
  await expect(
    manager.run("browser_wait", {}, contextOf()),
  ).resolves.toMatchObject({
    result: "done",
  });
  expect(manager.scopeOf(session.id)).toBeNull();
});

it("refuses browsers of another job", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  runSessionTool.mockImplementation(async (request, host) => {
    void request;
    return host.find(session.id);
  });
  const outcome = await manager.run(
    "browser_wait",
    {},
    contextOf({ runId: "other" }),
  );
  expect(outcome.error).toBe("SESSION_DENIED");
});

it("rethrows unknown errors and errors of an aborted job", async () => {
  const manager = managerOf();
  runSessionTool.mockRejectedValue(new Error("boom"));
  await expect(manager.run("browser_wait", {}, contextOf())).rejects.toThrow(
    "boom",
  );
  const controller = new AbortController();
  controller.abort();
  runSessionTool.mockRejectedValue(new PicaAdminError("X"));
  await expect(
    manager.run("browser_wait", {}, contextOf({ signal: controller.signal })),
  ).rejects.toThrow("X");
});

it("ends all browsers of a job", async () => {
  const manager = managerOf();
  const first = (await openBrowser(manager, contextOf({ runId: "1" }))).session;
  const second = (await openBrowser(manager, contextOf({ runId: "2" })))
    .session;
  await manager.closeScope(contextOf({ runId: "1" }));
  expect(first.close).toHaveBeenCalled();
  expect(second.close).not.toHaveBeenCalled();
  expect(manager.scopeOf(first.id)).toBeNull();
});

it("shows an overview for everybody or for one person", async () => {
  const manager = managerOf();
  await openBrowser(manager, contextOf({ runId: "1" }));
  await openBrowser(manager, contextOf({ userId: "u2", runId: "2" }));
  store.list.mockResolvedValue([{ name: "n", origins: ["o"], savedAt: "s" }]);
  const all = await manager.overview(null);
  expect(all.browsers).toHaveLength(2);
  expect(all.savedSessions).toEqual([]);
  const mine = await manager.overview("u1");
  expect(mine.browsers).toHaveLength(1);
  expect(mine.savedSessions).toEqual([
    { name: "n", origins: ["o"], savedAt: "s" },
  ]);
  const without = await managerOf({ store: null }).overview("u1");
  expect(without.savedSessions).toEqual([]);
});

it("refreshes a stale frame once", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  captureLiveFrame.mockResolvedValue(Buffer.from("x"));
  await manager.frame("u1", session.id);
  expect(session.storeFrame).toHaveBeenCalled();
  expect(session.endCapture).toHaveBeenCalled();
  captureLiveFrame.mockResolvedValue(null);
  session.frame = { capturedAt: Date.now() - 5000 };
  await manager.frame(null, session.id);
  expect(session.storeFrame).toHaveBeenCalledTimes(1);
  session.frame = { capturedAt: Date.now() };
  await manager.frame("u1", session.id);
  expect(captureLiveFrame).toHaveBeenCalledTimes(2);
  session.frame = null;
  session.capturing = true;
  await manager.frame("u1", session.id);
  expect(captureLiveFrame).toHaveBeenCalledTimes(2);
  session.capturing = false;
  session.currentState = "stopped";
  await manager.frame("u1", session.id);
  expect(captureLiveFrame).toHaveBeenCalledTimes(2);
  await expect(manager.frame("u2", session.id)).rejects.toThrow(
    "SESSION_DENIED",
  );
  await expect(manager.frame(null, "none")).rejects.toThrow("SESSION_DENIED");
});

it("applies the controls of the administrator", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  const send = (
    command: PicaBrowserCommand,
    administrator?: string,
  ): ReturnType<PicaOperatorBrowser["command"]> =>
    manager.command("u1", session.id, command, administrator);
  await send({ command: "pause" });
  await send({ command: "resume" });
  await send({ command: "takeover" });
  await send({ command: "handback" });
  expect(session.pause).toHaveBeenCalled();
  expect(session.resume).toHaveBeenCalled();
  expect(session.takeOver).toHaveBeenCalled();
  expect(session.handBack).toHaveBeenCalled();
  await send({ command: "approveLocalWrites", approved: true });
  expect(session.areLocalWritesApproved).toBe(true);
  await send({ command: "approveLocalWrites", approved: false });
  expect(session.record).toHaveBeenCalledWith(
    "admin",
    "Withdrew the approval of changes to local services",
    "completed",
  );
  await send({ command: "saveSession", name: "keep" }, "admin1");
  expect(store.save).toHaveBeenCalledWith("u1", "keep", {
    cookies: [],
    origins: [],
  });
  await send({ command: "deleteSession", name: "keep" });
  expect(store.remove).toHaveBeenCalledWith("u1", "keep");
  await send({
    command: "input",
    input: { type: "scroll", x: 1, y: 1, deltaX: 0, deltaY: 1 },
  });
  expect(applyAdministratorInput).toHaveBeenCalled();
  await send({ command: "stop" });
  expect(session.stop).toHaveBeenCalled();
  const stopped = await manager.run(
    "browser_open",
    task,
    contextOf({ runId: "r1" }),
  );
  expect(stopped.error).toBe("STOPPED_BY_ADMIN");
  await manager.closeScope(contextOf());
  expect(loggedUser("admin1")).toBe(true);
});

it("audits with the person or the owner of the browser", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  await manager.command(null, session.id, { command: "pause" });
  expect(loggedUser("u1")).toBe(true);
});

it("works without a store for session commands", async () => {
  const manager = managerOf({ store: null });
  const { session } = await openBrowser(manager);
  await manager.command("u1", session.id, {
    command: "deleteSession",
    name: "x",
  });
  await expect(
    manager.command("u1", session.id, { command: "saveSession", name: "x" }),
  ).rejects.toThrow("SESSIONS_UNAVAILABLE");
});

it("hands out a download or refuses", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  expect(manager.download("u1", session.id, "d1")).toMatchObject({
    fileName: "a.txt",
  });
  expect(() => manager.download("u1", session.id, "zz")).toThrow(
    "DOWNLOAD_NOT_FOUND",
  );
});

it("closes idle, old and stale stopped browsers", async () => {
  const manager = managerOf();
  const idle = (await openBrowser(manager, contextOf({ runId: "1" }))).session;
  const fresh = (await openBrowser(manager, contextOf({ runId: "2" }))).session;
  idle.idle = 15 * 60_000 + 1;
  idle.closeError = new Error("close failed");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(idle.close).toHaveBeenCalled();
  expect(logCaughtError).toHaveBeenCalled();
  expect(fresh.close).not.toHaveBeenCalled();
  fresh.currentState = "stopped";
  fresh.idle = 5 * 60_000 + 1;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fresh.close).toHaveBeenCalled();
  const old = (await openBrowser(manager, contextOf({ runId: "3" }))).session;
  const young = (await openBrowser(manager, contextOf({ runId: "4" }))).session;
  young.currentState = "stopped";
  await vi.advanceTimersByTimeAsync(2 * 60 * 60_000 + 30_000);
  expect(old.close).toHaveBeenCalled();
  expect(young.close).not.toHaveBeenCalled();
});

it("keeps a browser that has no recorded start time", async () => {
  const manager = managerOf();
  const { session } = await openBrowser(manager);
  const started: unknown = Reflect.get(manager, "startedAt");
  if (started instanceof Map) started.delete(session.id);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(session.close).not.toHaveBeenCalled();
});
