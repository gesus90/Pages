/** The width and height of an image in pixels. */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

const JPEG_START_OF_SCAN = 0xda;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG_FRAME_MARKERS: ReadonlySet<number> = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function readPngSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 24 || !bytes.subarray(0, 4).equals(PNG_SIGNATURE)) {
    return null;
  }

  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function readJpegSize(bytes: Buffer): ImageSize | null {
  let offset = 2;

  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null;
    }

    const marker = bytes[offset + 1] ?? 0;

    if (JPEG_FRAME_MARKERS.has(marker)) {
      return {
        width: bytes.readUInt16BE(offset + 7),
        height: bytes.readUInt16BE(offset + 5),
      };
    }

    // The scan data begins: no frame header came before it.
    if (marker === JPEG_START_OF_SCAN) {
      return null;
    }

    offset += marker === 0xff ? 1 : 2 + bytes.readUInt16BE(offset + 2);
  }

  return null;
}

function readWebpSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 30 || bytes.toString("ascii", 8, 12) !== "WEBP") {
    return null;
  }

  const chunk = bytes.toString("ascii", 12, 16);

  if (chunk === "VP8X") {
    return {
      width: 1 + bytes.readUIntLE(24, 3),
      height: 1 + bytes.readUIntLE(27, 3),
    };
  }

  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);

    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }

  return chunk === "VP8 "
    ? {
        width: bytes.readUInt16LE(26) & 0x3fff,
        height: bytes.readUInt16LE(28) & 0x3fff,
      }
    : null;
}

/**
 * Reads the size an image states in its header, without decoding it.
 * @param bytes - The start of the image file; the header of a PNG, the frame header of a JPEG or WebP.
 * @param mimeType - `image/png`, `image/jpeg` or `image/webp`.
 * @returns The stated size, or `null` for another type or a damaged header.
 */
export function readImageSize(
  bytes: Buffer,
  mimeType: string,
): ImageSize | null {
  if (mimeType === "image/png") {
    return readPngSize(bytes);
  }

  if (mimeType === "image/jpeg") {
    return readJpegSize(bytes);
  }

  return mimeType === "image/webp" ? readWebpSize(bytes) : null;
}
