import { expect, it } from "vitest";

import {
  decodeEntities,
  htmlTitle,
  htmlToText,
  parseSearchResults,
} from "./AgentWebText";

it("decodes named, decimal and hexadecimal references", () => {
  expect(decodeEntities("a &amp; b &auml; &#65; &#x42; &#X43;")).toBe(
    "a & b ä A B C",
  );
});

it("keeps unknown names and invalid code points as written", () => {
  expect(decodeEntities("&unknown; &#0; &#x110000; &#99999999;")).toBe(
    "&unknown; &#0; &#x110000; &#99999999;",
  );
});

it("reads the title of a page", () => {
  expect(htmlTitle("<title lang=x>\n A &amp;  B </title>")).toBe("A & B");
  expect(htmlTitle("<title> </title>")).toBeNull();
  expect(htmlTitle("<p>none</p>")).toBeNull();
});

it("turns markup into readable lines", () => {
  const html = [
    "<!-- note --><head><title>T</title></head>",
    "<script>var a = 1;</script><style>p{}</style>",
    "<h1>Head</h1><p>Text<br>more&nbsp;text</p>",
    '<a class="x" href="https://example.com/a">Link</a>',
    '<a href="/relative">Relative</a>',
    "<ul><li>One</li><li>Two</li></ul>",
    "<table><tr><td>A</td><th>B</th></tr></table>",
    "<p></p><p></p>",
  ].join("");

  expect(htmlToText(html)).toBe(
    [
      "Head",
      "",
      "Text",
      "more text",
      "Link [https://example.com/a]Relative",
      "",
      "- One",
      "- Two",
      "",
      "| A | B",
    ].join("\n"),
  );
});

const page = [
  '<div class="result results_links">',
  '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.example%2F">Title <b>A</b></a>',
  '<a class="result__snippet" href="x">Snippet &amp; A</a></div>',
  '<div class="result__body">',
  '<a href="https://b.example/" class="result__a">B</a></div>',
  '<div class="result">',
  '<a class="result__a" href="https://a.example/">Again</a></div>',
  '<div class="result">no link</div>',
  '<div class="result">',
  '<a class="result__a" href="javascript:void(0)">Script</a></div>',
  '<div class="result">',
  '<a class="result__a" href="http://[bad">Broken</a></div>',
  '<div class="result">',
  '<a class="result__a" href="https://c.example/">C</a></div>',
].join("");

it("reads the hits of a result page without duplicates", () => {
  expect(parseSearchResults(page, 10)).toEqual([
    { title: "Title A", url: "https://a.example/", snippet: "Snippet & A" },
    { title: "B", url: "https://b.example/", snippet: "" },
    { title: "C", url: "https://c.example/", snippet: "" },
  ]);
});

it("stops at the limit", () => {
  expect(parseSearchResults(page, 1)).toHaveLength(1);
  expect(parseSearchResults("nothing", 5)).toEqual([]);
});
