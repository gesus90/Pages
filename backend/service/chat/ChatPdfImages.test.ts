import { inflateSync } from "node:zlib";

import { afterEach, expect, it, vi } from "vitest";

import { encodePdfImagePng, readPdfPageImages } from "./ChatPdfImages";

const PAINT_IMAGE = 85;

const pdf = vi.hoisted(() => ({
  getDocument: vi.fn(),
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: pdf.getDocument,
  OPS: { paintImageXObject: 85 },
}));

const destroy = vi.fn(async () => undefined);

type Resolver = (name: string, callback?: (resolved: unknown) => void) => void;

interface PageSetup {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
  readonly objs?: Resolver;
  readonly commonObjs?: Resolver;
}

function rgbaImage(): unknown {
  return {
    width: 2,
    height: 1,
    kind: 3,
    data: new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7]),
  };
}

function openWith(setup: PageSetup, numPages = 2): void {
  const never: Resolver = () => undefined;
  pdf.getDocument.mockReturnValue({
    destroy,
    promise: Promise.resolve({
      numPages,
      getPage: async () => ({
        cleanup: vi.fn(),
        getOperatorList: async () => ({
          fnArray: setup.fnArray,
          argsArray: setup.argsArray,
        }),
        objs: { get: setup.objs ?? never },
        commonObjs: { get: setup.commonObjs ?? never },
      }),
    }),
  });
}

afterEach(() => {
  vi.useRealTimers();
  pdf.getDocument.mockReset();
  destroy.mockClear();
});

function pixelsOf(png: Buffer): Buffer {
  const idat = png.indexOf("IDAT");
  const length = png.readUInt32BE(idat - 4);
  return inflateSync(png.subarray(idat + 4, idat + 4 + length));
}

it("encodes RGBA, RGB and 1-bit images as PNG", () => {
  const rgba = encodePdfImagePng({
    width: 2,
    height: 1,
    kind: 3,
    data: new Uint8Array([1, 2, 3, 4, 5, 6, 7]),
  });
  const rgb = encodePdfImagePng({
    width: 1,
    height: 1,
    kind: 2,
    data: new Uint8Array([9, 8]),
  });
  const gray = encodePdfImagePng({
    width: 2,
    height: 1,
    kind: 1,
    data: new Uint8Array([0b01000000]),
  });

  expect(rgba?.subarray(1, 4).toString()).toBe("PNG");
  expect([...(rgba ? pixelsOf(rgba) : [])]).toEqual([
    0, 1, 2, 3, 4, 5, 6, 7, 255,
  ]);
  expect([...(rgb ? pixelsOf(rgb) : [])]).toEqual([0, 9, 8, 0, 255]);
  expect([...(gray ? pixelsOf(gray) : [])]).toEqual([
    0, 0, 0, 0, 255, 255, 255, 255, 255,
  ]);
});

it("fills missing pixel bytes with defaults", () => {
  const empty = new Uint8Array();
  const rgba = encodePdfImagePng({ width: 1, height: 1, kind: 3, data: empty });
  const rgb = encodePdfImagePng({ width: 1, height: 1, kind: 2, data: empty });

  expect([...(rgba ? pixelsOf(rgba) : [])]).toEqual([0, 0, 0, 0, 255]);
  expect([...(rgb ? pixelsOf(rgb) : [])]).toEqual([0, 0, 0, 0, 255]);
});

it("encodes a missing gray byte as black", () => {
  const png = encodePdfImagePng({
    width: 1,
    height: 1,
    kind: 1,
    data: new Uint8Array(),
  });

  expect([...(png ? pixelsOf(png) : [])]).toEqual([0, 0, 0, 0, 255]);
});

it("refuses unknown layouts, empty and oversized images", () => {
  const pixels = new Uint8Array(4);

  expect(
    encodePdfImagePng({ width: 1, height: 1, kind: 9, data: pixels }),
  ).toBeNull();
  expect(
    encodePdfImagePng({ width: 0, height: 1, kind: 3, data: pixels }),
  ).toBeNull();
  expect(
    encodePdfImagePng({ width: 1, height: 0, kind: 3, data: pixels }),
  ).toBeNull();
  expect(
    encodePdfImagePng({ width: 5_000, height: 5_000, kind: 3, data: pixels }),
  ).toBeNull();
});

it("reads the images of a page, local and common objects", async () => {
  const resolve: Resolver = (name, callback) => {
    void name;
    callback?.(rgbaImage());
  };
  openWith({
    fnArray: [
      PAINT_IMAGE,
      PAINT_IMAGE,
      PAINT_IMAGE,
      1,
      PAINT_IMAGE,
      PAINT_IMAGE,
    ],
    argsArray: [["img1"], ["g_img2"], ["img1"], ["x"], "bad", [7]],
    objs: resolve,
    commonObjs: resolve,
  });

  const images = await readPdfPageImages(Buffer.from("pdf"), 1);

  expect(images).toHaveLength(2);
  expect(destroy).toHaveBeenCalledOnce();
});

it("leaves out images that do not decode", async () => {
  openWith({
    fnArray: [PAINT_IMAGE, PAINT_IMAGE, PAINT_IMAGE, PAINT_IMAGE, PAINT_IMAGE],
    argsArray: [["a"], ["b"], ["c"], ["d"], ["e"]],
    objs: (name, callback) => {
      if (name === "a") callback?.(null);
      else if (name === "b")
        callback?.({ width: 1, height: 1, kind: 3, data: [1] });
      else
        callback?.({ width: 1, height: 1, kind: 9, data: new Uint8Array(4) });
    },
  });

  expect(await readPdfPageImages(Buffer.from("pdf"), 2)).toEqual([]);
});

it("accepts decoded images with a plain width check", async () => {
  openWith({
    fnArray: [PAINT_IMAGE, PAINT_IMAGE, PAINT_IMAGE],
    argsArray: [["a"], ["b"], ["c"]],
    objs: (name, callback) => {
      if (name === "a")
        callback?.({ width: "1", height: 1, kind: 3, data: new Uint8Array(4) });
      else if (name === "b")
        callback?.({ width: 1, height: "1", kind: 3, data: new Uint8Array(4) });
      else
        callback?.({ width: 1, height: 1, kind: "3", data: new Uint8Array(4) });
    },
  });

  expect(await readPdfPageImages(Buffer.from("pdf"), 1)).toEqual([]);
});

it("gives up on an image that does not resolve in time", async () => {
  vi.useFakeTimers();
  openWith({ fnArray: [PAINT_IMAGE], argsArray: [["slow"]] });

  const pending = readPdfPageImages(Buffer.from("pdf"), 1);
  await vi.advanceTimersByTimeAsync(25_000);

  expect(await pending).toEqual([]);
});

it("returns nothing for a page outside the document or a broken file", async () => {
  openWith({ fnArray: [], argsArray: [] });
  expect(await readPdfPageImages(Buffer.from("pdf"), 0)).toEqual([]);
  expect(await readPdfPageImages(Buffer.from("pdf"), 3)).toEqual([]);

  pdf.getDocument.mockReturnValue({
    destroy,
    promise: Promise.reject(new Error("broken")),
  });
  expect(await readPdfPageImages(Buffer.from("pdf"), 1)).toEqual([]);
});
