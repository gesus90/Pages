import { logCaughtError } from "@/backend/logging/Logger";
import { readImageSize } from "@/backend/service/conversation/content/ConversationImageSize";
import { PICA_MOBILE_MAXIMUM_AVATAR_BYTES } from "@/definition/PicaMobileProtocol";

import type * as CanvasLibrary from "@napi-rs/canvas";
import type { Image } from "@napi-rs/canvas";
import type { ImageSize } from "@/backend/service/conversation/content/ConversationImageSize";

/** An avatar image that fits the size limit of the `avatar` message. */
export interface ShrunkAvatarImage {
  readonly mimeType: string;
  readonly data: Buffer;
}

type CanvasModule = typeof CanvasLibrary;

const COMPONENT = "PicaMobileAvatarImage";
// Decoding needs four bytes per pixel; a header that claims more is refused
// before any memory is spent on it.
const MAXIMUM_SOURCE_PIXELS = 25_000_000;
const LONGEST_EDGE_STEPS: readonly number[] = [256, 192, 128, 96, 64];
const LOSSY_QUALITY_STEPS: readonly number[] = [80, 65, 50, 35];

// The native image library loads on first use, so a platform without it
// costs the avatars only and never the start of the server.
function loadCanvasModule(): Promise<CanvasModule> {
  return import("@napi-rs/canvas");
}

function scaledSize(source: ImageSize, longestEdge: number): ImageSize {
  const scale = Math.min(
    1,
    longestEdge / Math.max(source.width, source.height),
  );

  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
}

function encodeScaled(
  canvasModule: CanvasModule,
  image: Image,
  longestEdge: number,
  mimeType: string,
): Buffer | null {
  const size = scaledSize(image, longestEdge);
  const canvas = canvasModule.createCanvas(size.width, size.height);

  canvas.getContext("2d").drawImage(image, 0, 0, size.width, size.height);

  if (mimeType === "image/png") {
    const encoded = canvas.toBuffer("image/png");

    return encoded.length <= PICA_MOBILE_MAXIMUM_AVATAR_BYTES ? encoded : null;
  }

  for (const quality of LOSSY_QUALITY_STEPS) {
    const encoded =
      mimeType === "image/jpeg"
        ? canvas.toBuffer("image/jpeg", quality)
        : canvas.toBuffer("image/webp", quality);

    if (encoded.length <= PICA_MOBILE_MAXIMUM_AVATAR_BYTES) {
      return encoded;
    }
  }

  return null;
}

async function decode(
  canvasModule: CanvasModule,
  bytes: Buffer,
): Promise<Image | null> {
  try {
    return await canvasModule.loadImage(bytes);
  } catch (error: unknown) {
    logCaughtError(COMPONENT, error);

    return null;
  }
}

/**
 * Shrinks a stored avatar image until it fits the size limit of the protocol.
 * @param bytes - The stored image bytes.
 * @param mimeType - The stored image type: JPEG, PNG or WebP.
 * @returns The re-encoded image of the same type, or `null` when the image is
 * damaged, claims more pixels than Pages decodes, or cannot be made small enough.
 * @remarks
 * Re-encoding drops metadata such as camera location. The image is never
 * enlarged, and a decoding failure is a missing avatar, not a failure of the caller.
 */
export async function shrinkAvatarImage(
  bytes: Buffer,
  mimeType: string,
): Promise<ShrunkAvatarImage | null> {
  const size = readImageSize(bytes, mimeType);

  if (
    size === null ||
    size.width < 1 ||
    size.height < 1 ||
    size.width * size.height > MAXIMUM_SOURCE_PIXELS
  ) {
    return null;
  }

  const canvasModule = await loadCanvasModule();
  const image = await decode(canvasModule, bytes);

  if (image === null) {
    return null;
  }

  for (const longestEdge of LONGEST_EDGE_STEPS) {
    const encoded = encodeScaled(canvasModule, image, longestEdge, mimeType);

    if (encoded !== null) {
      return { mimeType, data: encoded };
    }
  }

  return null;
}
