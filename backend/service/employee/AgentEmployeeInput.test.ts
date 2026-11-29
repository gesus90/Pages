import { expect, it } from "vitest";

import { PERSON_COLORS } from "@/definition/PersonColor";

import { employeeChange, readAgentEmployeeInput } from "./AgentEmployeeInput";

function valid(overrides: Record<string, unknown> = {}): unknown {
  return {
    displayName: " Ada ",
    username: "ada.l",
    roleId: "r1",
    connectionId: "c1",
    model: "m1",
    access: "read_only",
    ...overrides,
  };
}

function rejects(overrides: Record<string, unknown>): void {
  expect(() => readAgentEmployeeInput(valid(overrides))).toThrow(
    expect.objectContaining({ code: "invalidInput" }),
  );
}

it("reads the minimal input with its defaults", () => {
  expect(readAgentEmployeeInput(valid())).toEqual({
    displayName: "Ada",
    username: "ada.l",
    position: null,
    avatarColor: null,
    roleId: "r1",
    hasAdministratorRights: undefined,
    departments: [],
    settings: {
      connectionId: "c1",
      claudeMonthlyCostLimitUsd: undefined,
      model: "m1",
      reasoningEffort: null,
      access: "read_only",
      disabledToolGroups: [],
    },
    documents: { soul: "", instructions: "" },
    memory: null,
    dream: null,
    limits: { memoryCharacters: 8000, dreamCharacters: 4000 },
    isLearningEnabled: true,
    voice: { voiceId: null, speedTenths: 10 },
  });
});

it("reads every optional field", () => {
  const color = PERSON_COLORS[0];
  const input = readAgentEmployeeInput(
    valid({
      position: " Lead ",
      avatarColor: color.toUpperCase(),
      hasAdministratorRights: true,
      departments: ["d1", "d1", "d2"],
      reasoningEffort: "high",
      claudeMonthlyCostLimitUsd: "12.5",
      disabledToolGroups: ["web", "shell"],
      soul: "a\r\nb sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      instructions: "text",
      memory: "mem",
      dream: "dream",
      memoryCharacters: "2000",
      dreamCharacters: 1000,
      isLearningEnabled: false,
      voiceId: " voice ",
      voiceSpeedTenths: 12,
    }),
  );

  expect(input).toMatchObject({
    position: "Lead",
    avatarColor: color,
    hasAdministratorRights: true,
    departments: ["d1", "d2"],
    memory: "mem",
    dream: "dream",
    limits: { memoryCharacters: 2000, dreamCharacters: 1000 },
    isLearningEnabled: false,
    voice: { voiceId: "voice", speedTenths: 12 },
    settings: {
      reasoningEffort: "high",
      claudeMonthlyCostLimitUsd: 12.5,
      disabledToolGroups: ["shell", "web"],
    },
  });
  expect(input.documents.soul.startsWith("a\nb ")).toBe(true);
});

it("treats empty values as absent", () => {
  const input = readAgentEmployeeInput(
    valid({
      position: "  ",
      avatarColor: "",
      reasoningEffort: "",
      claudeMonthlyCostLimitUsd: "",
      voiceId: "",
      memoryCharacters: null,
    }),
  );

  expect(input).toMatchObject({
    position: null,
    avatarColor: null,
    voice: { voiceId: null },
    settings: { reasoningEffort: null, claudeMonthlyCostLimitUsd: null },
  });
  expect(
    readAgentEmployeeInput(
      valid({ position: null, claudeMonthlyCostLimitUsd: null }),
    ).settings.claudeMonthlyCostLimitUsd,
  ).toBeNull();
  expect(
    readAgentEmployeeInput(valid({ voiceId: null })).voice.voiceId,
  ).toBeNull();
  expect(
    readAgentEmployeeInput(valid({ claudeMonthlyCostLimitUsd: 3 })).settings
      .claudeMonthlyCostLimitUsd,
  ).toBe(3);
});

it("rejects input that is not an object", () => {
  for (const input of [null, "x", 4, []])
    expect(() => readAgentEmployeeInput(input)).toThrow(
      expect.objectContaining({ code: "invalidInput" }),
    );
});

it("rejects invalid names", () => {
  rejects({ username: undefined });
  rejects({ username: null });
  rejects({ username: "" });
  rejects({ username: 5 });
  rejects({ username: "   " });
  rejects({ username: "a".repeat(201) });
  rejects({ username: "a\u0000b" });
  rejects({ username: "no space" });
  rejects({ position: 5 });
  rejects({ position: "p".repeat(201) });
  rejects({ position: "p\u0000" });
  rejects({ displayName: undefined });
  rejects({ displayName: "x".repeat(201) });
});

it("rejects invalid color, role and administrator flag", () => {
  rejects({ avatarColor: "not-a-color" });
  rejects({ roleId: 1 });
  rejects({ roleId: "" });
  rejects({ hasAdministratorRights: "yes" });
});

it("rejects invalid departments", () => {
  rejects({ departments: "d1" });
  rejects({ departments: [1] });
  rejects({ departments: Array.from({ length: 101 }, (_, i) => `d${i}`) });
});

it("rejects invalid settings", () => {
  rejects({ connectionId: undefined });
  rejects({ connectionId: "" });
  rejects({ model: 1 });
  rejects({ model: "" });
  rejects({ model: "m".repeat(301) });
  rejects({ access: "root" });
  rejects({ disabledToolGroups: ["nope"] });
  rejects({ reasoningEffort: 5 });
  rejects({ reasoningEffort: "e".repeat(41) });
  rejects({ claudeMonthlyCostLimitUsd: "abc" });
  rejects({ claudeMonthlyCostLimitUsd: -1 });
  rejects({ claudeMonthlyCostLimitUsd: true });
});

it("rejects invalid documents and memory files", () => {
  rejects({ soul: 5 });
  rejects({ soul: "a\u0000" });
  rejects({ soul: "x".repeat(6001) });
  rejects({ memory: 5 });
  rejects({ memory: "a\u0000" });
  rejects({ memory: "x".repeat(100_001) });
  rejects({ dream: "x".repeat(50_001) });
});

it("rejects invalid limits and voice", () => {
  rejects({ memoryCharacters: 1 });
  rejects({ dreamCharacters: "x" });
  rejects({ voiceSpeedTenths: 99 });
  rejects({ voiceSpeedTenths: 1.5 });
  rejects({ voiceId: "a\u0001b" });
  rejects({ voiceId: "v".repeat(101) });
});

it("derives the persisted change from an input", () => {
  const input = readAgentEmployeeInput(
    valid({ hasAdministratorRights: false, voiceId: "v", voiceSpeedTenths: 7 }),
  );

  expect(employeeChange(input)).toEqual({
    connectionId: "c1",
    claudeMonthlyCostLimitUsd: undefined,
    model: "m1",
    reasoningEffort: null,
    access: "read_only",
    hasAdministratorRights: false,
    disabledToolGroups: [],
    soul: "",
    instructions: "",
    isLearningEnabled: true,
    voiceId: "v",
    voiceSpeedTenths: 7,
    memoryCharacters: 8000,
    dreamCharacters: 4000,
  });
});
