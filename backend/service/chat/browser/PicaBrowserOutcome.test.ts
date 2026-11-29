import { expect, it } from "vitest";

import { browserFailureOutcome, browserOutcome } from "./PicaBrowserOutcome";

const image = { mimeType: "image/jpeg", data: "abc" } as const;

it("turns a reply into a successful outcome, with images only when present", () => {
  expect(browserOutcome({ text: "ok", images: [] })).toEqual({
    ok: true,
    result: "ok",
    error: null,
  });
  expect(browserOutcome({ text: "ok", images: [image] })).toEqual({
    ok: true,
    result: "ok",
    error: null,
    images: [image],
  });
});

it("reports a failure with its hint, facts and the parsed observation", () => {
  const outcome = browserFailureOutcome("STALE_REF", {
    facts: { state: "paused" },
    observation: { text: JSON.stringify({ url: "x" }), images: [image] },
  });

  expect(outcome.ok).toBe(false);
  expect(outcome.error).toBe("STALE_REF");
  expect(outcome.images).toEqual([image]);
  expect(JSON.parse(outcome.result as string)).toMatchObject({
    error: "STALE_REF",
    state: "paused",
    observation: { url: "x" },
  });
});

it("falls back to a generic hint and ignores unreadable observations", () => {
  const outcome = browserFailureOutcome("UNKNOWN_CODE", {
    observation: { text: "not json", images: [] },
  });

  expect(outcome.images).toBeUndefined();
  expect(JSON.parse(outcome.result as string)).toEqual({
    error: "UNKNOWN_CODE",
    hint: "The call failed.",
  });
  expect(browserFailureOutcome("BROWSER_CLOSED").error).toBe("BROWSER_CLOSED");
});
