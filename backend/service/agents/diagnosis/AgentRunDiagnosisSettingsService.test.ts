import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAccessDeniedError } from "@/backend/error/AgentErrors";

import { requireAgentAdministrator } from "../AgentServiceAccess";
import { AgentRunDiagnosisSettingsService } from "./AgentRunDiagnosisSettingsService";

import type { AccountAccess } from "@/definition/Authorization";

vi.mock("../AgentServiceAccess", () => ({
  requireAgentAdministrator: vi.fn(),
}));

const actor = stub<AccountAccess>({ id: "admin" });
const settings = { logRetentionDays: 30, stallMinutes: 15 };

function create(): {
  readonly service: AgentRunDiagnosisSettingsService;
  readonly repository: {
    read: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
  };
} {
  const repository = {
    read: vi.fn().mockResolvedValue(settings),
    save: vi.fn().mockResolvedValue(undefined),
  };
  return {
    service: new AgentRunDiagnosisSettingsService(repository),
    repository,
  };
}

describe("AgentRunDiagnosisSettingsService", () => {
  beforeEach(() => {
    vi.mocked(requireAgentAdministrator).mockReset();
  });

  it("supplies the settings to an administrator", async () => {
    const { service } = create();

    await expect(service.administration(actor)).resolves.toBe(settings);
    expect(requireAgentAdministrator).toHaveBeenCalledWith(actor);
  });

  it("refuses the settings card to others", async () => {
    vi.mocked(requireAgentAdministrator).mockImplementation(() => {
      throw new AgentAccessDeniedError();
    });
    const { service, repository } = create();

    await expect(service.administration(actor)).rejects.toBeInstanceOf(
      AgentAccessDeniedError,
    );
    expect(repository.read).not.toHaveBeenCalled();
  });

  it("saves valid settings", async () => {
    const { service, repository } = create();

    await service.save(actor, {
      logRetentionDays: 365,
      stallMinutes: 1,
      revision: 1,
    });

    expect(repository.save).toHaveBeenCalledWith({
      logRetentionDays: 365,
      stallMinutes: 1,
      revision: 1,
    });
  });

  it.each([
    [{ logRetentionDays: 0, stallMinutes: 15, revision: 1 }],
    [{ logRetentionDays: 366, stallMinutes: 15, revision: 1 }],
    [{ logRetentionDays: 1.5, stallMinutes: 15, revision: 1 }],
    [{ logRetentionDays: 30, stallMinutes: 0, revision: 1 }],
    [{ logRetentionDays: 30, stallMinutes: 1441, revision: 1 }],
    [{ logRetentionDays: 30, stallMinutes: Number.NaN, revision: 1 }],
  ])("rejects %j", async (input) => {
    const { service, repository } = create();

    await expect(service.save(actor, input)).rejects.toMatchObject({
      code: "profile_invalid",
    });
    expect(repository.save).not.toHaveBeenCalled();
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
