import { expect, it } from "vitest";

import { findMessageLinks } from "./ConversationMessageLinks";

it("finds markdown links and bare addresses once, in order", () => {
  const text = [
    "See [the docs](https://a.example/x) and https://b.example/y.",
    "Again https://a.example/x and [other](https://a.example/x).",
  ].join("\n");
  expect(findMessageLinks(text)).toEqual([
    { url: "https://a.example/x", label: "the docs" },
    { url: "https://b.example/y", label: "" },
  ]);
});

it("ignores code blocks and inline code", () => {
  const text = [
    "```",
    "https://code.example/",
    "```",
    "`https://inline.example/` https://real.example/",
    "~~~",
    "https://tilde.example/",
    "~~~",
  ].join("\n");
  expect(findMessageLinks(text)).toEqual([
    { url: "https://real.example/", label: "" },
  ]);
});

it("leaves out addresses with credentials", () => {
  expect(findMessageLinks("https://user:pw@host.example/")).toEqual([]);
});
