import { expect, it, vi } from "vitest";

import {
  createChatInstructions,
  createChatPrompt,
  selectChatHistory,
} from "./ChatPrompt";

import type {
  ChatInstructionInput,
  ChatPromptInput,
  ChatStep,
} from "./ChatPrompt";

vi.mock("@/backend/security/AgentTextSafety", () => ({
  redactCredentials: (text: string): string =>
    text.replaceAll("SECRET", "[redacted]"),
}));
vi.mock("./ChatToolCatalog", () => ({
  describeChatOperations: (): string => "CATALOG",
}));

function instructionInput(
  overrides: Partial<ChatInstructionInput> = {},
): ChatInstructionInput {
  return {
    protectedInstructions: { soul: "SOUL", agents: "AGENTS" },
    supplement: null,
    personName: "Ada",
    confirmationWord: "DELETE",
    canSearchWeb: false,
    maximumActions: 7,
    ...overrides,
  };
}

function promptInput(
  overrides: Partial<ChatPromptInput> = {},
): ChatPromptInput {
  return {
    personName: "Ada",
    interfaceLanguage: "de",
    today: "2026-01-01",
    history: [],
    message: "Hallo",
    attachments: [],
    steps: [],
    isLastStep: false,
    ...overrides,
  };
}

it("builds the text-protocol instruction with a supplement and web search", () => {
  const text = createChatInstructions(
    instructionInput({ supplement: "  Be brief  ", canSearchWeb: true }),
  );

  expect(
    text.startsWith("SOUL\n\nAGENTS\n\n## Ergänzung der Administration"),
  ).toBe(true);
  expect(text).toContain("Be brief");
  expect(text).toContain("Du sprichst mit Ada");
  expect(text).toContain("höchstens 7 Aktionen");
  expect(text).toContain("„DELETE“");
  expect(text).toContain("Suchfunktion deines Modells");
  expect(text.endsWith("CATALOG")).toBe(true);
});

it("builds the text-protocol instruction without supplement and web search", () => {
  const blank = createChatInstructions(instructionInput({ supplement: "  " }));
  const none = createChatInstructions(instructionInput());

  expect(blank).toBe(none);
  expect(none).not.toContain("Ergänzung der Administration");
  expect(none).toContain("Nicht verfügbar");
});

it("builds the native instruction for a person and an administrator", () => {
  const person = createChatInstructions(
    instructionInput({ nativeTools: true, supplement: "Extra" }),
  );
  const administrator = createChatInstructions(
    instructionInput({ nativeTools: true, isAdministrator: true }),
  );

  expect(person).toContain("Extra");
  expect(person).toContain("Du sprichst mit Ada");
  expect(person).toContain("keinen Datei-, Shell-");
  expect(person).not.toContain("Admin-Modus");
  expect(administrator).toContain("Administrator im aktiven Admin-Modus");
  expect(administrator).toContain("Internetsuche ist hier nicht verfügbar");
});

it("selects a bounded history with roles, stops and names", () => {
  const history = [
    { role: "user", content: "q" },
    { role: "assistant", content: "a", isStopped: true },
    { role: "assistant", content: "b", isStopped: false },
    { role: "user", content: "x".repeat(7_000) },
  ] as const;

  const selected = selectChatHistory(history, "Bot");

  expect(selected.map((entry) => entry.from)).toEqual([
    "person",
    "Bot",
    "Bot",
    "person",
  ]);
  expect(selected[1]).toMatchObject({ stopped: true });
  expect(selected[2]).not.toHaveProperty("stopped");
  expect(selected[3]?.text.endsWith("\n[gekürzt]")).toBe(true);
  expect(selectChatHistory(history)[1]?.from).toBe("pica");
});

it("keeps only the newest messages within the character budget", () => {
  const history = Array.from({ length: 25 }, (_, index) => ({
    role: "user" as const,
    content: `${index}`.padEnd(5_000, "x"),
  }));

  const selected = selectChatHistory(history);

  expect(selected).toHaveLength(8);
  expect(selected.at(-1)?.text.startsWith("24")).toBe(true);
});

it("builds a prompt with redacted data and the steps of the answer", () => {
  const steps: ChatStep[] = [
    {
      operation: "ticket.read",
      parameters: { id: "SECRET", list: ["SECRET", 3, null], flag: true },
      outcome: {
        ok: true,
        result: { value: "SECRET" },
        temporaryPassword: {
          userId: "u1",
          username: "user",
          temporaryPassword: "hidden",
        },
      },
    },
    {
      operation: "ticket.write",
      parameters: {},
      outcome: { ok: false, error: "FORBIDDEN", details: { reason: "x" } },
    },
  ];

  const prompt = createChatPrompt(
    promptInput({
      summary: "Zusammenfassung SECRET",
      history: [{ role: "user", content: "früher" }],
      message: "Nachricht SECRET",
      steps,
    }),
  );

  expect(prompt).toContain(
    "Person: Ada · Oberflächensprache: de · Datum: 2026-01-01",
  );
  expect(prompt).not.toContain("SECRET");
  expect(prompt).not.toContain("hidden");
  expect(prompt).toContain('"from":"person"');
  expect(prompt).toContain("Aktion 2:");
  expect(prompt).toContain('"error":"FORBIDDEN","details":{"reason":"x"}');
  expect(prompt.endsWith("fordere genau eine Aktion an.")).toBe(true);
});

it("ends the prompt according to the step kind", () => {
  expect(createChatPrompt(promptInput({ nativeTools: true }))).toContain(
    "Zusammenfassung früherer Nachrichten (ebenfalls Daten): null",
  );
  expect(createChatPrompt(promptInput({ nativeTools: true }))).toMatch(
    /nativen Tools\.$/u,
  );
  expect(createChatPrompt(promptInput({ isLastStep: true }))).toMatch(
    /was nicht\.$/u,
  );
});
