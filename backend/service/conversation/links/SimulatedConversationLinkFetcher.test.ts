import { expect, it } from "vitest";

import { SimulatedConversationLinkFetcher } from "./SimulatedConversationLinkFetcher";

it("derives a stable preview from an http address", async () => {
  const fetcher = new SimulatedConversationLinkFetcher();
  const preview = await fetcher.fetch("https://example.org/a/b?x=1");
  expect(preview).toEqual({
    title: "Vorschau von example.org",
    description: "Simulierte Vorschau der Seite /a/b",
    imageUrl: null,
  });
  expect(await fetcher.fetch("http://example.org/a/b?x=1")).not.toBeNull();
});

it("cuts overlong titles and descriptions", async () => {
  const fetcher = new SimulatedConversationLinkFetcher();
  const host = "h".repeat(400);
  const preview = await fetcher.fetch(`https://${host}.org/${"p".repeat(600)}`);
  expect(preview?.title).toHaveLength(300);
  expect(preview?.description).toHaveLength(500);
});

it("has no preview for invalid hosts, foreign schemes and unparsable text", async () => {
  const fetcher = new SimulatedConversationLinkFetcher();
  expect(await fetcher.fetch("https://site.invalid/")).toBeNull();
  expect(await fetcher.fetch("ftp://example.org/")).toBeNull();
  expect(await fetcher.fetch("not a url")).toBeNull();
});

it("never has an image", async () => {
  expect(await new SimulatedConversationLinkFetcher().fetchImage()).toBeNull();
});
