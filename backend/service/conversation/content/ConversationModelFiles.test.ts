import { beforeEach, expect, it, vi } from "vitest";

import { CONVERSATION_MODEL_MAXIMUM_BYTES } from "@/definition/ConversationInteractiveContent";

import {
  inspectModelBytes,
  inspectModelFile,
  inspectModelStream,
} from "./ConversationModelFiles";

const files = vi.hoisted(() => ({ stat: vi.fn(), readFile: vi.fn() }));

vi.mock("node:fs/promises", () => files);

interface GlbOptions {
  readonly version?: number;
  readonly totalLength?: number;
  readonly magic?: number;
  readonly jsonType?: number;
  readonly jsonText?: Buffer;
  readonly jsonLength?: number;
  readonly binary?: Buffer | null;
  readonly binaryType?: number;
  readonly binaryLength?: number;
}

function glb(json: unknown, options: GlbOptions = {}): Buffer {
  const jsonBytes = options.jsonText ?? Buffer.from(JSON.stringify(json));
  const binary =
    options.binary === undefined ? Buffer.alloc(16) : options.binary;
  const total =
    20 + jsonBytes.length + (binary === null ? 0 : 8 + binary.length);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(options.magic ?? 0x46546c67, 0);
  out.writeUInt32LE(options.version ?? 2, 4);
  out.writeUInt32LE(options.totalLength ?? total, 8);
  out.writeUInt32LE(options.jsonLength ?? jsonBytes.length, 12);
  out.writeUInt32LE(options.jsonType ?? 0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  if (binary !== null) {
    const at = 20 + jsonBytes.length;
    out.writeUInt32LE(options.binaryLength ?? binary.length, at);
    out.writeUInt32LE(options.binaryType ?? 0x004e4942, at + 4);
    binary.copy(out, at + 8);
  }
  return out;
}

const asset = { version: "2.0" };
const meshes = [{}];

function refusalOf(json: unknown, options: GlbOptions = {}): unknown {
  const result = inspectModelBytes(glb(json, options));
  return result.isValid ? "valid" : result.refusal;
}

beforeEach(() => {
  vi.resetAllMocks();
});

it("accepts a minimal model and counts meshes and textures", () => {
  expect(inspectModelBytes(glb({ asset, meshes, textures: [{}, {}] }))).toEqual(
    { isValid: true, meshCount: 1, textureCount: 2 },
  );
  expect(inspectModelBytes(glb({ asset, meshes }, { binary: null }))).toEqual({
    isValid: true,
    meshCount: 1,
    textureCount: 0,
  });
});

it("refuses a model above the size limit", () => {
  const huge = new Uint8Array(CONVERSATION_MODEL_MAXIMUM_BYTES + 1);
  expect(inspectModelBytes(huge)).toEqual({
    isValid: false,
    refusal: "tooLarge",
  });
});

it("refuses a broken container", () => {
  const good = { asset, meshes };
  expect(inspectModelBytes(new Uint8Array(5))).toEqual({
    isValid: false,
    refusal: "format",
  });
  for (const options of [
    { magic: 1 },
    { version: 1 },
    { totalLength: 7 },
    { jsonType: 1 },
    { jsonLength: 0 },
    { jsonLength: 9999 },
    { jsonText: Buffer.from("{nope") },
    { jsonText: Buffer.from([0xff, 0xfe]) },
    { binaryType: 1 },
    { binaryLength: 9999 },
  ]) {
    expect(refusalOf(good, options)).toBe("format");
  }
});

it("checks the document header and required extensions", () => {
  expect(refusalOf(null)).toBe("format");
  expect(refusalOf([])).toBe("format");
  expect(refusalOf({ asset: null, meshes })).toBe("format");
  expect(refusalOf({ asset: { version: 2 }, meshes })).toBe("format");
  expect(refusalOf({ asset: { version: "1.0" }, meshes })).toBe("format");
  expect(refusalOf({ asset, meshes, extensionsRequired: [5] })).toBe(
    "unsupported",
  );
  expect(refusalOf({ asset, meshes, extensionsRequired: ["KHR_draco"] })).toBe(
    "unsupported",
  );
  expect(
    refusalOf({ asset, meshes, extensionsRequired: ["KHR_materials_unlit"] }),
  ).toBe("valid");
  expect(refusalOf({ asset })).toBe("format");
  expect(refusalOf({ asset, meshes: "no" })).toBe("format");
});

it("checks buffers", () => {
  const base = { asset, meshes };
  expect(
    refusalOf({ ...base, buffers: [{ byteLength: 1 }, { byteLength: 1 }] }),
  ).toBe("reference");
  expect(refusalOf({ ...base, buffers: [5] })).toBe("format");
  expect(refusalOf({ ...base, buffers: [{ byteLength: -1 }] })).toBe("format");
  expect(refusalOf({ ...base, buffers: [{ byteLength: 4, uri: "x" }] })).toBe(
    "reference",
  );
  expect(refusalOf({ ...base, buffers: [{ byteLength: 17 }] })).toBe("format");
  expect(refusalOf({ ...base, buffers: [{ byteLength: 16 }] })).toBe("valid");
});

it("checks buffer views", () => {
  const base = { asset, meshes, buffers: [{ byteLength: 16 }] };
  const check = (view: unknown): unknown =>
    refusalOf({ ...base, bufferViews: [view] });
  expect(check({ buffer: 0, byteLength: 4 })).toBe("valid");
  expect(check({ buffer: 0, byteOffset: 4, byteLength: 4 })).toBe("valid");
  expect(check(7)).toBe("format");
  expect(check({ buffer: 1, byteLength: 4 })).toBe("format");
  expect(check({ buffer: 0, byteOffset: -1, byteLength: 4 })).toBe("format");
  expect(check({ buffer: 0, byteLength: "4" })).toBe("format");
  expect(check({ buffer: 0, byteOffset: 14, byteLength: 4 })).toBe("format");
  expect(
    refusalOf({ asset, meshes, bufferViews: [{ buffer: 0, byteLength: 1 }] }),
  ).toBe("format");
});

it("checks images", () => {
  const base = {
    asset,
    meshes,
    bufferViews: [{ buffer: 0, byteLength: 0 }],
    buffers: [{ byteLength: 16 }],
  };
  const check = (image: unknown): unknown =>
    refusalOf({ ...base, images: [image] });
  expect(check({ bufferView: 0, mimeType: "image/png" })).toBe("valid");
  expect(check(1)).toBe("format");
  expect(check({ uri: "a.png" })).toBe("reference");
  expect(check({ bufferView: "0", mimeType: "image/png" })).toBe("format");
  expect(check({ bufferView: 1, mimeType: "image/png" })).toBe("format");
  expect(check({ bufferView: 0 })).toBe("unsupported");
  expect(check({ bufferView: 0, mimeType: "image/bmp" })).toBe("unsupported");
});

it("checks accessors", () => {
  const base = {
    asset,
    meshes,
    bufferViews: [{ buffer: 0, byteLength: 0 }],
    buffers: [{ byteLength: 16 }],
  };
  const check = (accessor: unknown): unknown =>
    refusalOf({ ...base, accessors: [accessor] });
  expect(check({ count: 1 })).toBe("valid");
  expect(check({ count: 1, bufferView: 0 })).toBe("valid");
  expect(check(1)).toBe("format");
  expect(check({ count: -1 })).toBe("format");
  expect(check({ count: 1, sparse: {} })).toBe("unsupported");
  expect(check({ count: 1, bufferView: "0" })).toBe("format");
  expect(check({ count: 1, bufferView: 1 })).toBe("format");
});

it("inspects a file on disk", async () => {
  files.stat.mockResolvedValue({ size: CONVERSATION_MODEL_MAXIMUM_BYTES + 1 });
  expect(await inspectModelFile("/big")).toEqual({
    isValid: false,
    refusal: "tooLarge",
  });
  files.stat.mockResolvedValue({ size: 10 });
  files.readFile.mockResolvedValue(glb({ asset, meshes }));
  expect(await inspectModelFile("/ok")).toMatchObject({ isValid: true });
});

it("inspects a stream and stops at the limit", async () => {
  const whole = glb({ asset, meshes });
  async function* parts(): AsyncGenerator<Uint8Array | string> {
    yield whole.subarray(0, 10);
    yield whole.subarray(10);
  }
  expect(await inspectModelStream(parts())).toMatchObject({ isValid: true });
  async function* text(): AsyncGenerator<Uint8Array | string> {
    yield "not a model";
  }
  expect(await inspectModelStream(text())).toEqual({
    isValid: false,
    refusal: "format",
  });
  async function* huge(): AsyncGenerator<Uint8Array | string> {
    yield new Uint8Array(CONVERSATION_MODEL_MAXIMUM_BYTES + 1);
  }
  expect(await inspectModelStream(huge())).toEqual({
    isValid: false,
    refusal: "tooLarge",
  });
});
