import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError } from "@/backend/logging/Logger";
import { requireAgentAdministrator } from "@/backend/service/agents/AgentServiceAccess";

import { AgentToolRebindService } from "./AgentToolRebindService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AccountAccess } from "@/definition/Authorization";
import type { AgentCheckSummary } from "@/definition/AgentConnection";
import type { AgentModelCatalog } from "@/definition/AgentModelCatalog";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: vi.fn(),
}));

const ACTOR = { id: "admin" } as unknown as AccountAccess;

function connection(
  id: string,
  provider: string,
  extra: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    id,
    name: `name-${id}`,
    provider,
    testModel: null,
    reasoningEffort: null,
    ...extra,
  } as unknown as AgentConnectionRecord;
}

function catalog(extra: Partial<AgentModelCatalog> = {}): AgentModelCatalog {
  return {
    models: [],
    intervalHours: 24,
    nextRefreshAt: null,
    attemptedAt: null,
    refreshedAt: null,
    errorCode: null,
    ...extra,
  } as unknown as AgentModelCatalog;
}

function check(extra: Partial<AgentCheckSummary> = {}): AgentCheckSummary {
  return {
    status: "passed",
    errorCode: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 1,
    ...extra,
  } as unknown as AgentCheckSummary;
}

interface Setup {
  readonly manager: Record<string, Mock>;
  readonly connections: Record<string, Mock>;
  readonly checks: Record<string, Mock>;
  readonly find: Mock;
  readonly service: AgentToolRebindService;
}

function viewsAt(
  manager: Record<string, Mock>,
  index: number,
): Record<string, unknown>[] {
  const [, views] = manager.recordConnections.mock.calls[index] as [
    string,
    Record<string, unknown>[],
  ];
  return views;
}

function setup(): Setup {
  const manager = {
    manage: vi.fn().mockResolvedValue(undefined),
    ensureTool: vi.fn().mockResolvedValue(undefined),
    recordAuthentication: vi.fn(),
    recordConnections: vi.fn(),
    recordRebinding: vi.fn(),
  };
  const find = vi.fn().mockResolvedValue(catalog());
  const connections = {
    list: vi.fn().mockResolvedValue([]),
    catalogs: vi.fn().mockReturnValue({ find }),
  };
  const checks = { run: vi.fn().mockResolvedValue(check()) };
  const service = new AgentToolRebindService({
    manager,
    connections,
    checks,
  });
  return { manager, connections, checks, find, service };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentToolRebindService.manage", () => {
  it("only re-binds for the rebind action", async () => {
    const { service, manager } = setup();
    await service.manage(ACTOR, "codex", "rebind");
    expect(manager.manage).not.toHaveBeenCalled();
    expect(manager.recordRebinding).toHaveBeenCalledWith("codex", "succeeded");
  });

  it("re-binds after install, update and rollback of a provider tool", async () => {
    const { service, manager } = setup();
    await service.manage(ACTOR, "codex", "install");
    expect(manager.manage).toHaveBeenCalledWith(ACTOR, "codex", "install");
    expect(manager.recordRebinding).toHaveBeenCalledWith("codex", "running");
  });

  it("does not re-bind after other actions or for tools without provider", async () => {
    const { service, manager } = setup();
    await service.manage(ACTOR, "codex", "check");
    await service.manage(ACTOR, "node", "update");
    expect(manager.manage).toHaveBeenCalledTimes(2);
    expect(manager.recordRebinding).not.toHaveBeenCalled();
  });
});

describe("AgentToolRebindService.rebind", () => {
  it("requires an administrator", async () => {
    vi.mocked(requireAgentAdministrator).mockImplementationOnce(() => {
      throw new Error("denied");
    });
    const { service } = setup();
    await expect(service.rebind(ACTOR, "codex")).rejects.toThrow("denied");
  });

  it("refuses a tool without provider", async () => {
    const { service } = setup();
    await expect(service.rebind(ACTOR, "node")).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("checks the connections of the provider and records the views", async () => {
    const { service, manager, connections, checks, find } = setup();
    connections.list.mockResolvedValue([
      connection("a", "codex_cli"),
      connection("b", "claude_code"),
    ]);
    find.mockResolvedValue(
      catalog({ refreshedAt: "r", errorCode: "general" as never }),
    );
    await service.rebind(ACTOR, "codex_acp");
    expect(manager.ensureTool).toHaveBeenCalledWith("codex");
    expect(manager.ensureTool).toHaveBeenCalledWith("codex_acp");
    expect(checks.run).toHaveBeenCalledTimes(1);
    expect(manager.recordAuthentication).toHaveBeenCalledWith(
      "a",
      "codex_cli",
      true,
    );
    const views = viewsAt(manager, 0);
    expect(views).toEqual([
      expect.objectContaining({
        connectionId: "a",
        status: "ready",
        checkedAt: "2026-01-01T00:00:00.000Z",
        isCatalogStale: true,
        catalogErrorCode: "general",
        catalogRefreshedAt: "r",
      }),
    ]);
    expect(manager.recordRebinding).toHaveBeenLastCalledWith(
      "codex_acp",
      "succeeded",
    );
  });

  it("marks the run failed and rethrows when a tool cannot be made ready", async () => {
    const { service, manager } = setup();
    manager.ensureTool.mockRejectedValue(new Error("boom"));
    await expect(service.rebind(ACTOR, "codex")).rejects.toThrow("boom");
    expect(manager.recordRebinding).toHaveBeenLastCalledWith("codex", "failed");
  });
});

describe("AgentToolRebindService.rebind connection status", () => {
  it("reports a login requirement from the check", async () => {
    const { service, manager, connections, checks } = setup();
    connections.list.mockResolvedValue([connection("a", "codex_cli")]);
    checks.run.mockResolvedValue(
      check({ status: "failed", errorCode: "cli_not_logged_in" as never }),
    );
    await service.rebind(ACTOR, "codex");
    expect(viewsAt(manager, 0)[0]).toMatchObject({
      status: "login_required",
      errorCode: "cli_not_logged_in",
    });
    expect(manager.recordAuthentication).toHaveBeenCalledWith(
      "a",
      "codex_cli",
      false,
    );
  });

  it("reports a plain failure for another error code or none", async () => {
    const { service, manager, connections, checks } = setup();
    connections.list.mockResolvedValue([connection("a", "codex_cli")]);
    checks.run.mockResolvedValue(
      check({ status: "failed", errorCode: "general" as never }),
    );
    await service.rebind(ACTOR, "codex");
    checks.run.mockResolvedValue(check({ status: "failed", errorCode: null }));
    await service.rebind(ACTOR, "codex");
    expect(viewsAt(manager, 0)[0].status).toBe("failed");
    expect(viewsAt(manager, 1)[0].status).toBe("failed");
  });

  it("logs a check that threw and keeps its error code", async () => {
    const { service, manager, connections, checks } = setup();
    connections.list.mockResolvedValue([
      connection("a", "codex_cli"),
      connection("b", "codex_cli"),
    ]);
    checks.run
      .mockRejectedValueOnce(new AgentError("connection_not_found"))
      .mockRejectedValueOnce(new Error("plain"));
    await service.rebind(ACTOR, "codex");
    const views = viewsAt(manager, 0);
    expect(views[0]).toMatchObject({
      status: "failed",
      errorCode: "connection_not_found",
    });
    expect(views[1]).toMatchObject({ status: "failed", errorCode: "general" });
    expect(views[0].checkedAt).toMatch(/^\d{4}-/u);
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it("reports saved selections missing from the catalog", async () => {
    const { service, manager, connections, find } = setup();
    connections.list.mockResolvedValue([
      connection("none", "codex_cli"),
      connection("empty", "codex_cli", { testModel: "m" }),
      connection("gone", "codex_cli", { testModel: "m" }),
      connection("effort", "codex_cli", {
        testModel: "m",
        reasoningEffort: "high",
      }),
      connection("ok", "codex_cli", {
        testModel: "m",
        reasoningEffort: "low",
      }),
      connection("noeffort", "codex_cli", { testModel: "m" }),
    ]);
    const withModel = catalog({
      models: [{ id: "m", reasoningEfforts: ["low"] }] as never,
    });
    find
      .mockResolvedValueOnce(withModel)
      .mockResolvedValueOnce(catalog())
      .mockResolvedValueOnce(
        catalog({ models: [{ id: "x", reasoningEfforts: [] }] as never }),
      )
      .mockResolvedValue(withModel);
    await service.rebind(ACTOR, "codex");
    const views = viewsAt(manager, 0);
    const picked = views.map(
      (view) => [view.missingModel, view.missingReasoningEffort] as const,
    );
    expect(picked).toEqual([
      [null, null],
      [null, null],
      ["m", null],
      [null, "high"],
      [null, null],
      [null, null],
    ]);
  });
});
