import { expect, it, vi } from "vitest";

import { fillForm, typeText, uploadFile } from "./PicaBrowserForms";

import type { PicaBrowserSession } from "./PicaBrowserSession";
import type { Mock } from "vitest";

type VoidMock = Mock<() => Promise<void>>;
interface FormElement {
  evaluate: Mock<() => Promise<unknown>>;
  fill: VoidMock;
  focus: VoidMock;
  setChecked: VoidMock;
  selectOption: Mock<() => Promise<never[]>>;
  setInputFiles: VoidMock;
  click: VoidMock;
}

interface FormPage {
  chooser: { setFiles: VoidMock };
  keyboard: { press: VoidMock; type: VoidMock };
  evaluate: Mock<() => Promise<boolean>>;
  waitForEvent: Mock<() => Promise<{ setFiles: VoidMock }>>;
}

vi.mock("./PicaBrowserObservation", () => ({
  settlePage: vi.fn(async () => {}),
}));

const click = vi.hoisted(() => vi.fn(async () => "clicked"));
const locateElement = vi.hoisted(() => vi.fn());

vi.mock("./PicaBrowserActions", () => ({
  click,
  locateElement,
  labelOf: (session: unknown, ref: string) => {
    void session;
    return `${ref} (x)`;
  },
}));

const browserId = "123e4567-e89b-12d3-a456-426614174000";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function pageOf(secret = false): FormPage {
  const chooser = { setFiles: vi.fn(async () => {}) };
  return {
    chooser,
    keyboard: { press: vi.fn(async () => {}), type: vi.fn(async () => {}) },
    evaluate: vi.fn(async () => secret),
    waitForEvent: vi.fn(async () => chooser),
  };
}

function sessionOf(page: ReturnType<typeof pageOf>): PicaBrowserSession {
  return doubleOf<PicaBrowserSession>({
    id: browserId,
    activePage: () => page,
  });
}

/** An element whose first evaluate is the secret check or the field kind. */
function elementOf(result: unknown): FormElement {
  return {
    evaluate: vi.fn(async () => result),
    fill: vi.fn(async () => {}),
    focus: vi.fn(async () => {}),
    setChecked: vi.fn(async () => {}),
    selectOption: vi.fn(async () => []),
    setInputFiles: vi.fn(async () => {}),
    click: vi.fn(async () => {}),
  };
}

it("types into an element, appending or replacing", async () => {
  const element = elementOf(false);
  locateElement.mockResolvedValue(element);
  const page = pageOf();
  const session = sessionOf(page);
  await expect(
    typeText(session, { browserId, ref: "e1", text: "hello", submit: true }),
  ).resolves.toBe('Typed "hello" into e1 (x)');
  expect(element.focus).toHaveBeenCalled();
  expect(page.keyboard.type).toHaveBeenCalledWith("hello");
  expect(page.keyboard.press).toHaveBeenCalledWith("Enter");
  await typeText(session, { browserId, ref: "e1", text: "hi", clear: true });
  expect(element.fill).toHaveBeenCalledWith("hi", { timeout: 6000 });
});

it("refuses secret fields and credential text", async () => {
  locateElement.mockResolvedValue(elementOf(true));
  await expect(
    typeText(sessionOf(pageOf()), { browserId, ref: "e1", text: "x" }),
  ).rejects.toThrow("CREDENTIAL_DENIED");
  await expect(
    typeText(sessionOf(pageOf()), {
      browserId,
      text: "password: hunter2hunter2 token=abcdefghijklmnop1234567890",
    }),
  ).rejects.toThrow("CREDENTIAL_DENIED");
});

it("types into the focused element", async () => {
  const page = pageOf();
  const session = sessionOf(page);
  await expect(
    typeText(session, { browserId, text: "abc", clear: true }),
  ).resolves.toBe('Typed "abc" into the focused element');
  expect(page.keyboard.press).toHaveBeenCalledWith("Delete");
  await typeText(session, { browserId, text: "abc" });
  await expect(
    typeText(sessionOf(pageOf(true)), { browserId, text: "abc" }),
  ).rejects.toThrow("CREDENTIAL_DENIED");
});

function formElement(kind: string): FormElement {
  const element = elementOf(kind);
  element.evaluate.mockResolvedValueOnce(kind);
  return element;
}

it("fills checkboxes, selects and text fields", async () => {
  const page = pageOf();
  const session = sessionOf(page);
  const box = formElement("checkbox");
  const radio = formElement("radio");
  const select = formElement("select");
  const textual = formElement("text");
  textual.evaluate.mockResolvedValueOnce(false);
  locateElement
    .mockResolvedValueOnce(box)
    .mockResolvedValueOnce(radio)
    .mockResolvedValueOnce(select)
    .mockResolvedValueOnce(textual);
  await expect(
    fillForm(session, {
      browserId,
      fields: [
        { ref: "e1", checked: false },
        { ref: "e2" },
        { ref: "e3", text: "One" },
        { ref: "e4", text: "plain" },
      ],
    }),
  ).resolves.toBe("Filled 4 field(s)");
  expect(box.setChecked).toHaveBeenCalledWith(false, { timeout: 5000 });
  expect(radio.setChecked).toHaveBeenCalledWith(true, { timeout: 5000 });
  expect(select.selectOption).toHaveBeenCalledWith(
    { label: "One" },
    { timeout: 5000 },
  );
  expect(textual.fill).toHaveBeenCalledWith("plain", { timeout: 6000 });
});

it("falls back to the option value", async () => {
  const select = formElement("select");
  select.selectOption.mockRejectedValueOnce(new Error("no label"));
  locateElement.mockResolvedValueOnce(select);
  await fillForm(sessionOf(pageOf()), {
    browserId,
    fields: [{ ref: "e1", option: "v" }],
  });
  expect(select.selectOption).toHaveBeenLastCalledWith(
    { value: "v" },
    { timeout: 5000 },
  );
});

it("rejects incomplete or forbidden fields", async () => {
  const session = sessionOf(pageOf());
  for (const [kind, field, code] of [
    ["file", { ref: "e1" }, "USE_UPLOAD"],
    ["select", { ref: "e1" }, "OPTION_REQUIRED"],
    ["text", { ref: "e1" }, "TEXT_REQUIRED"],
    [
      "text",
      {
        ref: "e1",
        text: "password: hunter2hunter2 token=abcdefghijklmnop1234567890",
      },
      "CREDENTIAL_DENIED",
    ],
  ] as const) {
    locateElement.mockResolvedValueOnce(formElement(kind));
    await expect(
      fillForm(session, { browserId, fields: [field] }),
    ).rejects.toThrow(code);
  }
  const secret = formElement("text");
  secret.evaluate.mockResolvedValueOnce(true);
  locateElement.mockResolvedValueOnce(secret);
  await expect(
    fillForm(session, { browserId, fields: [{ ref: "e1", text: "x" }] }),
  ).rejects.toThrow("CREDENTIAL_DENIED");
});

it("submits with Enter or a click", async () => {
  const page = pageOf();
  const session = sessionOf(page);
  locateElement.mockResolvedValue(formElement("checkbox"));
  await expect(
    fillForm(session, {
      browserId,
      fields: [{ ref: "e1" }],
      submit: "enter",
    }),
  ).resolves.toBe("Filled 1 field(s) and submitted");
  expect(page.keyboard.press).toHaveBeenCalledWith("Enter");
  await fillForm(session, {
    browserId,
    fields: [{ ref: "e1" }],
    submit: "e9",
  });
  expect(click).toHaveBeenCalledWith(session, { browserId, ref: "e9" });
});

const file = {
  name: "a.txt",
  mimeType: "text/plain",
  buffer: Buffer.from("a"),
};

it("uploads into a file field", async () => {
  const element = elementOf("file");
  locateElement.mockResolvedValueOnce(element);
  await expect(uploadFile(sessionOf(pageOf()), "e1", file)).resolves.toBe(
    'Uploaded "a.txt" to e1 (x)',
  );
  expect(element.setInputFiles).toHaveBeenCalled();
});

it("uploads through the chooser of a button", async () => {
  const element = elementOf("button");
  locateElement.mockResolvedValueOnce(element);
  const page = pageOf();
  await uploadFile(sessionOf(page), "e1", file);
  expect(element.click).toHaveBeenCalledWith({ timeout: 6000 });
  expect(page.chooser.setFiles).toHaveBeenCalled();
});
