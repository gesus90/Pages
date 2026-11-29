import { expect, it, vi } from "vitest";

import {
  click,
  drag,
  hover,
  labelOf,
  locateElement,
  press,
  resolvePlace,
  scroll,
} from "./PicaBrowserActions";

import type { PicaBrowserElement } from "./PicaBrowserActions";
import type { PicaBrowserSession } from "./PicaBrowserSession";

vi.mock("./PicaBrowserObservation", () => ({
  settlePage: vi.fn(async () => {}),
}));

const browserId = "123e4567-e89b-12d3-a456-426614174000";

type MockCall = ReturnType<typeof vi.fn>;

interface ElementFixture {
  scrollIntoViewIfNeeded: MockCall;
  boundingBox: MockCall;
  dblclick: MockCall;
  click: MockCall;
  evaluate: MockCall;
}

interface PageFixture {
  dispose: MockCall;
  mouse: {
    click: MockCall;
    move: MockCall;
    down: MockCall;
    up: MockCall;
    wheel: MockCall;
  };
  keyboard: { press: MockCall };
  waitForTimeout: MockCall;
  viewportSize: MockCall;
  evaluate: MockCall;
  evaluateHandle: MockCall;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function elementOf(
  box: unknown = { x: 10, y: 20, width: 100, height: 50 },
): ElementFixture {
  return {
    scrollIntoViewIfNeeded: vi.fn(async () => {}),
    boundingBox: vi.fn(async () => box),
    dblclick: vi.fn(async () => {}),
    click: vi.fn(async () => {}),
    evaluate: vi.fn(async () => {}),
  };
}

function pageOf(
  element: ReturnType<typeof elementOf> | null,
  secret = false,
): PageFixture {
  const dispose = vi.fn(async () => {});
  return {
    dispose,
    mouse: {
      click: vi.fn(async () => {}),
      move: vi.fn(async () => {}),
      down: vi.fn(async () => {}),
      up: vi.fn(async () => {}),
      wheel: vi.fn(async () => {}),
    },
    keyboard: { press: vi.fn(async () => {}) },
    waitForTimeout: vi.fn(async () => {}),
    viewportSize: vi.fn(() => ({ width: 400, height: 200 })),
    evaluate: vi.fn(async () => secret),
    evaluateHandle: vi.fn(async () => ({
      asElement: () => element,
      dispose,
    })),
  };
}

function sessionOf(
  page: ReturnType<typeof pageOf>,
): PicaBrowserSession & { dialogAnswer: string | null } {
  return doubleOf<PicaBrowserSession & { dialogAnswer: string | null }>({
    activePage: () => page,
    referenceKey: "key",
    elementNames: new Map([["e1", "Save"]]),
    dialogAnswer: null,
  });
}

it("locates an element and reports a stale reference", async () => {
  const element = elementOf();
  const found = await locateElement(sessionOf(pageOf(element)), "e1");
  expect(found).toBe(doubleOf<PicaBrowserElement>(element));
  const page = pageOf(null);
  await expect(locateElement(sessionOf(page), "e1")).rejects.toThrow(
    "STALE_REF",
  );
  expect(page.dispose).toHaveBeenCalled();
});

it("labels elements with or without a name", () => {
  const session = sessionOf(pageOf(null));
  expect(labelOf(session, "e1")).toBe("e1 (Save)");
  expect(labelOf(session, "e2")).toBe("e2 (element)");
});

it("resolves places from references and coordinates", async () => {
  const element = elementOf();
  const place = await resolvePlace(sessionOf(pageOf(element)), { ref: "e1" });
  expect(place).toMatchObject({ x: 60, y: 45 });
  await expect(
    resolvePlace(sessionOf(pageOf(elementOf(null))), { ref: "e1" }),
  ).rejects.toThrow("ELEMENT_NOT_ACTIONABLE");
  const session = sessionOf(pageOf(null));
  await expect(resolvePlace(session, { x: 1 })).rejects.toThrow(
    "TARGET_REQUIRED",
  );
  await expect(resolvePlace(session, { y: 1 })).rejects.toThrow(
    "TARGET_REQUIRED",
  );
  await expect(resolvePlace(session, { x: 1, y: 2 })).resolves.toEqual({
    x: 1,
    y: 2,
    element: null,
  });
});

it("clicks and double-clicks elements", async () => {
  const element = elementOf();
  const page = pageOf(element);
  const session = sessionOf(page);
  await expect(click(session, { browserId, ref: "e1" })).resolves.toBe(
    "Clicked e1 (Save)",
  );
  expect(element.click).toHaveBeenCalledWith({ button: "left", timeout: 6000 });
  await expect(
    click(session, {
      browserId,
      ref: "e1",
      double: true,
      button: "right",
      dialog: "accept",
    }),
  ).resolves.toBe("Double-clicked e1 (Save)");
  expect(element.dblclick).toHaveBeenCalledWith({
    button: "right",
    timeout: 6000,
  });
  expect(session.dialogAnswer).toBeNull();
});

it("clicks coordinates and resets the dialog answer on failure", async () => {
  const page = pageOf(null);
  const session = sessionOf(page);
  await expect(click(session, { browserId, x: 3, y: 4 })).resolves.toBe(
    "Clicked (3, 4)",
  );
  expect(page.mouse.click).toHaveBeenCalledWith(3, 4, {
    button: "left",
    clickCount: 1,
  });
  await click(session, { browserId, x: 3, y: 4, double: true });
  expect(page.mouse.click).toHaveBeenLastCalledWith(3, 4, {
    button: "left",
    clickCount: 2,
  });
  await expect(click(session, { browserId })).rejects.toThrow(
    "TARGET_REQUIRED",
  );
  expect(session.dialogAnswer).toBeNull();
});

it("names unknown coordinates with a placeholder in the log", async () => {
  const session = sessionOf(pageOf(null));
  // The coordinates vanish after the place is resolved, as in a changing object.
  const reads = { x: 0, y: 0 };
  const input = {
    browserId,
    get x(): number | undefined {
      reads.x += 1;
      return reads.x <= 2 ? 1 : undefined;
    },
    get y(): number | undefined {
      reads.y += 1;
      return reads.y <= 2 ? 2 : undefined;
    },
  };
  await expect(click(session, input)).resolves.toBe("Clicked (?, ?)");
});

it("hovers over elements and points", async () => {
  const page = pageOf(elementOf());
  const session = sessionOf(page);
  await expect(hover(session, { ref: "e1" })).resolves.toBe(
    "Hovered e1 (Save)",
  );
  await expect(hover(session, { x: 5, y: 6 })).resolves.toBe("Hovered (5, 6)");
  expect(page.mouse.move).toHaveBeenCalledWith(5, 6, { steps: 4 });
});

it("presses keys and refuses single characters in secret fields", async () => {
  const page = pageOf(null);
  const session = sessionOf(page);
  await expect(
    press(session, { browserId, keys: "Enter", dialog: "dismiss" }),
  ).resolves.toBe("Pressed Enter");
  await press(session, { browserId, keys: "a" });
  expect(page.keyboard.press).toHaveBeenCalledWith("a");
  const secretPage = pageOf(null, true);
  await expect(
    press(sessionOf(secretPage), { browserId, keys: "a" }),
  ).rejects.toThrow("CREDENTIAL_DENIED");
  await expect(
    press(sessionOf(secretPage), { browserId, keys: "Enter" }),
  ).resolves.toBe("Pressed Enter");
});

it("scrolls an element or the page", async () => {
  const element = elementOf();
  const session = sessionOf(pageOf(element));
  await expect(
    scroll(session, { browserId, direction: "left", amount: 10, ref: "e1" }),
  ).resolves.toBe("Scrolled left by 10");
  expect(element.evaluate).toHaveBeenCalledWith(expect.any(Function), {
    deltaX: -10,
    deltaY: 0,
  });
  const page = pageOf(null);
  await scroll(sessionOf(page), { browserId, direction: "down" });
  expect(page.mouse.move).toHaveBeenCalledWith(200, 100);
  expect(page.mouse.wheel).toHaveBeenCalledWith(0, 600);
  const unsized = pageOf(null);
  unsized.viewportSize.mockReturnValue(
    doubleOf<{ width: number; height: number }>(null),
  );
  await scroll(sessionOf(unsized), { browserId, direction: "up" });
  expect(unsized.mouse.move).toHaveBeenCalledWith(400, 300);
});

it("drags from one place to another", async () => {
  const page = pageOf(null);
  await expect(
    drag(sessionOf(page), {
      browserId,
      from: { x: 1, y: 2 },
      to: { x: 3, y: 4 },
    }),
  ).resolves.toBe("Dragged and dropped");
  expect(page.mouse.move).toHaveBeenLastCalledWith(3, 4, { steps: 12 });
  expect(page.mouse.up).toHaveBeenCalled();
});
