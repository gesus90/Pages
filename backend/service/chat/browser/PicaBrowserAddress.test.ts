import { expect, it } from "vitest";

import { addressForModel } from "./PicaBrowserAddress";

it("hides secret query values, credentials and fragments", () => {
  expect(
    addressForModel("https://u:p@example.com/a?token=abc&page=2&x_code=1#frag"),
  ).toBe(
    "https://example.com/a?token=%E2%80%A6&page=2&x_code=%E2%80%A6#%E2%80%A6",
  );
});

it("keeps an address without a fragment free of one", () => {
  expect(addressForModel("https://example.com/a?page=2")).toBe(
    "https://example.com/a?page=2",
  );
});

it("returns text that is no URL unchanged", () => {
  expect(addressForModel("not a url")).toBe("not a url");
});
