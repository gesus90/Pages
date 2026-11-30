import { describe, expect, it, vi } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";

import { ACCOUNT, fakeOf } from "./AgentAvailabilityTestFixture";
import { OpenCodeProviderLinks } from "./OpenCodeProviderLinks";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function recordOf(
  overrides: Partial<AgentConnectionRecord>,
): AgentConnectionRecord {
  return {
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
    ...overrides,
  };
}

function linksFor(
  record: AgentConnectionRecord | null,
  check: () => Promise<unknown> = () => Promise.resolve(),
): { links: OpenCodeProviderLinks; check: ReturnType<typeof vi.fn> } {
  const checkMock = vi.fn(check);
  const connections = fakeOf(AgentConnectionRepository, {
    find: vi.fn(() => Promise.resolve(record)),
  });
  return {
    links: new OpenCodeProviderLinks({ connections, check: checkMock }),
    check: checkMock,
  };
}

describe("OpenCodeProviderLinks.afterKeyChange", () => {
  it("checks an active linked connection with a key", async () => {
    const { links, check } = linksFor(recordOf({}));
    await links.afterKeyChange(ACCOUNT, "c1");
    expect(check).toHaveBeenCalledWith(ACCOUNT, "c1");
  });

  it.each([
    { label: "missing", record: null },
    { label: "unlinked", record: recordOf({ provider: "codex_cli" }) },
    { label: "inactive", record: recordOf({ isActive: false }) },
    { label: "keyless", record: recordOf({ hasApiKey: false }) },
  ])("does not check a $label connection", async ({ record }) => {
    const { links, check } = linksFor(record);
    await links.afterKeyChange(ACCOUNT, "c1");
    expect(check).not.toHaveBeenCalled();
  });

  it("logs a failed check instead of throwing", async () => {
    const { links } = linksFor(recordOf({}), () =>
      Promise.reject(new Error("x")),
    );
    await expect(links.afterKeyChange(ACCOUNT, "c1")).resolves.toBeUndefined();
  });
});

describe("OpenCodeProviderLinks.activate", () => {
  it("checks an active OpenCode connection", async () => {
    const { links, check } = linksFor(recordOf({ provider: "opencode" }));
    await links.activate(ACCOUNT, "c1");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "missing", record: null },
    { label: "of another provider", record: recordOf({}) },
    {
      label: "inactive",
      record: recordOf({ provider: "opencode", isActive: false }),
    },
  ])("ignores a $label connection", async ({ record }) => {
    const { links, check } = linksFor(record);
    await links.activate(ACCOUNT, "c1");
    expect(check).not.toHaveBeenCalled();
  });
});
