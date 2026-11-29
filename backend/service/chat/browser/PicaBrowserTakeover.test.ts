import { beforeEach, expect, it, vi } from "vitest";

import { applyAdministratorInput } from "./PicaBrowserTakeover";

import type { PicaBrowserInput } from "@/definition/PicaBrowser";
import type { PicaBrowserSession } from "./PicaBrowserSession";
import type { Mock } from "vitest";

type ActionMock = Mock<() => void>;
interface TakeoverFixture {
  page: {
    mouse: { click: ActionMock; move: ActionMock; wheel: ActionMock };
    keyboard: { type: ActionMock; press: ActionMock };
    goto: ActionMock;
    goBack: ActionMock;
    goForward: ActionMock;
    reload: ActionMock;
    evaluate: Mock<() => Promise<void>>;
    waitForTimeout: ActionMock;
  };
  session: {
    record: ActionMock;
    touch: ActionMock;
    sensitivePages: Set<unknown>;
  };
  typed: PicaBrowserSession;
}

const checkedAddress = vi.hoisted(() => vi.fn());

vi.mock("./PicaBrowserNavigation", () => ({
  checkedAddress,
  browserFailure: (session: unknown, error: unknown) => {
    void session;
    return new Error(`failure:${String(error)}`);
  },
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function setup(state = "takeover"): TakeoverFixture {
  const sensitive = new Set<unknown>();
  const page = {
    mouse: { click: vi.fn(), move: vi.fn(), wheel: vi.fn() },
    keyboard: { type: vi.fn(), press: vi.fn() },
    goto: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    evaluate: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(),
  };
  const session = {
    currentState: state,
    sensitivePages: sensitive,
    queue: { run: async (work: () => Promise<unknown>) => work() },
    touch: vi.fn(),
    record: vi.fn(),
    activePage: () => page,
    allowedOrigins: () => ({ pages: [], services: [] }),
  };
  return { page, session, typed: doubleOf<PicaBrowserSession>(session) };
}

beforeEach(() => {
  checkedAddress.mockReset();
  checkedAddress.mockResolvedValue("https://ok.example/");
});

it("refuses input outside the takeover", async () => {
  const { typed } = setup("running");
  await expect(
    applyAdministratorInput(typed, {
      type: "scroll",
      x: 1,
      y: 1,
      deltaX: 0,
      deltaY: 1,
    }),
  ).rejects.toThrow("NOT_IN_TAKEOVER");
});

async function apply(input: PicaBrowserInput): Promise<TakeoverFixture> {
  const fixture = setup();
  await applyAdministratorInput(fixture.typed, input);
  return fixture;
}

it("clicks and scrolls", async () => {
  const click = await apply({ type: "click", x: 1.4, y: 2.6 });
  expect(click.page.mouse.click).toHaveBeenCalledWith(1.4, 2.6, {
    clickCount: 1,
  });
  expect(click.session.record).toHaveBeenCalledWith(
    "admin",
    "Clicked at (1, 3)",
    "completed",
  );
  const double = await apply({ type: "click", x: 1, y: 2, clicks: 2 });
  expect(double.page.mouse.click).toHaveBeenCalledWith(1, 2, { clickCount: 2 });
  const scroll = await apply({
    type: "scroll",
    x: 1,
    y: 2,
    deltaX: 3,
    deltaY: 4,
  });
  expect(scroll.page.mouse.wheel).toHaveBeenCalledWith(3, 4);
  expect(scroll.session.record).toHaveBeenCalledWith(
    "admin",
    "Scrolled",
    "completed",
  );
});

it("marks the page as typed on text and single keys", async () => {
  const text = await apply({ type: "text", text: "secret" });
  expect(text.page.keyboard.type).toHaveBeenCalledWith("secret");
  expect(text.session.sensitivePages.size).toBe(1);
  expect(text.session.record).toHaveBeenCalledWith(
    "admin",
    "Typed 6 character(s)",
    "completed",
  );
  const single = setup();
  single.page.evaluate.mockRejectedValue(new Error("x"));
  await applyAdministratorInput(single.typed, { type: "key", key: "a" });
  expect(single.session.sensitivePages.size).toBe(1);
  const named = await apply({ type: "key", key: "Enter" });
  expect(named.session.sensitivePages.size).toBe(0);
  expect(named.session.record).toHaveBeenCalledWith(
    "admin",
    "Pressed Enter",
    "completed",
  );
});

it("navigates and moves in the history", async () => {
  const navigate = await apply({ type: "navigate", url: "https://x.example" });
  expect(navigate.page.goto).toHaveBeenCalledWith("https://ok.example/", {
    waitUntil: "domcontentloaded",
  });
  expect(navigate.session.record).toHaveBeenCalledWith(
    "admin",
    "Opened an address",
    "completed",
  );
  const back = await apply({ type: "history", direction: "back" });
  expect(back.page.goBack).toHaveBeenCalled();
  const forward = await apply({ type: "history", direction: "forward" });
  expect(forward.page.goForward).toHaveBeenCalled();
  const reload = await apply({ type: "history", direction: "reload" });
  expect(reload.page.reload).toHaveBeenCalled();
  expect(reload.session.record).toHaveBeenCalledWith(
    "admin",
    "Went reload",
    "completed",
  );
});

it("records a failure and rethrows it as a browser failure", async () => {
  const fixture = setup();
  fixture.page.mouse.click.mockRejectedValue(new Error("bad"));
  await expect(
    applyAdministratorInput(fixture.typed, { type: "click", x: 1, y: 1 }),
  ).rejects.toThrow("failure:Error: bad");
  expect(fixture.session.record).toHaveBeenCalledWith(
    "admin",
    "Clicked at (1, 1)",
    "failed",
  );
});
