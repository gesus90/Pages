import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentBrowserService } from "./AgentBrowserService";

import type {
  AgentBrowserLease,
  AgentBrowserSessions,
} from "./AgentBrowserSessions";
import type { PicaOperatorBrowserDependencies } from "./PicaOperatorBrowser";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaBrowserCommand } from "@/definition/PicaBrowser";
import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  dependencies: [] as unknown[],
  browsers: {
    run: vi.fn(async () => ({ ok: true, result: "ran", error: null })),
    scopeOf: vi.fn<(browserId: string) => string | null>(() => null),
    overview: vi.fn(async () => ({ browsers: [] })),
    frame: vi.fn(async () => null),
    command: vi.fn(async () => ({ id: "view" })),
    closeScope: vi.fn(async () => {}),
  },
  shutdown: [] as (() => Promise<void>)[],
  logCaughtError: vi.fn(),
  launchPicaBrowser: vi.fn(),
}));

vi.mock("./PicaOperatorBrowser", () => ({
  PicaOperatorBrowser: class {
    public constructor(dependencies: unknown) {
      mocks.dependencies.push(dependencies);
      Object.assign(this, mocks.browsers);
    }
  },
}));
vi.mock("../admin/PicaBrowserSandbox", () => ({
  launchPicaBrowser: mocks.launchPicaBrowser,
}));
vi.mock("./PicaBrowserOutcome", () => ({
  browserFailureOutcome: (code: string) => ({
    ok: false,
    result: null,
    error: code,
  }),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));
vi.mock("@/backend/runtime/ProcessLifecycle", () => ({
  registerShutdownTask: (task: () => Promise<void>) => {
    mocks.shutdown.push(task);
  },
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const scope = JSON.stringify(["u1", "s1", "r1"]);

function contextOf(authorize = vi.fn(async () => {})): RuntimeExecutionContext {
  return {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize,
  };
}

function leaseOf(context: RuntimeExecutionContext): AgentBrowserLease {
  return {
    context,
    storage: { cookies: [], origins: [] },
    file: "/mount/abc/storage-state.json",
    ownerName: "Agent",
  };
}

function setup(
  options: Partial<Pick<PicaOperatorBrowserDependencies, "launch">> = {},
): {
  context: RuntimeExecutionContext;
  lease: AgentBrowserLease;
  sessions: {
    issue: Mock<() => Promise<AgentBrowserLease>>;
    release: Mock<() => Promise<void>>;
    close: Mock<() => Promise<void>>;
  };
  service: AgentBrowserService;
  dependencies: PicaOperatorBrowserDependencies;
} {
  const context = contextOf();
  const lease = leaseOf(context);
  const sessions = {
    issue: vi.fn(async () => lease),
    release: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const service = new AgentBrowserService(
    doubleOf<AgentBrowserSessions>(sessions),
    {
      origins: () =>
        doubleOf<ReturnType<PicaOperatorBrowserDependencies["origins"]>>([]),
      ...options,
    },
  );
  const dependencies = doubleOf<PicaOperatorBrowserDependencies>(
    mocks.dependencies.at(-1),
  );
  return { context, lease, sessions, service, dependencies };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.dependencies.length = 0;
  mocks.shutdown.length = 0;
  vi.clearAllMocks();
  mocks.browsers.scopeOf.mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

it("wires the operator browser to the lease of the job", async () => {
  const { context, lease, service, dependencies } = setup();
  await service.bind(context);
  expect(dependencies.launch).toBe(mocks.launchPicaBrowser);
  expect(dependencies.store).toBeNull();
  expect(dependencies.selfState?.(context)).toBe(lease.storage);
  expect(dependencies.ownerName?.(context)).toBe("Agent");
  await expect(dependencies.readFile(context, "a")).rejects.toThrow(
    "SESSION_DENIED",
  );
});

it("uses a given launcher", () => {
  const launch = vi.fn();
  const { dependencies } = setup({ launch });
  expect(dependencies.launch).toBe(launch);
});

it("describes the private mount and the profile", async () => {
  const { context, service } = setup();
  expect(() => service.mount(context)).toThrow("SESSION_DENIED");
  await service.bind(context);
  expect(service.mount(context)).toBe("/mount/abc");
  expect(service.usage(context)).toContain(
    JSON.stringify("/mount/abc/storage-state.json"),
  );
});

it("refuses a lease whose job has been aborted", async () => {
  const { context, lease, service } = setup();
  const controller = new AbortController();
  controller.abort();
  await service.bind(context);
  const aborted = leaseOf({ ...context, signal: controller.signal });
  Object.assign(lease, aborted);
  expect(() => service.mount(context)).toThrow("SESSION_DENIED");
});

it("runs the agent catalog after authorizing", async () => {
  const { context, lease, service } = setup();
  await service.bind(context);
  await expect(
    service.run("browser_click", { browserId: "x" }, context),
  ).resolves.toMatchObject({ result: "ran" });
  expect(lease.context.authorize).toHaveBeenCalled();
  await expect(service.run("browser_upload", {}, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "SESSION_DENIED",
  });
  await expect(
    service.run("browser_click", {}, { ...contextOf(), runId: "other" }),
  ).rejects.toThrow("SESSION_DENIED");
});

it("answers a call after the browser was stopped by an administrator", async () => {
  const { context, service, sessions } = setup();
  await service.bind(context);
  mocks.browsers.scopeOf.mockReturnValue(scope);
  await service.command("b1", { command: "stop" }, "admin");
  expect(sessions.release).toHaveBeenCalledWith(scope);
  expect(mocks.browsers.closeScope).toHaveBeenCalledWith(context);
  await expect(service.run("browser_click", {}, context)).resolves.toEqual({
    ok: false,
    result: null,
    error: "STOPPED_BY_ADMIN",
  });
  await service.release(context);
  await expect(service.run("browser_click", {}, context)).rejects.toThrow(
    "SESSION_DENIED",
  );
});

it("exposes the live view of the administrator", async () => {
  const { service } = setup();
  expect(service.has("b1")).toBe(false);
  mocks.browsers.scopeOf.mockReturnValue(scope);
  expect(service.has("b1")).toBe(true);
  await service.overview();
  expect(mocks.browsers.overview).toHaveBeenCalledWith(null);
  await expect(service.frame("b1")).resolves.toBeNull();
  expect(mocks.browsers.frame).toHaveBeenCalledWith(null, "b1");
});

it("lets administrators pause but not inject profiles", async () => {
  const { context, service, sessions } = setup();
  await service.bind(context);
  await expect(
    service.command(
      "b1",
      doubleOf<PicaBrowserCommand>({ command: "saveSession" }),
      "admin",
    ),
  ).rejects.toThrow("SESSION_DENIED");
  mocks.browsers.scopeOf.mockReturnValue(scope);
  await expect(
    service.command("b1", { command: "pause" }, "admin"),
  ).resolves.toEqual({ id: "view" });
  mocks.browsers.scopeOf.mockReturnValue("[]");
  await service.command("b1", { command: "stop" }, "admin");
  mocks.browsers.scopeOf.mockReturnValue(null);
  await service.command("b1", { command: "stop" }, "admin");
  expect(sessions.release).not.toHaveBeenCalled();
});

it("closes the scope even when the session release fails", async () => {
  const { context, service, sessions } = setup();
  await service.bind(context);
  sessions.release.mockRejectedValueOnce(new Error("disk"));
  await expect(service.release(context)).rejects.toThrow("disk");
  expect(mocks.browsers.closeScope).toHaveBeenCalledWith(context);
});

it("releases a lease whose authorization fails on the recheck", async () => {
  const { context, lease, service, sessions } = setup();
  await service.bind(context);
  vi.mocked(lease.context.authorize).mockRejectedValue(new Error("gone"));
  await vi.advanceTimersByTimeAsync(250);
  expect(sessions.release).toHaveBeenCalledWith(scope);
  expect(mocks.logCaughtError).not.toHaveBeenCalled();
});

it("logs a release failure of the recheck", async () => {
  const { context, lease, service, sessions } = setup();
  await service.bind(context);
  vi.mocked(lease.context.authorize).mockRejectedValue(new Error("gone"));
  sessions.release.mockRejectedValue(new Error("disk"));
  await vi.advanceTimersByTimeAsync(250);
  expect(mocks.logCaughtError).toHaveBeenCalledWith(
    "AgentBrowserService",
    expect.any(Error),
  );
});

it("does not overlap rechecks", async () => {
  const { context, lease, service } = setup();
  await service.bind(context);
  let finish: () => void = () => {};
  vi.mocked(lease.context.authorize).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(750);
  expect(lease.context.authorize).toHaveBeenCalledOnce();
  finish();
  await vi.advanceTimersByTimeAsync(250);
  expect(lease.context.authorize).toHaveBeenCalledTimes(2);
});

it("releases every lease and closes the sessions on shutdown", async () => {
  const { context, service, sessions } = setup();
  await service.bind(context);
  await mocks.shutdown[0]?.();
  expect(sessions.release).toHaveBeenCalledWith(scope);
  expect(sessions.close).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
