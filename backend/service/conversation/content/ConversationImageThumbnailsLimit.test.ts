import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";

import { CONVERSATION_THUMBNAIL_MAXIMUM_BYTES } from "@/definition/ConversationContent";

import { createImageThumbnail } from "./ConversationImageThumbnails";

const mocks = vi.hoisted(() => ({
  toBuffer: vi.fn(),
  drawImage: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@napi-rs/canvas", () => ({
  loadImage: vi.fn(async () => ({})),
  createCanvas: vi.fn((width: number, height: number) => ({
    width,
    height,
    getContext: () => ({ drawImage: mocks.drawImage }),
    toBuffer: mocks.toBuffer,
  })),
}));

function stub(value: object): never {
  return value as never;
}

function pngHeader(): Buffer {
  const header = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(header);
  header.writeUInt32BE(100, 16);
  header.writeUInt32BE(100, 20);
  return header;
}

it("makes no preview when no size and quality fits the limit", async () => {
  mocks.toBuffer.mockReturnValue(
    Buffer.alloc(CONVERSATION_THUMBNAIL_MAXIMUM_BYTES + 1),
  );
  const bytes = pngHeader();

  const thumbnail = await createImageThumbnail(
    stub({ open: () => Readable.from([bytes]) }),
    { storageName: "stored", mimeType: "image/png", sizeBytes: bytes.length },
  );

  expect(thumbnail).toBeNull();
  expect(mocks.toBuffer).toHaveBeenCalledTimes(12);
});
