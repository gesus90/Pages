import { expect, it } from "vitest";

import {
  activeIsSecretScript,
  annotateScript,
  fieldKindScript,
  isSecretScript,
  markTypedScript,
  observeScript,
  removeAnnotationScript,
  resolveScript,
  scrollElementScript,
  SECRET_FIELD_SELECTOR,
  TEXT_FIELD_SELECTOR,
} from "./PicaBrowserPageScript";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function elementOf(
  attributes: Record<string, string>,
  matches: (selector: string) => boolean = () => false,
): Element {
  return doubleOf<Element>({
    id: attributes.id ?? "",
    tagName: attributes.tag ?? "INPUT",
    matches,
    getAttribute: (name: string) => attributes[name] ?? null,
  });
}

it("exports selectors for secret and text fields", () => {
  expect(SECRET_FIELD_SELECTOR).toContain('input[type="password"]');
  expect(TEXT_FIELD_SELECTOR).toContain("textarea");
});

it("recognizes secret fields by selector, hint and absence", () => {
  expect(isSecretScript(null)).toBe(false);
  expect(isSecretScript(doubleOf<Element>({}))).toBe(false);
  expect(isSecretScript(elementOf({}, () => true))).toBe(true);
  expect(isSecretScript(elementOf({ name: "user_password" }))).toBe(true);
  expect(isSecretScript(elementOf({ placeholder: "Your name" }))).toBe(false);
});

it("reads the kind of a form field", () => {
  expect(fieldKindScript(elementOf({ tag: "SELECT" }))).toBe("select");
  expect(fieldKindScript(elementOf({ type: "checkbox" }))).toBe("checkbox");
  expect(fieldKindScript(elementOf({ type: "radio" }))).toBe("radio");
  expect(fieldKindScript(elementOf({ type: "file" }))).toBe("file");
  expect(fieldKindScript(elementOf({ tag: "TEXTAREA" }))).toBe("text");
});

it("resolves references from the page registry", () => {
  const connected = { isConnected: true };
  const detached = { isConnected: false };
  const registry = new Map<string, unknown>([
    ["e1", connected],
    ["e2", detached],
  ]);
  const scope = globalThis as Record<string, unknown>;
  scope.window = { key: registry };

  expect(resolveScript({ key: "key", ref: "e1" })).toBe(connected);
  expect(resolveScript({ key: "key", ref: "e2" })).toBeNull();
  expect(resolveScript({ key: "missing", ref: "e1" })).toBeNull();
  delete scope.window;
});

it("scrolls an element by the given deltas", () => {
  const calls: unknown[] = [];
  scrollElementScript(
    doubleOf<Element>({ scrollBy: (options: unknown) => calls.push(options) }),
    { deltaX: 1, deltaY: 2 },
  );

  expect(calls).toEqual([{ left: 1, top: 2, behavior: "instant" }]);
});

it("marks the focused text field and removes annotation layers", () => {
  const marked: string[] = [];
  const removed: string[] = [];
  const scope = globalThis as Record<string, unknown>;
  scope.document = {
    activeElement: {
      matches: () => true,
      setAttribute: (name: string) => marked.push(name),
    },
    getElementById: (id: string) =>
      id === "layer" ? { remove: () => removed.push(id) } : null,
  };

  markTypedScript();
  removeAnnotationScript("layer");
  removeAnnotationScript("other");
  expect(activeIsSecretScript()).toBe(true);
  scope.document = { activeElement: { matches: () => false } };
  markTypedScript();
  delete scope.document;

  expect(marked).toEqual(["data-pica-secret"]);
  expect(removed).toEqual(["layer"]);
});

it("keeps the page scripts callable as functions", () => {
  expect(typeof observeScript).toBe("function");
  expect(typeof annotateScript).toBe("function");
});
