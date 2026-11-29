import { beforeEach, expect, it, vi } from "vitest";

import { PicaAdminError } from "../admin/PicaAdminContracts";
import {
  browserFailure,
  changeViewport,
  checkedAddress,
  manageTabs,
  navigate,
  waitForPage,
} from "./PicaBrowserNavigation";

import type { PicaBrowserSession } from "./PicaBrowserSession";
import type { PicaBrowserOrigins } from "./PicaBrowserTargets";
import type { Mock } from "vitest";

type NavigationMock = Mock<() => Promise<null>>;
type VoidMock = Mock<() => Promise<void>>;
interface PageFixture {
  goto: NavigationMock;
  goBack: NavigationMock;
  goForward: NavigationMock;
  reload: NavigationMock;
  bringToFront: VoidMock;
  close: VoidMock;
  waitForTimeout: VoidMock;
  waitFor: VoidMock;
  getByText: Mock<() => { first: () => { waitFor: VoidMock } }>;
}

const { logCaughtError, resolveBrowserTarget, settlePage } = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  resolveBrowserTarget: vi.fn(),
  settlePage: vi.fn(async () => undefined),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));
vi.mock("./PicaBrowserObservation", () => ({ settlePage }));
vi.mock("./PicaBrowserTargets", () => ({ resolveBrowserTarget }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const origins = doubleOf<PicaBrowserOrigins>({ pages: [], services: [] });

function pageOf(overrides: Record<string, unknown> = {}): PageFixture {
  const waitFor = vi.fn(async () => undefined);
  return {
    goto: vi.fn(async () => null),
    goBack: vi.fn(async () => null),
    goForward: vi.fn(async () => null),
    reload: vi.fn(async () => null),
    bringToFront: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    waitFor,
    getByText: vi.fn(() => ({ first: () => ({ waitFor }) })),
    ...overrides,
  };
}

function sessionOf(
  page: ReturnType<typeof pageOf>,
  overrides: Record<string, unknown> = {},
): PicaBrowserSession {
  return doubleOf<PicaBrowserSession>({
    currentState: "running",
    currentDevice: "desktop",
    takeRefusal: () => null,
    storedDownloads: () => [],
    activePage: () => page,
    allowedOrigins: () => origins,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resolveBrowserTarget.mockImplementation(async (address: string) => ({
    url: new URL(address),
  }));
});

it("maps failures to stable codes", () => {
  const session = sessionOf(pageOf());
  const code = (error: unknown): string =>
    browserFailure(session, error).message;
  const timeout = new Error("slow");
  timeout.name = "TimeoutError";
  const own = new PicaAdminError("URL_DENIED");

  expect(browserFailure(session, own)).toBe(own);
  expect(code(timeout)).toBe("ACTION_TIMEOUT");
  expect(code(new Error("net::ERR_FAILED"))).toBe("NAVIGATION_FAILED");
  expect(code(new Error("Target closed"))).toBe("BROWSER_CLOSED");
  expect(code(new Error("element is not visible"))).toBe(
    "ELEMENT_NOT_ACTIONABLE",
  );
  expect(code(new Error("Unknown key: x"))).toBe("INVALID_KEYS");
  expect(logCaughtError).not.toHaveBeenCalled();
  expect(code("text")).toBe("BROWSER_ACTION_FAILED");
  expect(logCaughtError).toHaveBeenCalledTimes(1);
});

it("prefers the stopped state and the proxy refusal", () => {
  const stopped = sessionOf(pageOf(), { currentState: "stopped" });
  const refused = sessionOf(pageOf(), { takeRefusal: () => "URL_DENIED" });

  expect(browserFailure(stopped, new Error("x")).message).toBe(
    "STOPPED_BY_ADMIN",
  );
  expect(browserFailure(refused, new Error("x")).message).toBe("URL_DENIED");
});

it("checks addresses and adds a scheme when missing", async () => {
  await expect(checkedAddress(origins, undefined)).rejects.toThrow(
    "URL_REQUIRED",
  );
  await expect(checkedAddress(origins, "  ")).rejects.toThrow("URL_REQUIRED");
  await expect(checkedAddress(origins, "example.org/a")).resolves.toBe(
    "https://example.org/a",
  );
  await expect(checkedAddress(origins, "http://example.org/")).resolves.toBe(
    "http://example.org/",
  );
});

it("opens an address and moves in the history", async () => {
  const page = pageOf();
  const session = sessionOf(page);

  await expect(
    navigate(session, { browserId: "b", action: "goto", url: "example.org/x" }),
  ).resolves.toBe("Opened example.org/x");
  await expect(
    navigate(session, { browserId: "b", action: "back" }),
  ).resolves.toBe("Went back");
  await navigate(session, { browserId: "b", action: "forward" });
  await navigate(session, { browserId: "b", action: "reload" });

  expect(page.goBack).toHaveBeenCalledTimes(1);
  expect(page.goForward).toHaveBeenCalledTimes(1);
  expect(page.reload).toHaveBeenCalledTimes(1);
});

it("tolerates an aborted load only when a download arrived", async () => {
  const downloads: unknown[] = [];
  const aborted = new Error("net::ERR_ABORTED");
  const page = pageOf({
    goto: vi.fn(async () => {
      downloads.push({});
      throw aborted;
    }),
  });
  const session = sessionOf(page, { storedDownloads: () => downloads });
  const input = {
    browserId: "b",
    action: "goto",
    url: "example.org/f",
  } as const;

  await expect(navigate(session, input)).resolves.toBe("Opened example.org/f");

  const plain = pageOf({
    goto: vi.fn(async () => {
      throw aborted;
    }),
  });
  await expect(navigate(sessionOf(plain), input)).rejects.toBe(aborted);
  const other = new Error("boom");
  const failing = pageOf({
    goto: vi.fn(async () => {
      throw other;
    }),
  });
  await expect(navigate(sessionOf(failing), input)).rejects.toBe(other);
  const text = pageOf({
    goto: vi.fn(async () => {
      throw "text";
    }),
  });
  await expect(navigate(sessionOf(text), input)).rejects.toBe("text");
});

it("lists, opens, switches and closes tabs", async () => {
  const first = pageOf();
  const second = pageOf();
  const fresh = pageOf();
  const session = sessionOf(first, {
    requireContext: () => ({ newPage: async () => fresh }),
    activate: (index: number) => (index === 0 ? first : second),
    openPages: () => [first, second],
  });
  const tabs = (
    action: string,
    extra: Record<string, unknown> = {},
  ): ReturnType<typeof manageTabs> =>
    manageTabs(
      session,
      doubleOf<Parameters<typeof manageTabs>[1]>({
        browserId: "b",
        action,
        ...extra,
      }),
    );

  await expect(tabs("list")).resolves.toBe("Listed the tabs");
  await expect(tabs("open")).resolves.toBe("Opened a new tab");
  expect(fresh.goto).not.toHaveBeenCalled();
  await tabs("open", { url: "example.org" });
  expect(fresh.goto).toHaveBeenCalledTimes(1);
  await expect(tabs("switch")).resolves.toBe("Switched to tab 0");
  await expect(tabs("switch", { tab: 1 })).resolves.toBe("Switched to tab 1");
  await expect(tabs("close")).resolves.toBe("Closed tab 0");
  await expect(tabs("close", { tab: 1 })).resolves.toBe("Closed tab 1");
  await expect(tabs("close", { tab: 5 })).rejects.toThrow("TAB_NOT_FOUND");
});

it("refuses to close the last tab", async () => {
  const page = pageOf();
  const session = sessionOf(page, { openPages: () => [page] });

  await expect(
    manageTabs(session, { browserId: "b", action: "close" }),
  ).rejects.toThrow("LAST_TAB");
});

it("switches the device and resizes the viewport", async () => {
  const page = pageOf();
  const changeDevice = vi.fn(async () => "https://example.org/p");
  const resize = vi.fn(async () => undefined);
  const session = sessionOf(page, { changeDevice, resize });
  const viewport = (
    extra: Record<string, unknown>,
  ): ReturnType<typeof changeViewport> =>
    changeViewport(
      session,
      doubleOf<Parameters<typeof changeViewport>[1]>({
        browserId: "b",
        ...extra,
      }),
    );

  await expect(viewport({ device: "mobile" })).resolves.toBe(
    "Switched to the mobile view",
  );
  expect(page.goto).toHaveBeenCalledTimes(1);
  changeDevice.mockResolvedValueOnce("about:blank");
  await viewport({ device: "mobile" });
  expect(page.goto).toHaveBeenCalledTimes(1);
  await expect(viewport({ width: 500, height: 600 })).resolves.toBe(
    "Resized to 500x600",
  );
  await expect(viewport({ device: "desktop" })).resolves.toBe(
    "Stayed in the desktop view",
  );
  await expect(viewport({ width: 500 })).rejects.toThrow("VIEWPORT_REQUIRED");
});

it("waits for text or for a time", async () => {
  const page = pageOf();
  const session = sessionOf(page);

  await expect(
    waitForPage(session, { browserId: "b", text: "Done" }),
  ).resolves.toBe("Waited for text to appear");
  await expect(waitForPage(session, { browserId: "b" })).resolves.toBe(
    "Waited 1 s",
  );
  await waitForPage(session, { browserId: "b", seconds: 2 });
  expect(page.waitForTimeout).toHaveBeenLastCalledWith(2000);
});
