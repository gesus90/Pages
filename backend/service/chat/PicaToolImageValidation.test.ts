import { expect, it } from "vitest";

import { isValidPicaToolImage } from "./PicaToolImageValidation";

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString(
  "base64",
);
const JPEG = Buffer.from([255, 216, 255, 0]).toString("base64");

it("accepts a PNG and a JPEG with matching signatures", () => {
  expect(isValidPicaToolImage({ mimeType: "image/png", data: PNG })).toBe(true);
  expect(isValidPicaToolImage({ mimeType: "image/jpeg", data: JPEG })).toBe(
    true,
  );
});

it("rejects a signature that does not match the type", () => {
  expect(isValidPicaToolImage({ mimeType: "image/png", data: JPEG })).toBe(
    false,
  );
  expect(isValidPicaToolImage({ mimeType: "image/jpeg", data: PNG })).toBe(
    false,
  );
  expect(isValidPicaToolImage({ mimeType: "image/gif", data: PNG })).toBe(
    false,
  );
});

it("rejects short data, a bad length and bad characters", () => {
  expect(isValidPicaToolImage({ mimeType: "image/png", data: "AAA" })).toBe(
    false,
  );
  expect(isValidPicaToolImage({ mimeType: "image/png", data: "AAAAA" })).toBe(
    false,
  );
  expect(isValidPicaToolImage({ mimeType: "image/png", data: "AA!A" })).toBe(
    false,
  );
});

it("rejects oversized data", () => {
  expect(
    isValidPicaToolImage({
      mimeType: "image/png",
      data: "A".repeat(8_000_004),
    }),
  ).toBe(false);
});

it("rejects data too short for a signature", () => {
  const shortPng = Buffer.from([137, 80, 78, 71]).toString("base64");
  const shortJpeg = Buffer.from([255, 216]).toString("base64");

  expect(isValidPicaToolImage({ mimeType: "image/png", data: shortPng })).toBe(
    false,
  );
  expect(
    isValidPicaToolImage({ mimeType: "image/jpeg", data: shortJpeg }),
  ).toBe(false);
});
