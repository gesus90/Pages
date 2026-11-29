import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_PORT } from "@/backend/config/PagesConfig";
import { DEFAULT_LOG_RETENTION_DAYS } from "@/definition/Logging";

import {
  ServerSettingsDeniedError,
  ServerSettingsService,
} from "./ServerSettingsService";

import type { PermissionService } from "@/backend/auth/PermissionService";
import type { ConfigFile } from "@/backend/config/ConfigFile";
import type { AcpResourceScheduler } from "@/backend/service/agents/AcpResourceScheduler";
import type { User } from "@/definition/User";

const logger = vi.hoisted(() => ({
  logEvent: vi.fn(),
  readLoggingStatus: vi.fn(() => ({ ok: true })),
  updateLogRetention: vi.fn(async () => undefined),
}));

vi.mock("@/backend/logging/Logger", () => logger);

type LeaseScheduler = Pick<AcpResourceScheduler, "leaseCleanup">;

const ACTOR = { id: "u1" } as unknown as User;

function createService(
  allowed = true,
  config: Record<string, unknown> | null = {},
): {
  service: ServerSettingsService;
  configFile: {
    read: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
} {
  const configFile = {
    read: vi.fn().mockResolvedValue(config),
    update: vi.fn().mockResolvedValue(undefined),
  };
  const permissions = { allows: vi.fn().mockResolvedValue(allowed) };

  return {
    service: new ServerSettingsService(
      configFile as unknown as ConfigFile,
      permissions as unknown as PermissionService,
    ),
    configFile,
  };
}

function createScheduler(limitSource = "config"): AcpResourceScheduler {
  return {
    snapshot: vi.fn(() => ({ limitSource })),
    updateMaxConcurrentAcpSessions: vi.fn(() => ({ limit: 3 })),
  } as unknown as AcpResourceScheduler;
}

describe("ServerSettingsService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports whether the actor may manage the instance", async () => {
    await expect(createService(false).service.canManage(ACTOR)).resolves.toBe(
      false,
    );
  });

  it("reads the stored port or the default", async () => {
    await expect(
      createService(true, { port: 99 }).service.readPort(),
    ).resolves.toBe(99);
    await expect(createService(true, null).service.readPort()).resolves.toBe(
      DEFAULT_PORT,
    );
  });

  it("reads logging settings for a manager", async () => {
    const stored = createService(true, { logRetentionDays: 7 });
    const missing = createService(true, null);

    await expect(stored.service.readLogging(ACTOR)).resolves.toMatchObject({
      retentionDays: 7,
    });
    await expect(missing.service.readLogging(ACTOR)).resolves.toMatchObject({
      retentionDays: DEFAULT_LOG_RETENTION_DAYS,
    });
  });

  it("denies and logs logging access without permission", async () => {
    const { service } = createService(false);

    await expect(service.readLogging(ACTOR)).rejects.toBeInstanceOf(
      ServerSettingsDeniedError,
    );
    expect(logger.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "authorization.logging.denied" }),
    );
  });

  it("stores valid retention and applies it", async () => {
    const { service, configFile } = createService();

    await expect(
      service.updateLogging(ACTOR, DEFAULT_LOG_RETENTION_DAYS),
    ).resolves.toBe(true);

    const change = configFile.update.mock.calls[0]?.[0] as (
      config: object,
    ) => object;
    expect(change({})).toEqual({
      logRetentionDays: DEFAULT_LOG_RETENTION_DAYS,
    });
    expect(logger.updateLogRetention).toHaveBeenCalledWith(
      DEFAULT_LOG_RETENTION_DAYS,
    );
  });

  it("rejects invalid retention", async () => {
    const { service, configFile } = createService();

    await expect(service.updateLogging(ACTOR, -5)).resolves.toBe(false);
    expect(configFile.update).not.toHaveBeenCalled();
  });
});

describe("ServerSettingsService ACP and port", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("updates the ACP session limit", async () => {
    const { service, configFile } = createService();
    const scheduler = createScheduler();

    const result = await service.updateAcpResources(ACTOR, 3, scheduler);

    expect(result).toEqual({ ok: true, resources: { limit: 3 } });
    const change = configFile.update.mock.calls[0]?.[0] as (
      config: object,
    ) => object;
    expect(change({})).toEqual({ maxConcurrentAcpSessions: 3 });
  });

  it("rejects ACP updates for invalid limits, environment overrides and denied actors", async () => {
    const scheduler = createScheduler();

    await expect(
      createService().service.updateAcpResources(ACTOR, -1, scheduler),
    ).resolves.toEqual({ ok: false, error: "invalidSetting" });
    await expect(
      createService().service.updateAcpResources(
        ACTOR,
        3,
        createScheduler("environment"),
      ),
    ).resolves.toEqual({ ok: false, error: "environmentOverride" });
    await expect(
      createService(false).service.updateAcpResources(ACTOR, 3, scheduler),
    ).rejects.toBeInstanceOf(ServerSettingsDeniedError);
  });

  it("previews and cleans up ACP leases", async () => {
    const report = { entries: [{}], counts: { released: 1 } };
    const leaseCleanup = {
      preview: vi.fn().mockResolvedValue(report),
      cleanup: vi.fn().mockResolvedValue(report),
    };
    const { service } = createService();

    await service.checkAcpLeases(
      ACTOR,
      { leaseCleanup } as unknown as LeaseScheduler,
      {
        mode: "preview",
      },
    );
    await service.checkAcpLeases(
      ACTOR,
      { leaseCleanup } as unknown as LeaseScheduler,
      {
        mode: "cleanup",
        instanceIds: ["a"],
      },
    );

    expect(leaseCleanup.preview).toHaveBeenCalledOnce();
    expect(leaseCleanup.cleanup).toHaveBeenCalledWith(new Set(["a"]));
  });

  it("denies the lease check without permission", async () => {
    await expect(
      createService(false).service.checkAcpLeases(
        ACTOR,
        {} as unknown as LeaseScheduler,
        {
          mode: "preview",
        },
      ),
    ).rejects.toBeInstanceOf(ServerSettingsDeniedError);
  });

  it("stores a valid port and refuses invalid or denied changes", async () => {
    const { service, configFile } = createService();

    await expect(service.updatePort(ACTOR, 8080)).resolves.toBe(true);
    const change = configFile.update.mock.calls[0]?.[0] as (
      config: object,
    ) => object;
    expect(change({})).toEqual({ port: 8080 });
    await expect(service.updatePort(ACTOR, 0)).resolves.toBe(false);
    await expect(
      createService(false).service.updatePort(ACTOR, 8080),
    ).rejects.toBeInstanceOf(ServerSettingsDeniedError);
  });
});
