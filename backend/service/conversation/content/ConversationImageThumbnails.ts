import { Readable } from "node:stream";

import { logCaughtError } from "@/backend/logging/Logger";
import { CONVERSATION_THUMBNAIL_MAXIMUM_BYTES } from "@/definition/ConversationContent";

import { readImageSize } from "./ConversationImageSize";

import type * as CanvasLibrary from "@napi-rs/canvas";
import type { Canvas } from "@napi-rs/canvas";
import type { WikiFileStore } from "@/backend/storage/WikiFileStore";
import type { StagedThumbnail } from "./ConversationAttachments";

type CanvasModule = typeof CanvasLibrary;

const COMPONENT = "ConversationImageThumbnails";

/** The image types a preview is made for; the others stay without one. */
const SOURCE_MIME_TYPES: readonly string[] = ["image/png", "image/jpeg"];

/**
 * Largest image file a preview is made from. The original of a larger one
 * stays available as it is.
 */
export const THUMBNAIL_SOURCE_MAXIMUM_BYTES = 32 * 1024 * 1024;

// Decoding needs four bytes per pixel; a header that claims more is refused
// before any memory is spent on it.
const MAXIMUM_SOURCE_PIXELS = 25_000_000;
const LONGEST_EDGE_STEPS: readonly number[] = [512, 384, 256, 160];
const QUALITY_STEPS: readonly number[] = [80, 60, 40];

/** A preview image once encoded. */
interface EncodedThumbnail {
  readonly mimeType: string;
  readonly data: Buffer;
}

/** The stored attachment a preview is made for. */
export interface ThumbnailSource {
  readonly storageName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

// The native image library loads on first use, so a platform without it
// costs the previews only and never the start of the server.
function loadCanvasModule(): Promise<CanvasModule> {
  return import("@napi-rs/canvas");
}

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * A JPEG stays a JPEG. A PNG becomes a WebP, which keeps transparency and
 * stays small for screenshots and drawings alike.
 */
function encode(
  canvas: Canvas,
  mimeType: string,
  quality: number,
): EncodedThumbnail {
  return mimeType === "image/jpeg"
    ? { mimeType, data: canvas.toBuffer("image/jpeg", quality) }
    : { mimeType: "image/webp", data: canvas.toBuffer("image/webp", quality) };
}

async function shrink(
  bytes: Buffer,
  mimeType: string,
): Promise<EncodedThumbnail | null> {
  const size = readImageSize(bytes, mimeType);
  if (
    size === null ||
    size.width < 1 ||
    size.height < 1 ||
    size.width * size.height > MAXIMUM_SOURCE_PIXELS
  )
    return null;
  const canvasModule = await loadCanvasModule();
  const image = await canvasModule.loadImage(bytes);
  for (const longestEdge of LONGEST_EDGE_STEPS) {
    const scale = Math.min(1, longestEdge / Math.max(size.width, size.height));
    const canvas = canvasModule.createCanvas(
      Math.max(1, Math.round(size.width * scale)),
      Math.max(1, Math.round(size.height * scale)),
    );
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITY_STEPS) {
      const encoded = encode(canvas, mimeType, quality);
      if (encoded.data.length <= CONVERSATION_THUMBNAIL_MAXIMUM_BYTES)
        return encoded;
    }
  }
  return null;
}

/**
 * Makes the preview image of a stored PNG or JPEG.
 *
 * @param files - The store the attachment lies in.
 * @param attachment - The stored attachment.
 * @returns The preview with its type, or `null` for another type, a file
 * above {@link THUMBNAIL_SOURCE_MAXIMUM_BYTES}, a damaged image, one that
 * claims more pixels than Pages decodes, and whenever anything fails.
 * @remarks
 * Never throws: a missing preview must not keep the original from its
 * message. Re-encoding drops metadata such as the location of a photo; the
 * image is never enlarged.
 */
export async function createImageThumbnail(
  files: Pick<WikiFileStore, "open">,
  attachment: ThumbnailSource,
): Promise<StagedThumbnail | null> {
  if (
    !SOURCE_MIME_TYPES.includes(attachment.mimeType) ||
    attachment.sizeBytes > THUMBNAIL_SOURCE_MAXIMUM_BYTES
  )
    return null;
  try {
    const bytes = await readAll(files.open(attachment.storageName));
    const thumbnail = await shrink(bytes, attachment.mimeType);
    return thumbnail === null
      ? null
      : {
          mimeType: thumbnail.mimeType,
          source: Readable.from([thumbnail.data]),
        };
  } catch (error: unknown) {
    logCaughtError(COMPONENT, error);
    return null;
  }
}
