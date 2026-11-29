import { createCanvas, loadImage } from "@napi-rs/canvas";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_MAXIMUM_AVATAR_BYTES } from "@/definition/PicaMobileProtocol";

import { shrinkAvatarImage } from "./PicaMobileAvatarImage";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@napi-rs/canvas", () => ({
  createCanvas: vi.fn(),
  loadImage: vi.fn(),
}));

const SMALL = Buffer.from("small");
const LARGE = Buffer.alloc(PICA_MOBILE_MAXIMUM_AVATAR_BYTES + 1);

function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24);

  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);

  return bytes;
}

function jpegFrame(width: number, height: number, marker = 0xc0): Buffer {
  const bytes = Buffer.alloc(20);

  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = marker;
  bytes.writeUInt16BE(17, 4);
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);

  return bytes;
}

function webp(chunk: string, size = 30): Buffer {
  const bytes = Buffer.alloc(size);

  bytes.write("WEBP", 8, "ascii");
  bytes.write(chunk, 12, "ascii");

  return bytes;
}

interface Encoding {
  readonly sizes: [number, number][];
  readonly calls: unknown[][];
}

function useCanvas(
  image: { width: number; height: number },
  encode: (...args: unknown[]) => Buffer,
): Encoding {
  const encoding: Encoding = { sizes: [], calls: [] };

  vi.mocked(loadImage).mockResolvedValue(image as never);
  vi.mocked(createCanvas).mockImplementation(((
    width: number,
    height: number,
  ) => {
    encoding.sizes.push([width, height]);

    return {
      getContext: () => ({ drawImage: vi.fn() }),
      toBuffer: (...args: unknown[]) => {
        encoding.calls.push(args);

        return encode(...args);
      },
    };
  }) as never);

  return encoding;
}

beforeEach(() => {
  vi.mocked(loadImage).mockReset();
  vi.mocked(createCanvas).mockReset();
  vi.mocked(logCaughtError).mockReset();
});

describe("shrinkAvatarImage header checks", () => {
  it("refuses images whose size cannot be read", async () => {
    const cases: [Buffer, string][] = [
      [Buffer.alloc(10), "image/png"],
      [Buffer.alloc(30), "image/png"],
      [Buffer.alloc(5), "image/jpeg"],
      [Buffer.alloc(30), "image/webp"],
      [webp("XXXX"), "image/webp"],
      [png(10, 10), "image/gif"],
    ];

    for (const [bytes, mimeType] of cases) {
      await expect(shrinkAvatarImage(bytes, mimeType)).resolves.toBeNull();
    }
  });

  it("refuses empty and oversized images before decoding", async () => {
    await expect(
      shrinkAvatarImage(png(0, 10), "image/png"),
    ).resolves.toBeNull();
    await expect(
      shrinkAvatarImage(png(10, 0), "image/png"),
    ).resolves.toBeNull();
    await expect(
      shrinkAvatarImage(png(6000, 6000), "image/png"),
    ).resolves.toBeNull();
    expect(loadImage).not.toHaveBeenCalled();
  });

  it("walks JPEG segments to the frame header", async () => {
    const skipped = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]),
      jpegFrame(100, 50).subarray(2),
    ]);
    const filled = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xff]),
      jpegFrame(100, 50).subarray(2, 18),
    ]);
    const cases = [skipped, filled];

    for (const bytes of cases) {
      const encoding = useCanvas({ width: 100, height: 50 }, () => SMALL);

      await expect(shrinkAvatarImage(bytes, "image/jpeg")).resolves.toEqual({
        mimeType: "image/jpeg",
        data: SMALL,
      });
      expect(encoding.sizes[0]).toEqual([100, 50]);
    }
  });

  it("refuses broken JPEG structures", async () => {
    const notMarker = jpegFrame(10, 10);
    const scan = jpegFrame(10, 10, 0xda);

    notMarker[2] = 0x00;

    await expect(
      shrinkAvatarImage(notMarker, "image/jpeg"),
    ).resolves.toBeNull();
    await expect(shrinkAvatarImage(scan, "image/jpeg")).resolves.toBeNull();
    await expect(
      shrinkAvatarImage(
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0, 0, 0, 0]),
        "image/jpeg",
      ),
    ).resolves.toBeNull();
  });

  it("treats a header that ends inside a segment as unreadable", async () => {
    const truncated = Buffer.from([0xff, 0xd8, 0xff]);

    // The claimed length exceeds the real bytes, as a corrupt read would.
    Object.defineProperty(truncated, "length", { value: 11 });
    truncated.readUInt16BE = () => 0;

    await expect(
      shrinkAvatarImage(truncated, "image/jpeg"),
    ).resolves.toBeNull();
  });

  it("reads the three WebP header forms", async () => {
    const extended = webp("VP8X");
    const lossless = webp("VP8L");
    const lossy = webp("VP8 ");

    extended.writeUIntLE(99, 24, 3);
    extended.writeUIntLE(49, 27, 3);
    lossless.writeUInt32LE(99 | (49 << 14), 21);
    lossy.writeUInt16LE(100, 26);
    lossy.writeUInt16LE(50, 28);

    for (const bytes of [extended, lossless, lossy]) {
      const encoding = useCanvas({ width: 100, height: 50 }, () => SMALL);

      await expect(shrinkAvatarImage(bytes, "image/webp")).resolves.toEqual({
        mimeType: "image/webp",
        data: SMALL,
      });
      expect(encoding.calls[0]).toEqual(["image/webp", 80]);
    }
  });
});

describe("shrinkAvatarImage encoding", () => {
  it("never enlarges and keeps every edge at least one pixel", async () => {
    const wide = useCanvas({ width: 1000, height: 1 }, () => SMALL);

    await shrinkAvatarImage(png(1000, 1), "image/png");

    expect(wide.sizes[0]).toEqual([256, 1]);

    const small = useCanvas({ width: 10, height: 20 }, () => SMALL);

    await shrinkAvatarImage(png(10, 20), "image/png");

    expect(small.sizes[0]).toEqual([10, 20]);
  });

  it("steps down the edge while a PNG stays too large", async () => {
    let attempt = 0;
    const encoding = useCanvas({ width: 1000, height: 500 }, () => {
      attempt += 1;

      return attempt < 3 ? LARGE : SMALL;
    });

    await expect(
      shrinkAvatarImage(png(1000, 500), "image/png"),
    ).resolves.toEqual({ mimeType: "image/png", data: SMALL });
    expect(encoding.sizes).toEqual([
      [256, 128],
      [192, 96],
      [128, 64],
    ]);
  });

  it("gives up on a PNG that never gets small enough", async () => {
    const encoding = useCanvas({ width: 1000, height: 500 }, () => LARGE);

    await expect(
      shrinkAvatarImage(png(1000, 500), "image/png"),
    ).resolves.toBeNull();
    expect(encoding.sizes).toHaveLength(5);
  });

  it("lowers the quality of a JPEG until it fits", async () => {
    const encoding = useCanvas({ width: 100, height: 100 }, (type, quality) =>
      type === "image/jpeg" && quality === 50 ? SMALL : LARGE,
    );

    await expect(
      shrinkAvatarImage(jpegFrame(100, 100), "image/jpeg"),
    ).resolves.toEqual({ mimeType: "image/jpeg", data: SMALL });
    expect(encoding.calls).toEqual([
      ["image/jpeg", 80],
      ["image/jpeg", 65],
      ["image/jpeg", 50],
    ]);
  });

  it("gives up on a lossy image that never gets small enough", async () => {
    const encoding = useCanvas({ width: 100, height: 100 }, () => LARGE);

    await expect(
      shrinkAvatarImage(jpegFrame(100, 100), "image/jpeg"),
    ).resolves.toBeNull();
    expect(encoding.calls).toHaveLength(20);
  });

  it("treats an undecodable image as missing", async () => {
    const failure = new Error("damaged");

    vi.mocked(loadImage).mockRejectedValue(failure);

    await expect(
      shrinkAvatarImage(png(10, 10), "image/png"),
    ).resolves.toBeNull();
    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileAvatarImage",
      failure,
    );
  });
});
