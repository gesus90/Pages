import { expect, it, vi } from "vitest";

import {
  AgentProviderKeys,
  generationRoute,
  isOwnOpenCodeKey,
  isReleasedGenerationModel,
} from "./AgentProviderKeys";

import type { AgentProviderKeysDependencies } from "./AgentProviderKeys";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { PageAgentModel } from "@/definition/PageAgent";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

function model(overrides: Partial<PageAgentModel> = {}): PageAgentModel {
  return { connectionId: "c1", ...overrides } as unknown as PageAgentModel;
}

it("releases chat and tool capable models of a connection", () => {
  expect(isReleasedGenerationModel(model())).toBe(true);
  expect(isReleasedGenerationModel(model({ connectionId: undefined }))).toBe(
    false,
  );
  for (const capability of [
    "isSpeechOutputCapable",
    "isTranscriptionOnly",
    "isDecisionCapable",
    "isSpeechCapable",
  ] as const)
    expect(isReleasedGenerationModel(model({ [capability]: true }))).toBe(
      false,
    );
  expect(isReleasedGenerationModel(model({ isChatCapable: false }))).toBe(
    false,
  );
  expect(isReleasedGenerationModel(model({ isToolCapable: false }))).toBe(
    false,
  );
  expect(
    isReleasedGenerationModel(
      model({ isChatCapable: true, isToolCapable: true }),
    ),
  ).toBe(true);
});

it("routes direct generation providers over their own key", () => {
  const label = { cliAccountLabel: null };

  expect(generationRoute({ provider: "openrouter", ...label }, "m")).toEqual({
    provider: "openrouter",
    model: "m",
    keyConnection: "own",
  });
  expect(
    generationRoute({ provider: "google_ai_studio", ...label }, "g")?.provider,
  ).toBe("google_ai_studio");
  expect(generationRoute({ provider: "opencode", ...label }, "m")).toBeNull();
});

it("detects the own key of OpenCode", () => {
  const connection = { provider: "opencode", cliAccountLabel: "zai" } as const;

  expect(isOwnOpenCodeKey(connection, "zai/glm")).toBe(true);
  expect(isOwnOpenCodeKey(connection, "other/glm")).toBe(false);
  expect(
    isOwnOpenCodeKey(
      { provider: "openrouter", cliAccountLabel: "zai" },
      "zai/x",
    ),
  ).toBe(false);
});

function keys(
  secret: string | null,
  decrypt = vi.fn(() => "plain"),
): {
  decrypt: ReturnType<typeof vi.fn>;
  findSecretEncrypted: ReturnType<typeof vi.fn>;
  keys: AgentProviderKeys;
} {
  const findSecretEncrypted = vi.fn().mockResolvedValue(secret);
  return {
    decrypt,
    findSecretEncrypted,
    keys: new AgentProviderKeys(
      {
        connections: { findSecretEncrypted },
        cipher: { decrypt },
      } as unknown as AgentProviderKeysDependencies,
      "Component",
    ),
  };
}

const connection = {
  id: "c1",
  hasApiKey: true,
} as unknown as AgentConnectionRecord;
const own = {
  provider: "openrouter",
  model: "m",
  keyConnection: "own",
} as const;
const linked = { ...own, keyConnection: "linked" } as const;

it("reports whether the own connection holds a key", async () => {
  const { keys: instance } = keys(null);

  expect(await instance.hasKey(connection, own)).toBe(true);
  expect(await instance.hasKey({ ...connection, hasApiKey: false }, own)).toBe(
    false,
  );
  expect(await instance.hasKey(connection, linked)).toBe(false);
});

it("reads and decrypts the stored key", async () => {
  const { keys: instance, decrypt } = keys("cipher");

  expect(await instance.readKey(connection, own)).toBe("plain");
  expect(decrypt).toHaveBeenCalledWith("c1", "cipher");
});

it("reads no key for a linked route or a missing secret", async () => {
  const empty = keys(null);

  expect(await empty.keys.readKey(connection, linked)).toBeNull();
  expect(await empty.keys.readKey(connection, own)).toBeNull();
  expect(empty.decrypt).not.toHaveBeenCalled();
});

it("logs an unreadable key and returns none", async () => {
  const failure = new Error("bad");
  const { keys: instance } = keys(
    "cipher",
    vi.fn(() => {
      throw failure;
    }),
  );

  expect(await instance.readKey(connection, own)).toBeNull();
  expect(mocks.logged).toHaveBeenCalledWith("Component", failure);
});
