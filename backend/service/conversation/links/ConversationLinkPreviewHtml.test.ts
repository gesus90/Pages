import { expect, it } from "vitest";

import { readLinkPreview } from "./ConversationLinkPreviewHtml";

const BASE = "https://example.org/dir/page";

it("prefers Open Graph tags over title and description", () => {
  const html = `<html><head><title>Plain</title>
    <meta name="description" content="Plain description">
    <meta property="og:title" content="  Open &amp; Graph  ">
    <meta property="og:description" content="Open description">
    <meta property="og:image" content="/img/a.png"></head></html>`;
  expect(readLinkPreview(html, BASE)).toEqual({
    title: "Open & Graph",
    description: "Open description",
    imageUrl: "https://example.org/img/a.png",
  });
});

it("falls back to title and the description meta tag", () => {
  const html = `<TITLE>Hello
  World</TITLE><META NAME=" Description " CONTENT=plain>`;
  expect(readLinkPreview(html, BASE)).toEqual({
    title: "Hello World",
    description: "plain",
    imageUrl: null,
  });
});

it("returns null without any finding", () => {
  expect(readLinkPreview("<p>nothing</p>", BASE)).toBeNull();
  expect(readLinkPreview("", BASE)).toBeNull();
});

it("keeps the first occurrence of a field and attribute", () => {
  const html = `<title>One</title><title>Two</title>
    <meta property="og:title" content="First" property="x">
    <meta property="og:title" content="Second">
    <meta name="description" content="A" content="B">`;
  expect(readLinkPreview(html, BASE)).toEqual({
    title: "First",
    description: "A",
    imageUrl: null,
  });
});

it("ignores meta tags without usable content or known key", () => {
  const html = `<meta property="og:title"><meta property="og:title" content="  ">
    <meta name="keywords" content="x"><meta content="y"><meta property="foo" name="description" content="D">`;
  expect(readLinkPreview(html, BASE)).toEqual({
    title: "",
    description: "D",
    imageUrl: null,
  });
});

it("skips comments, scripts, styles and unrelated tags", () => {
  const html = `<!-- <title>Hidden</title> --><script>var a="<title>No</title>";</script>
    <style>x{}</style><metadata></metadata><b>bold</b><title>Shown</title>`;
  expect(readLinkPreview(html, BASE)?.title).toBe("Shown");
});

it("ends the scan on unclosed constructs", () => {
  expect(readLinkPreview("<!-- <title>x</title>", BASE)).toBeNull();
  expect(
    readLinkPreview("<script>never closed <title>x</title>", BASE),
  ).toBeNull();
  expect(readLinkPreview("<title>cut off", BASE)?.title).toBe("cut off");
  expect(readLinkPreview("<title", BASE)).toBeNull();
  expect(readLinkPreview('<meta content="open', BASE)).toBeNull();
  expect(readLinkPreview("<meta property=og:title content=", BASE)).toBeNull();
});

it("reads quoted, unquoted and valueless attributes", () => {
  const html = `<meta data-x / content='single "q"' property = 'og:title'>`;
  expect(readLinkPreview(html, BASE)?.title).toBe('single "q"');
  expect(
    readLinkPreview("<meta property=og:title content=Unquoted>", BASE)?.title,
  ).toBe("Unquoted");
});

it("decodes entities and replaces invalid code points", () => {
  const html = `<title>&lt;&gt;&quot;&apos;&nbsp;&#65;&#x42;&#xD800;&#0;&#x110000;&zz;&AMP;</title>`;
  expect(readLinkPreview(html, BASE)?.title).toBe("<>\"' AB���&zz;&");
});

it("cuts long texts without splitting a surrogate pair", () => {
  const long = "a".repeat(299) + "😀" + "b";
  expect(readLinkPreview(`<title>${long}</title>`, BASE)?.title).toBe(
    "a".repeat(299),
  );
  const exact = "a".repeat(300);
  expect(readLinkPreview(`<title>${exact}</title>`, BASE)?.title).toBe(exact);
  const plain = "c".repeat(400) + " tail";
  expect(readLinkPreview(`<title>${plain}</title>`, BASE)?.title).toBe(
    "c".repeat(300),
  );
});

it("resolves only short http(s) image addresses", () => {
  const image = (value: string): string | null =>
    readLinkPreview(
      `<meta property="og:image" content="${value}"><title>t</title>`,
      BASE,
    )?.imageUrl ?? null;
  expect(image("a.png")).toBe("https://example.org/dir/a.png");
  expect(image("http://other.org/x.png")).toBe("http://other.org/x.png");
  expect(image("javascript:alert(1)")).toBeNull();
  expect(image("http://[bad")).toBeNull();
  expect(image(`/${"x".repeat(2000)}`)).toBeNull();
  expect(
    readLinkPreview("<title>t</title>", "not a base")?.imageUrl,
  ).toBeNull();
  expect(
    readLinkPreview('<meta property="og:image" content="a.png">', "bad base"),
  ).toBeNull();
});
