import { createCanvas, loadImage } from "@napi-rs/canvas";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_THUMBNAIL_MAXIMUM_BYTES } from "@/definition/ConversationContent";

import {
  createImageThumbnail,
  THUMBNAIL_SOURCE_MAXIMUM_BYTES,
} from "./ConversationImageThumbnails";

import type { StagedThumbnail } from "./ConversationAttachments";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function picture(
  width: number,
  height: number,
  mimeType: "image/png" | "image/jpeg",
): Buffer {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#336699";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#cc3333";
  context.fillRect(0, 0, width / 2, height / 2);
  return mimeType === "image/png"
    ? canvas.toBuffer("image/png")
    : canvas.toBuffer("image/jpeg", 90);
}

function stub(value: object): never {
  return value as never;
}

function filesOf(bytes: Buffer): Parameters<typeof createImageThumbnail>[0] {
  return stub({ open: () => Readable.from([bytes]) });
}

function attachment(
  bytes: Buffer,
  mimeType: string,
): Parameters<typeof createImageThumbnail>[1] {
  return { storageName: "stored", mimeType, sizeBytes: bytes.length };
}

async function bytesOf(thumbnail: StagedThumbnail): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of thumbnail.source) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("createImageThumbnail", () => {
  it("shrinks a large PNG to a WebP of at most 512 pixels", async () => {
    const original = picture(2000, 1000, "image/png");
    const thumbnail = await createImageThumbnail(
      filesOf(original),
      attachment(original, "image/png"),
    );

    expect(thumbnail?.mimeType).toBe("image/webp");
    const bytes = await bytesOf(thumbnail as StagedThumbnail);
    const decoded = await loadImage(bytes);
    expect({ width: decoded.width, height: decoded.height }).toEqual({
      width: 512,
      height: 256,
    });
    expect(bytes.length).toBeLessThanOrEqual(
      CONVERSATION_THUMBNAIL_MAXIMUM_BYTES,
    );
  });

  it("keeps a JPEG a JPEG", async () => {
    const original = picture(800, 1600, "image/jpeg");
    const thumbnail = await createImageThumbnail(
      filesOf(original),
      attachment(original, "image/jpeg"),
    );

    expect(thumbnail?.mimeType).toBe("image/jpeg");
    const decoded = await loadImage(
      await bytesOf(thumbnail as StagedThumbnail),
    );
    expect({ width: decoded.width, height: decoded.height }).toEqual({
      width: 256,
      height: 512,
    });
  });

  it("never enlarges a small image", async () => {
    const original = picture(40, 30, "image/png");
    const thumbnail = await createImageThumbnail(
      filesOf(original),
      attachment(original, "image/png"),
    );

    const decoded = await loadImage(
      await bytesOf(thumbnail as StagedThumbnail),
    );
    expect({ width: decoded.width, height: decoded.height }).toEqual({
      width: 40,
      height: 30,
    });
  });

  it("makes no preview for another type or a file above the limit", async () => {
    const original = picture(100, 100, "image/png");
    expect(
      await createImageThumbnail(
        filesOf(original),
        attachment(original, "image/gif"),
      ),
    ).toBeNull();
    expect(
      await createImageThumbnail(filesOf(original), {
        ...attachment(original, "image/png"),
        sizeBytes: THUMBNAIL_SOURCE_MAXIMUM_BYTES + 1,
      }),
    ).toBeNull();
  });

  it("makes no preview of a damaged image and does not throw", async () => {
    const original = picture(100, 100, "image/png");
    const damaged = Buffer.concat([original.subarray(0, 40), Buffer.alloc(30)]);

    expect(
      await createImageThumbnail(
        filesOf(damaged),
        attachment(damaged, "image/png"),
      ),
    ).toBeNull();
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("makes no preview of an image that claims more pixels than Pages decodes", async () => {
    const header = Buffer.alloc(40);
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(header);
    header.writeUInt32BE(20_000, 16);
    header.writeUInt32BE(20_000, 20);

    expect(
      await createImageThumbnail(
        filesOf(header),
        attachment(header, "image/png"),
      ),
    ).toBeNull();
  });

  it("makes no preview when the stored file cannot be read", async () => {
    const files = stub({
      open: () => {
        throw new Error("disk");
      },
    });

    expect(
      await createImageThumbnail(files, {
        storageName: "gone",
        mimeType: "image/png",
        sizeBytes: 10,
      }),
    ).toBeNull();
  });
});
