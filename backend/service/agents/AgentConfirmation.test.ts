import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findByUserId: vi.fn() }));
vi.mock("@/backend/database/repositories/UserSettingsRepository", () => ({
  UserSettingsRepository: class {
    public readonly findByUserId = mocks.findByUserId;
  },
}));

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  agentConfirmationWord,
  requireAgentConfirmation,
} from "./AgentConfirmation";

import type { DatabaseTransaction } from "@/backend/database/Database";

const database = {
  query: vi.fn(),
  execute: vi.fn(),
} as unknown as DatabaseTransaction;

beforeEach(() => vi.clearAllMocks());

describe("agentConfirmationWord", () => {
  it("asks for DELETE in English", async () => {
    mocks.findByUserId.mockResolvedValue({ language: "en" });
    expect(await agentConfirmationWord(database, "user")).toBe("DELETE");
  });

  it("asks for LÖSCHEN in another language or without settings", async () => {
    mocks.findByUserId.mockResolvedValueOnce({ language: "de" });
    expect(await agentConfirmationWord(database, "user")).toBe("LÖSCHEN");
    mocks.findByUserId.mockResolvedValueOnce(null);
    expect(await agentConfirmationWord(database, "user")).toBe("LÖSCHEN");
  });
});

describe("requireAgentConfirmation", () => {
  it("accepts the exact word", async () => {
    mocks.findByUserId.mockResolvedValue({ language: "en" });
    await expect(
      requireAgentConfirmation(database, "user", "DELETE"),
    ).resolves.toBeUndefined();
  });

  it("refuses any other value", async () => {
    mocks.findByUserId.mockResolvedValue({ language: "en" });
    await expect(
      requireAgentConfirmation(database, "user", "delete"),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });
});
