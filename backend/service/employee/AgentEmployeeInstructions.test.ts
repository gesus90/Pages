import { expect, it } from "vitest";

import { createAgentEmployeeInstructions } from "./AgentEmployeeInstructions";

import type { AgentEmployeeInstructionInput } from "./AgentEmployeeInstructions";

function input(
  overrides: Partial<AgentEmployeeInstructionInput> = {},
): AgentEmployeeInstructionInput {
  return {
    name: "Pica",
    position: null,
    roleName: null,
    soul: "# Soul",
    instructions: "Be kind.",
    memory: "",
    dream: "",
    related: [],
    access: "read_only",
    hasAdministratorRights: false,
    personName: "Anna",
    ...overrides,
  };
}

it("puts the soul and the instructions first", () => {
  const text = createAgentEmployeeInstructions(input());

  expect(
    text.startsWith("# Soul\n\nBe kind.\n\n## Arbeitsweise in Pages"),
  ).toBe(true);
  expect(text).toContain("Du sprichst gerade mit Anna.");
  expect(text).toContain("Zugriffsstufe „Lesend“");
  expect(text).toContain("Nutze ausschließlich die bereitgestellten Werkzeuge");
  expect(text).toContain(
    "Pages (Tickets, Wiki, Pläne und Läufe, Kalender, Projekte, Dateien): nur lesen",
  );
});

it("falls back to the name as heading and names the position and role", () => {
  const plain = createAgentEmployeeInstructions(input({ soul: "  " }));
  const both = createAgentEmployeeInstructions(
    input({ position: "Lead", roleName: "Verwaltung" }),
  );
  const onlyRole = createAgentEmployeeInstructions(
    input({ position: "", roleName: "Verwaltung" }),
  );

  expect(plain.startsWith("# Pica\n\n")).toBe(true);
  expect(plain).toContain("wie einen Angestellten führt.");
  expect(both).toContain("führt (Lead, Rolle Verwaltung).");
  expect(onlyRole).toContain("führt (Verwaltung).");
});

it("describes a memory run and the host access", () => {
  const text = createAgentEmployeeInstructions(
    input({
      personName: null,
      access: "yolo",
      hasLogbook: true,
      recipes: { available: [], knowledge: [] },
      isVoiceCall: true,
      logbookHint: "hint",
    }),
  );

  expect(text).toContain("Lauf deines Gedächtnisses ohne Gesprächspartner.");
  expect(text).toContain("Zugriffsstufe „YOLO“");
  expect(text).toContain("tickets_attach_file");
  expect(text).not.toContain("## MEMORY.md");
  expect(text).not.toContain("Dein Lagebuch");
  expect(text).not.toContain("Deine Rezepte");
  expect(text).not.toContain("Sprachanruf");
  expect(text).not.toContain("## Rezepte");
  expect(text).not.toContain("hint");
});

it("adds the optional rules for a person", () => {
  const text = createAgentEmployeeInstructions(
    input({
      hasLogbook: true,
      isVoiceCall: true,
      logbookHint: "3 neue Einträge",
      recipes: { available: [], knowledge: [] },
    }),
  );

  expect(text).toContain("Dein Lagebuch");
  expect(text).toContain("Sprachanruf");
  expect(text).toContain("Deine Rezepte");
  expect(text).toContain("3 neue Einträge");
  expect(text).toContain('"(noch keine)"');
  expect(text).not.toContain("Passende Wissens-Rezepte");
});

it("leaves the optional rules out when they are off", () => {
  const text = createAgentEmployeeInstructions(
    input({ hasLogbook: false, isVoiceCall: false, logbookHint: null }),
  );

  expect(text).not.toContain("Dein Lagebuch");
  expect(text).not.toContain("Sprachanruf");
  expect(text).not.toContain("Deine Rezepte");
  expect(text).not.toContain("## Rezepte");
});

it("grants the Pages tools to administrators with a reading policy", () => {
  const policy = {
    shell: "off",
    files: "off",
    web: "off",
    browser: "off",
    chat: "off",
    pages: "read",
  } as const;
  const reading = createAgentEmployeeInstructions(
    input({ toolPolicy: policy }),
  );
  const admin = createAgentEmployeeInstructions(
    input({ toolPolicy: policy, hasAdministratorRights: true }),
  );
  const adminOff = createAgentEmployeeInstructions(
    input({
      toolPolicy: { ...policy, pages: "off" },
      hasAdministratorRights: true,
    }),
  );

  expect(reading).toContain(
    "Pläne und Läufe, Kalender, Projekte, Dateien): nur lesen",
  );
  expect(admin).toContain("Dateien): voll");
  expect(admin).toContain("Administratorrechte in Pages zugewiesen");
  expect(adminOff).toContain("Dateien): nicht verfügbar");
});

it("marks memory, dream and related entries as data", () => {
  const text = createAgentEmployeeInstructions(
    input({
      memory: " Thema ",
      dream: " Lehre ",
      related: [
        {
          title: "A",
          content: "a",
          source: {
            chat: { kind: "person" },
            tickets: ["T-1"],
            wikiPages: ["w1"],
          },
        },
        {
          title: "B",
          content: "b",
          source: {
            chat: { kind: "conversation" },
            tickets: [],
            wikiPages: [],
          },
        },
        {
          title: "C",
          content: "c",
          source: { chat: null, tickets: [], wikiPages: [] },
        },
        { title: "D", content: "d", source: null },
      ] as never,
    }),
  );

  expect(text).toContain('"Thema"');
  expect(text).toContain('"Lehre"');
  expect(text).toContain("Passende Einträge aus deinem Archiv");
  expect(text).toContain("Direktchat, T-1, /wiki/w1");
  expect(text).toContain('"source":"Unterhaltung"');
  expect(text.match(/"source":"unbekannt"/gu)).toHaveLength(2);
});

it("shows empty memory and dream placeholders", () => {
  const text = createAgentEmployeeInstructions(input());

  expect(text.match(/\(noch leer\)/gu)).toHaveLength(2);
  expect(text).not.toContain("Passende Einträge");
});

it("lists the recipes and the matching guides", () => {
  const text = createAgentEmployeeInstructions(
    input({
      recipes: {
        available: [
          {
            name: "flow",
            kind: "flow",
            summary: "does",
            parameters: ["p"],
          },
          { name: "know", kind: "knowledge", summary: "knows", parameters: [] },
        ],
        knowledge: [{ name: "know", body: "guide" }],
      },
    }),
  );

  expect(text).toContain('"art":"Ablauf"');
  expect(text).toContain('"parameter":["p"]');
  expect(text).toContain('"art":"Wissen"');
  expect(text).toContain("Passende Wissens-Rezepte");
  expect(text).toContain('"anleitung":"guide"');
});
