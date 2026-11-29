import { expect, it } from "vitest";

import { AnswerSentenceSplitter, speakableText } from "./AgentCallSentences";

it("turns markdown into speakable text", () => {
  const text = [
    "# Title",
    "- item `code` [link](http://x.y) ![img](a.png)",
    "```js\nconst a = 1;\n```",
    "see https://example.com now **bold** 😀",
  ].join("\n");

  expect(speakableText(text)).toBe("Title item code link see now bold");
});

it("returns nothing when no letter or digit is left", () => {
  expect(speakableText("```code```")).toBe("");
  expect(speakableText("** __ ## 😀")).toBe("");
});

it("cuts sentences at their end once the next word begins", () => {
  const splitter = new AnswerSentenceSplitter();

  expect(splitter.push("Hello world.")).toEqual([]);
  expect(splitter.push(" Next one! And")).toEqual([
    { speech: "Hello world.", start: 0, end: 12 },
    { speech: "Next one!", start: 12, end: 22 },
  ]);
  expect(splitter.flush()).toEqual([{ speech: "And", start: 22, end: 26 }]);
  expect(splitter.flush()).toEqual([]);
});

it("does not end a sentence at an abbreviation or a number", () => {
  const splitter = new AnswerSentenceSplitter();

  expect(
    splitter.push("Das ist z.B. gut und am 3. Juli 3.5 Euro. Ende"),
  ).toEqual([
    { speech: "Das ist z.B. gut und am 3. Juli 3.5 Euro.", start: 0, end: 41 },
  ]);
});

it("ends the first part at a short clause only past its minimum", () => {
  const splitter = new AnswerSentenceSplitter();
  const first = `${"a".repeat(40)}, next part`;

  expect(splitter.push("Ja, ok ")).toEqual([]);
  expect(splitter.push(first)).toEqual([
    { speech: `Ja, ok ${"a".repeat(40)},`, start: 0, end: 48 },
  ]);
});

it("keeps closing quotes with the sentence and ends at line breaks", () => {
  const splitter = new AnswerSentenceSplitter();

  expect(splitter.push('He said "stop." Then\nmore')).toEqual([
    { speech: 'He said "stop."', start: 0, end: 15 },
    { speech: "Then", start: 15, end: 21 },
  ]);
});

it("waits for text after a boundary character at the end of the buffer", () => {
  const splitter = new AnswerSentenceSplitter();

  expect(splitter.push('Wait."')).toEqual([]);
  expect(splitter.push("x")).toEqual([]);
});

it("requires a longer clause for later parts", () => {
  const splitter = new AnswerSentenceSplitter();
  splitter.push("One. Two");
  const clause = `${"b".repeat(50)}, more`;

  expect(splitter.push(`${clause} words ${"c".repeat(60)}, tail`)).toHaveLength(
    1,
  );
});

it("drops a code block whole but counts it as passed", () => {
  const splitter = new AnswerSentenceSplitter();

  expect(splitter.push("Intro. ```a.\nb.``` After. Rest")).toEqual([
    { speech: "Intro.", start: 0, end: 6 },
    { speech: "After.", start: 6, end: 25 },
  ]);
  expect(new AnswerSentenceSplitter().push("```x```\nNext line\nrest")).toEqual(
    [{ speech: "Next line", start: 8, end: 18 }],
  );
});

it("cuts an overlong run-on text at a space", () => {
  const splitter = new AnswerSentenceSplitter();
  const long = "wort ".repeat(60);

  const sentences = splitter.push(long);

  expect(sentences.length).toBeGreaterThan(0);
  expect(sentences[0]?.end).toBeLessThanOrEqual(221);
});

it("waits while an overlong part has no space or an open code block", () => {
  const splitter = new AnswerSentenceSplitter();

  expect(splitter.push("x".repeat(300))).toEqual([]);
  expect(
    new AnswerSentenceSplitter().push(`\`\`\`${"y ".repeat(200)}`),
  ).toEqual([]);
});
