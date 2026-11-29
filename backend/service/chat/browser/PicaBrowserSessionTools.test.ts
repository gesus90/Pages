import { beforeEach, expect, it, vi } from "vitest";

import { runSessionTool } from "./PicaBrowserSessionTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaBrowserTool } from "./PicaBrowserContracts";
import type { PicaBrowserSession } from "./PicaBrowserSession";
import type { PicaBrowserCall } from "./PicaBrowserToolRunner";
import type { PicaBrowserSessionHost } from "./PicaBrowserSessionTools";

const actions = vi.hoisted(() => ({
  click: vi.fn(async () => "clicked"),
  drag: vi.fn(async () => "dragged"),
  hover: vi.fn(async () => "hovered"),
  press: vi.fn(async () => "pressed"),
  scroll: vi.fn(async () => "scrolled"),
}));
const forms = vi.hoisted(() => ({
  fillForm: vi.fn(async () => "filled"),
  typeText: vi.fn(async () => "typed"),
  uploadFile: vi.fn(async () => "uploaded"),
}));
const navigation = vi.hoisted(() => ({
  changeViewport: vi.fn(async () => "viewport"),
  manageTabs: vi.fn(async () => "tabs"),
  navigate: vi.fn(async () => "navigated"),
  waitForPage: vi.fn(async () => "waited"),
}));
const executeBrowserCall = vi.hoisted(() => vi.fn());

vi.mock("./PicaBrowserActions", () => actions);
vi.mock("./PicaBrowserForms", () => forms);
vi.mock("./PicaBrowserNavigation", () => navigation);
vi.mock("./PicaBrowserToolRunner", () => ({ executeBrowserCall }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const id = "11111111-1111-4111-8111-111111111111";
const signal = new AbortController().signal;
const context = doubleOf<RuntimeExecutionContext>({ signal });

const first = "22222222-2222-4222-8222-222222222222";
const second = "33333333-3333-4333-8333-333333333333";
const missingId = "44444444-4444-4444-8444-444444444444";

const downloads = [
  {
    id: first,
    fileName: "a.txt",
    contentType: "text/plain",
    size: 3,
    bytes: Buffer.from("abc"),
  },
  {
    id: second,
    fileName: "b.bin",
    contentType: "image/png",
    size: 2,
    bytes: Buffer.from([1, 2]),
  },
];

const sessionDouble = {
  id,
  currentState: "running",
  storedDownloads: () => downloads,
  tabList: () => [{ index: 0, title: "t", url: "https://x.example/p?q=1" }],
  requestHandover: vi.fn(),
  close: vi.fn(async () => undefined),
};
const session = doubleOf<PicaBrowserSession>(sessionDouble);

const host: PicaBrowserSessionHost = {
  find: vi.fn(() => session),
  forget: vi.fn(),
  readFile: vi.fn(async () => ({ content: "file text" })),
};

async function prepare(
  tool: PicaBrowserTool,
  input: Record<string, unknown>,
): Promise<PicaBrowserCall> {
  let captured: PicaBrowserCall | null = null;
  executeBrowserCall.mockImplementationOnce(
    async (
      activeSession: unknown,
      activeSignal: unknown,
      call: PicaBrowserCall,
    ) => {
      void activeSession;
      void activeSignal;
      captured = call;
      return { ok: true, result: "", error: null };
    },
  );
  await runSessionTool(
    { tool, input: { browserId: id, ...input }, context },
    host,
  );
  if (!captured) throw new Error("no call");
  return captured;
}

beforeEach(() => {
  executeBrowserCall.mockReset();
});

it("refuses tools that act on no open browser", async () => {
  await expect(
    runSessionTool({ tool: "browser_open", input: {}, context }, host),
  ).rejects.toThrow("UNKNOWN_TOOL");
});

it("hands the browser, the signal and the call to the runner", async () => {
  executeBrowserCall.mockResolvedValue({ ok: true });
  await expect(
    runSessionTool(
      { tool: "browser_wait", input: { browserId: id, seconds: 1 }, context },
      host,
    ),
  ).resolves.toEqual({ ok: true });
  expect(host.find).toHaveBeenCalledWith(id);
  expect(executeBrowserCall.mock.calls[0]?.[1]).toBe(signal);
});

it("observes with defaults and with options", async () => {
  const defaults = await prepare("browser_observe", {});
  await expect(defaults.work(session)).resolves.toBe("Observed the page");
  expect(defaults.observe).toEqual({
    detail: "full",
    fullPage: false,
    annotate: false,
  });
  const custom = await prepare("browser_observe", {
    detail: "screen",
    fullPage: true,
    annotate: true,
  });
  expect(custom.observe).toEqual({
    detail: "screen",
    fullPage: true,
    annotate: true,
  });
});

it("delegates the simple actions", async () => {
  const cases: [PicaBrowserTool, Record<string, unknown>, string][] = [
    ["browser_navigate", { action: "reload" }, "navigated"],
    ["browser_click", { x: 1, y: 1 }, "clicked"],
    ["browser_hover", { x: 1, y: 1 }, "hovered"],
    ["browser_type", { text: "hi" }, "typed"],
    ["browser_press", { keys: "Enter" }, "pressed"],
    ["browser_scroll", { direction: "down" }, "scrolled"],
    ["browser_drag", { from: { x: 1, y: 1 }, to: { x: 2, y: 2 } }, "dragged"],
    ["browser_form", { fields: [{ ref: "e1", text: "x" }] }, "filled"],
    ["browser_viewport", { device: "mobile" }, "viewport"],
    ["browser_wait", { seconds: 1 }, "waited"],
  ];
  for (const [tool, input, expected] of cases) {
    const call = await prepare(tool, input);
    await expect(call.work(session)).resolves.toBe(expected);
  }
});

it("uploads a handover file or a download", async () => {
  const fromFile = await prepare("browser_upload", {
    ref: "e1",
    file: "notes/a.MD",
  });
  await fromFile.work(session);
  expect(forms.uploadFile).toHaveBeenLastCalledWith(session, "e1", {
    name: "a.MD",
    mimeType: "text/markdown",
    buffer: Buffer.from("file text"),
  });
  const unknownType = await prepare("browser_upload", {
    ref: "e1",
    file: "a.xyz",
  });
  await unknownType.work(session);
  expect(forms.uploadFile).toHaveBeenLastCalledWith(
    session,
    "e1",
    expect.objectContaining({ mimeType: "text/plain" }),
  );
  const fromDownload = await prepare("browser_upload", {
    ref: "e1",
    download: first,
  });
  await fromDownload.work(session);
  expect(forms.uploadFile).toHaveBeenLastCalledWith(session, "e1", {
    name: "a.txt",
    mimeType: "text/plain",
    buffer: downloads[0]?.bytes,
  });
  const missing = await prepare("browser_upload", {
    ref: "e1",
    download: missingId,
  });
  await expect(missing.work(session)).rejects.toThrow("DOWNLOAD_NOT_FOUND");
  const neither = await prepare("browser_upload", { ref: "e1" });
  await expect(neither.work(session)).rejects.toThrow("SOURCE_REQUIRED");
  const both = await prepare("browser_upload", {
    ref: "e1",
    file: "a",
    download: first,
  });
  await expect(both.work(session)).rejects.toThrow("SOURCE_REQUIRED");
});

it("answers the tab list only for the list action", async () => {
  const list = await prepare("browser_tabs", { action: "list" });
  const reply = await list.answer?.(session);
  expect(JSON.parse(reply?.text ?? "{}")).toMatchObject({ browserId: id });
  const open = await prepare("browser_tabs", { action: "open" });
  expect(open.answer).toBeUndefined();
  await expect(open.work(session)).resolves.toBe("tabs");
});

it("asks for a handover", async () => {
  const call = await prepare("browser_handover", { reason: "sign in" });
  await expect(call.work(session)).resolves.toContain("take over");
  expect(sessionDouble.requestHandover).toHaveBeenCalledWith("sign in");
  const reply = await call.answer?.(session);
  expect(reply?.text).toContain("running");
});

it("lists and reads downloads", async () => {
  const call = await prepare("browser_downloads", {});
  await expect(call.work(session)).resolves.toBe("Listed the downloads");
  const list = await call.answer?.(session);
  expect(list?.text).toContain("b.bin");
  const text = await (
    await prepare("browser_downloads", { id: first })
  ).answer?.(session);
  expect(text?.text).toContain("abc");
  const binary = await (
    await prepare("browser_downloads", { id: second })
  ).answer?.(session);
  expect(binary?.text).toContain("Binary file");
  const missing = await prepare("browser_downloads", { id: missingId });
  expect(() => missing.answer?.(session)).toThrow("DOWNLOAD_NOT_FOUND");
});

it("closes the browser and forgets it", async () => {
  const call = await prepare("browser_close", {});
  await expect(call.work(session)).resolves.toBe("Closed the browser");
  expect(host.forget).toHaveBeenCalledWith(session);
  expect(sessionDouble.close).toHaveBeenCalled();
  const reply = await call.answer?.(session);
  expect(reply?.text).toContain("closed");
});
