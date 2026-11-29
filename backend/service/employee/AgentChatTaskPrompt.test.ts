import { expect, it } from "vitest";

import { AUTOMATION_NAME_LENGTH } from "@/definition/Automation";

import { chatTaskName, chatTaskPrompt } from "./AgentChatTaskPrompt";

it("composes a German reminder prompt", () => {
  const prompt = chatTaskPrompt({
    kind: "reminder",
    request: "Erinnere mich",
    instruction: "Meeting",
    requesterName: "Anna",
    language: "de",
  });

  expect(prompt.split("\n")).toEqual([
    "[Geplante Erinnerung aus diesem Chat, angelegt von Anna]",
    "Ursprüngliche Bitte: „Erinnere mich“",
    "Woran du erinnern sollst: Meeting",
    "",
    expect.stringContaining("an Anna, beginne mit „Erinnerung:“"),
  ]);
});

it("composes an English task prompt", () => {
  const prompt = chatTaskPrompt({
    kind: "task",
    request: "Report",
    instruction: "Summarize",
    requesterName: "Bob",
    language: "en",
  });

  expect(prompt.split("\n")).toEqual([
    "[Scheduled task from this chat, created by Bob]",
    "Original request: „Report“",
    "Your instruction: Summarize",
    "",
    expect.stringContaining("Work on the instruction in this chat"),
  ]);
});

it("composes the other language and kind combinations", () => {
  const german = chatTaskPrompt({
    kind: "task",
    request: "r",
    instruction: "i",
    requesterName: "n",
    language: "de",
  });
  const english = chatTaskPrompt({
    kind: "reminder",
    request: "r",
    instruction: "i",
    requesterName: "n",
    language: "en",
  });

  expect(german).toContain(
    "[Geplante Aufgabe aus diesem Chat, angelegt von n]",
  );
  expect(english).toContain(
    "[Scheduled reminder from this chat, created by n]",
  );
  expect(english).toContain('start with "Reminder:"');
});

it("names the automation with collapsed whitespace and a length limit", () => {
  expect(chatTaskName("  a \n  b ", "en")).toBe("Chat: a b");
  expect(
    chatTaskName("x".repeat(AUTOMATION_NAME_LENGTH * 2), "de"),
  ).toHaveLength(AUTOMATION_NAME_LENGTH);
});
