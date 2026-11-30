import { describe, expect, it, vi } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentError } from "@/backend/error/AgentErrors";
import { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";

import { fakeOf } from "./AgentAvailabilityTestFixture";
import { OpenCodeAgentCredentials } from "./OpenCodeAgentCredentials";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

const SELECTED: AgentConnectionRecord = {
  isActive: true,
  id: "c1",
  name: "Connection",
  provider: "openrouter",
  hasApiKey: true,
  testModel: null,
  reasoningEffort: null,
  cliLoggedInAt: null,
  cliAccountLabel: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

interface Scenario {
  readonly stored?: AgentConnectionRecord | null;
  readonly check?: { readonly status: string } | null;
  readonly encrypted?: string | null;
}

function credentialsFor(scenario: Scenario): OpenCodeAgentCredentials {
  const checks = { find: vi.fn(() => Promise.resolve(scenario.check ?? null)) };
  const connections = fakeOf(AgentConnectionRepository, {
    find: vi.fn(() =>
      Promise.resolve(
        scenario.stored === undefined ? SELECTED : scenario.stored,
      ),
    ),
    checks: vi.fn(() => checks as never),
    findSecretEncrypted: vi.fn(() =>
      Promise.resolve(
        scenario.encrypted === undefined ? "enc" : scenario.encrypted,
      ),
    ),
  });
  const cipher = fakeOf(InstanceSecretCipher, {
    decrypt: vi.fn(() => "sk-secret"),
  });
  return new OpenCodeAgentCredentials(connections, cipher);
}

async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error instanceof AgentError ? error.code : error;
  }
  return null;
}

describe("OpenCodeAgentCredentials.read", () => {
  it("decrypts the key of a passed, active OpenRouter connection", async () => {
    const access = await credentialsFor({ check: { status: "passed" } }).read(
      SELECTED,
    );
    expect(access.ownProvider).toBe("openrouter");
    const environment = access.environmentFor("openrouter");
    expect(environment["OPENCODE_AUTH_CONTENT"]).toContain("sk-secret");
  });

  it.each([
    { label: "missing", stored: null },
    { label: "inactive", stored: { ...SELECTED, isActive: false } },
    { label: "without key", stored: { ...SELECTED, hasApiKey: false } },
    {
      label: "another provider than selected",
      stored: { ...SELECTED, provider: "codex_cli" as const },
    },
  ])("refuses a $label connection", async ({ stored }) => {
    const credentials = credentialsFor({ stored, check: { status: "passed" } });
    expect(await codeOf(credentials.read(SELECTED))).toBe(
      "plan_model_unavailable",
    );
  });

  it("refuses a connection of a provider other than OpenRouter", async () => {
    const other = { ...SELECTED, provider: "codex_cli" as const };
    const credentials = credentialsFor({ stored: other });
    expect(await codeOf(credentials.read(other))).toBe(
      "plan_model_unavailable",
    );
  });

  it("refuses without a passed authentication check", async () => {
    expect(
      await codeOf(
        credentialsFor({ check: { status: "failed" } }).read(SELECTED),
      ),
    ).toBe("provider_auth_failed");
    expect(await codeOf(credentialsFor({}).read(SELECTED))).toBe(
      "provider_auth_failed",
    );
  });

  it("refuses without a stored secret", async () => {
    const credentials = credentialsFor({
      check: { status: "passed" },
      encrypted: null,
    });
    expect(await codeOf(credentials.read(SELECTED))).toBe("secret_unavailable");
  });
});
