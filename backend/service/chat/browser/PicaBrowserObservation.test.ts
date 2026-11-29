import { beforeEach, expect, it, vi } from "vitest";

import {
  captureLiveFrame,
  observePage,
  settlePage,
} from "./PicaBrowserObservation";

import type { PicaBrowserSession } from "./PicaBrowserSession";
import type { Mock } from "vitest";

type AsyncMock = Mock<() => Promise<unknown>>;
interface ObservationPage {
  evaluate: AsyncMock;
  waitForLoadState: Mock<() => Promise<void>>;
  waitForTimeout: Mock<() => Promise<void>>;
  viewportSize: () => { width: number; height: number } | null;
  screenshot: Mock<(options: unknown) => Promise<unknown>>;
  locator: Mock<
    (selector: string) => { selector: string; ariaSnapshot: AsyncMock }
  >;
}

const { logCaughtError } = vi.hoisted(() => ({ logCaughtError: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function factsOf(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    url: "https://example.org/a?token=1",
    title: "Title",
    viewport: { width: 100, height: 50 },
    scroll: { x: 0, y: 0, maxX: 0, maxY: 100 },
    total: 3,
    frames: 0,
    elements: [{ ref: "e1", role: "button", name: "Go", box: [0, 0, 1, 1] }],
    text: "x".repeat(9000),
    ...overrides,
  };
}

interface PageOptions {
  readonly evaluate?: AsyncMock;
  readonly viewport?: { width: number; height: number } | null;
  readonly screenshot?: Mock<(options: unknown) => Promise<unknown>>;
  readonly aria?: AsyncMock;
}

function pageOf(options: PageOptions = {}): ObservationPage {
  return {
    evaluate: options.evaluate ?? vi.fn(async () => factsOf()),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    viewportSize: () =>
      options.viewport === undefined
        ? { width: 100, height: 50 }
        : options.viewport,
    screenshot:
      options.screenshot ?? vi.fn(async () => Buffer.from("jpeg-bytes")),
    locator: vi.fn((selector: string) => ({
      selector,
      ariaSnapshot: options.aria ?? vi.fn(async () => "- tree"),
    })),
  };
}

function sessionOf(
  page: ReturnType<typeof pageOf>,
  overrides: Record<string, unknown> = {},
  sensitive = false,
): PicaBrowserSession {
  const names = new Map<string, string>();
  return doubleOf<PicaBrowserSession>({
    id: "s1",
    referenceKey: "key",
    currentState: "running",
    currentDevice: "desktop",
    sensitivePages: { has: () => sensitive },
    elementNames: names,
    shots: { run: (task: () => Promise<unknown>) => task() },
    activePage: () => page,
    tabList: () => [
      { index: 0, url: "a", title: "a", isActive: false },
      { index: 1, url: "b", title: "b", isActive: true },
    ],
    takeNotes: () => ["note"],
    ...overrides,
  });
}

function reportOf(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected an observation object");
  }
  return Object.fromEntries(Object.entries(parsed));
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("settles a page even when it never finishes loading", async () => {
  const page = pageOf();
  page.waitForLoadState.mockRejectedValueOnce(new Error("timeout"));

  await settlePage(doubleOf(page));

  expect(page.waitForTimeout).toHaveBeenCalledWith(200);
});

it("reports a brief observation with a clipped screenshot", async () => {
  const page = pageOf();
  const session = sessionOf(page);

  const reply = await observePage(session, {
    detail: "brief",
    fullPage: true,
  });
  const report = reportOf(reply.text);

  expect(report).toMatchObject({
    browserId: "s1",
    tab: { index: 1, count: 2 },
    moreElements: 2,
    notices: ["note"],
    screenshot: "attached",
  });
  expect(report.url).not.toContain("token=1");
  expect(report.text).toHaveLength(1500);
  expect(report.aria).toBeUndefined();
  expect(report.frames).toBeUndefined();
  expect(report.privacy).toBeUndefined();
  expect(reply.images[0].data).toBe(
    Buffer.from("jpeg-bytes").toString("base64"),
  );
  expect(page.screenshot).toHaveBeenCalledWith(
    expect.objectContaining({ clip: { x: 0, y: 0, width: 100, height: 150 } }),
  );
  expect(session.elementNames.get("e1")).toBe('button "Go"');
});

it("adds text, the accessibility tree and frames to a full observation", async () => {
  const page = pageOf({
    evaluate: vi.fn(async () => factsOf({ frames: 2 })),
    viewport: null,
  });
  const reply = await observePage(sessionOf(page), {
    detail: "full",
    fullPage: true,
  });
  const report = reportOf(reply.text);

  expect(report.text).toHaveLength(8000);
  expect(report.aria).toBe("- tree");
  expect(report.frames).toBe(2);
  expect(page.screenshot.mock.calls[0]?.[0]).not.toHaveProperty("clip");
});

it("leaves out the accessibility tree when it cannot be read", async () => {
  const page = pageOf({
    aria: vi.fn(async () => {
      throw new Error("busy");
    }),
  });
  const reply = await observePage(sessionOf(page), { detail: "full" });

  expect(reportOf(reply.text).aria).toBeUndefined();
});

it("withholds values on pages an administrator typed into", async () => {
  const page = pageOf();
  const reply = await observePage(sessionOf(page, {}, true), {
    detail: "full",
  });
  const report = reportOf(reply.text);

  expect(report.privacy).toContain("withheld");
  expect(report.aria).toBeUndefined();
  expect(page.locator).toHaveBeenCalledTimes(2);
});

it("draws the references over an annotated screenshot", async () => {
  const evaluate = vi
    .fn<() => Promise<unknown>>()
    .mockResolvedValueOnce(factsOf())
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("gone"));
  const page = pageOf({ evaluate });
  const reply = await observePage(sessionOf(page), {
    detail: "screen",
    annotate: true,
  });
  const report = reportOf(reply.text);

  expect(report.screenshot).toContain("references drawn");
  expect(report.text).toBeUndefined();
  expect(evaluate).toHaveBeenCalledTimes(3);
});

it("reads the facts again after the page navigated", async () => {
  const evaluate = vi
    .fn<() => Promise<unknown>>()
    .mockRejectedValueOnce(new Error("Execution context was destroyed"))
    .mockResolvedValueOnce(factsOf());
  const page = pageOf({ evaluate });

  await observePage(sessionOf(page), { detail: "screen" });

  expect(evaluate).toHaveBeenCalledTimes(2);
});

it("rethrows other failures while reading the facts", async () => {
  const failure = new Error("broken");
  const page = pageOf({
    evaluate: vi.fn<() => Promise<unknown>>().mockRejectedValue(failure),
  });
  await expect(observePage(sessionOf(page), { detail: "screen" })).rejects.toBe(
    failure,
  );

  const text = pageOf({
    evaluate: vi.fn<() => Promise<unknown>>().mockRejectedValue("text"),
  });
  await expect(observePage(sessionOf(text), { detail: "screen" })).rejects.toBe(
    "text",
  );
});

it("maps screenshot failures to a stable error", async () => {
  const screenshot = vi
    .fn<(options: unknown) => Promise<unknown>>()
    .mockRejectedValue(new Error("no"));
  const page = pageOf({ screenshot });

  await expect(
    observePage(sessionOf(page), { detail: "screen" }),
  ).rejects.toThrow("SCREENSHOT_FAILED");
  expect(logCaughtError).toHaveBeenCalledTimes(1);
  await expect(
    observePage(sessionOf(page, { currentState: "stopped" }), {
      detail: "screen",
    }),
  ).rejects.toThrow("STOPPED_BY_ADMIN");
});

function bulkyElement(
  index: number,
  optionCount = 25,
): {
  ref: string;
  role: string;
  name: string;
  box: number[];
  href: string;
  value: string;
  options: string[];
} {
  return {
    ref: `e${index}`,
    role: "combobox",
    name: "n".repeat(200),
    box: [0, 0, 1, 1],
    href: "h".repeat(300),
    value: "v".repeat(200),
    options: Array.from({ length: optionCount }, () => "o".repeat(100)),
  };
}

it("shrinks the element list to fit the result limit", async () => {
  const elements = Array.from({ length: 30 }, (_, index) =>
    bulkyElement(index, 5),
  );
  const page = pageOf({
    evaluate: vi.fn(async () => factsOf({ elements, total: 30 })),
  });
  const reply = await observePage(sessionOf(page), { detail: "screen" });
  const report = reportOf(reply.text);

  expect(reply.text.length).toBeLessThanOrEqual(30_000);
  expect(report.moreElements).toBe(true);
  expect(Array.isArray(report.elements)).toBe(true);
  if (!Array.isArray(report.elements)) throw new Error("Expected elements");
  expect(report.elements.length).toBeGreaterThanOrEqual(20);
});

it("drops the text when even twenty elements are too large", async () => {
  const elements = Array.from({ length: 150 }, (_, index) =>
    bulkyElement(index),
  );
  const page = pageOf({
    evaluate: vi.fn(async () => factsOf({ elements, total: 150 })),
  });
  const reply = await observePage(sessionOf(page), { detail: "full" });

  expect(reportOf(reply.text).text).toBe("");
});

it("captures the live frame or nothing", async () => {
  const page = pageOf();
  await expect(captureLiveFrame(sessionOf(page))).resolves.toEqual(
    Buffer.from("jpeg-bytes"),
  );

  const failing = pageOf({
    screenshot: vi
      .fn<(options: unknown) => Promise<unknown>>()
      .mockRejectedValue(new Error()),
  });
  await expect(captureLiveFrame(sessionOf(failing))).resolves.toBeNull();
});
