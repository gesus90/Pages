import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { InstanceSettingsDeniedError } from "@/backend/service/InstanceSettingsService";

import { ChatInstanceAdministrationService } from "./ChatInstanceAdministrationService";

const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  requireConfirmation: vi.fn(),
  findKey: vi.fn(),
  insertKey: vi.fn(),
  insertActivity: vi.fn(),
}));

vi.mock("./AgentAdministratorAccess", () => ({
  requireAgentAdministratorActor: mocks.requireActor,
}));
vi.mock("./AgentConfirmation", () => ({
  requireAgentConfirmation: mocks.requireConfirmation,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/AdministrationAccess", () => ({
  findAccount: (snapshot: unknown, userId: string) => ({ userId }),
}));
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = mocks.findKey;
      public insert = mocks.insertKey;
    },
  }),
);
vi.mock(
  "@/backend/database/repositories/AdministrationActivityRepository",
  () => ({
    AdministrationActivityRepository: class {
      public insert = mocks.insertActivity;
    },
  }),
);

const identity = { userId: "admin" } as unknown as never;

function summary(
  id: string,
  isActive: boolean,
): Record<string, string | boolean | null> {
  return {
    id,
    name: `n-${id}`,
    provider: "p",
    accessKind: "k",
    isActive,
    hasApiKey: true,
    testModel: null,
    updatedAt: "t",
    secret: "hidden",
  };
}

interface Fixture {
  readonly service: ChatInstanceAdministrationService;
  readonly list: Mock;
  readonly setActive: Mock;
  readonly getBranding: Mock;
  readonly updateCompanyName: Mock;
}

function fixture(): Fixture {
  const list = vi.fn(async () => [summary("c1", true), summary("c2", false)]);
  const setActive = vi.fn(async () => {});
  const getBranding = vi.fn(async () => ({
    companyName: "Acme",
    logoUrl: null as string | null,
  }));
  const updateCompanyName = vi.fn(async () => true);
  const service = new ChatInstanceAdministrationService({
    database: {
      transaction: async (work: (t: unknown) => unknown) => work({}),
    },
    connections: { list, setActive },
    settings: { getBranding, updateCompanyName },
  } as unknown as never);
  return { service, list, setActive, getBranding, updateCompanyName };
}

const connectionWrite = {
  operationId: "op",
  connectionId: "c1",
  isActive: false,
  expectedIsActive: true,
  confirmation: "DELETE",
};
const nameWrite = {
  operationId: "op",
  companyName: " New ",
  expectedCompanyName: "Acme",
};

beforeEach(() => {
  vi.restoreAllMocks();
  Object.values(mocks).forEach((mock) => mock.mockReset());
  mocks.requireActor.mockResolvedValue({
    actor: { id: "admin" },
    snapshot: {},
  });
  mocks.requireConfirmation.mockResolvedValue(undefined);
  mocks.findKey.mockResolvedValue(null);
});

it("ignores operations that are not its own", async () => {
  const { service } = fixture();
  await expect(
    service.handle(identity, "other.operation", {}),
  ).resolves.toBeNull();
  expect(mocks.requireActor).not.toHaveBeenCalled();
});

describe("ChatInstanceAdministrationService: reads", () => {
  it("lists connections without credentials", async () => {
    const { service } = fixture();
    const response = await service.handle(
      identity,
      "admin.connections.list",
      undefined,
    );
    expect(response).toMatchObject({
      apiVersion: "1",
      result: { total: 2, nextCursor: null },
    });
    expect(JSON.stringify(response)).not.toContain("hidden");
  });

  it("reads the settings with and without logo", async () => {
    const { service, getBranding } = fixture();
    await expect(
      service.handle(identity, "admin.settings.read", {}),
    ).resolves.toEqual({
      apiVersion: "1",
      result: { companyName: "Acme", hasLogo: false },
    });
    getBranding.mockResolvedValue({ companyName: "Acme", logoUrl: "/l.png" });
    await expect(
      service.handle(identity, "admin.settings.read", {}),
    ).resolves.toMatchObject({ result: { hasLogo: true } });
  });

  it("rejects an unknown settings parameter", async () => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "admin.settings.read", { x: 1 }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("ChatInstanceAdministrationService: connection activation", () => {
  it("changes the state, audits and stores the replay", async () => {
    const { service, setActive } = fixture();
    const response = await service.handle(
      identity,
      "admin.connections.setActive",
      connectionWrite,
    );
    expect(response).toEqual({
      apiVersion: "1",
      result: {
        id: "c1",
        targetType: "connection",
        changed: true,
        affectedUserIds: [],
      },
    });
    expect(setActive).toHaveBeenCalledWith({ userId: "admin" }, "c1", false);
    expect(mocks.insertActivity).toHaveBeenCalledTimes(1);
    expect(mocks.insertKey).toHaveBeenCalledTimes(1);
  });

  it("keeps an unchanged state out of the audit trail", async () => {
    const { service, setActive } = fixture();
    await service.handle(identity, "admin.connections.setActive", {
      ...connectionWrite,
      isActive: true,
    });
    expect(setActive).not.toHaveBeenCalled();
    expect(mocks.insertActivity).not.toHaveBeenCalled();
    expect(mocks.insertKey).toHaveBeenCalledTimes(1);
  });

  it("maps failures of the checks", async () => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "admin.connections.setActive", {
        ...connectionWrite,
        connectionId: "none",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      service.handle(identity, "admin.connections.setActive", {
        ...connectionWrite,
        expectedIsActive: false,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rejects a non-boolean state", async () => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "admin.connections.setActive", {
        ...connectionWrite,
        isActive: "no",
      }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("rejects missing keys", async () => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "admin.connections.setActive", {
        operationId: "op",
      }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("ChatInstanceAdministrationService: company name", () => {
  it("renames the company", async () => {
    const { service, updateCompanyName } = fixture();
    await expect(
      service.handle(identity, "admin.settings.setCompanyName", nameWrite),
    ).resolves.toMatchObject({
      result: { id: "company-name", targetType: "instance", changed: true },
    });
    expect(updateCompanyName).toHaveBeenCalledWith({ id: "admin" }, "New");
  });

  it("does nothing for the same name", async () => {
    const { service, updateCompanyName } = fixture();
    await expect(
      service.handle(identity, "admin.settings.setCompanyName", {
        ...nameWrite,
        companyName: "Acme",
      }),
    ).resolves.toMatchObject({ result: { changed: false } });
    expect(updateCompanyName).not.toHaveBeenCalled();
  });

  it.each([
    [{ companyName: null }, "INVALID_REQUEST"],
    [{ companyName: 5 }, "INVALID_REQUEST"],
    [{ companyName: "x".repeat(201) }, "INVALID_REQUEST"],
    [{ companyName: "   " }, "INVALID_REQUEST"],
    [{ expectedCompanyName: "Other" }, "CONFLICT"],
    [{ expectedCompanyName: null }, "CONFLICT"],
  ])("rejects %j", async (change, code) => {
    const { service } = fixture();
    await expect(
      service.handle(identity, "admin.settings.setCompanyName", {
        ...nameWrite,
        ...change,
      }),
    ).rejects.toMatchObject({ code });
  });

  it("rejects a refused update", async () => {
    const { service, updateCompanyName } = fixture();
    updateCompanyName.mockResolvedValue(false);
    await expect(
      service.handle(identity, "admin.settings.setCompanyName", nameWrite),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("ChatInstanceAdministrationService: replay and limits", () => {
  function stored(
    operation: string,
    resultJson: string,
  ): () => Promise<Record<string, string>> {
    return async () => ({ operation, fingerprint: "", resultJson });
  }

  it("answers a repeated call from the stored result", async () => {
    const { service, setActive } = fixture();
    let fingerprint = "";
    mocks.insertKey.mockImplementation(
      async (...args: [string, string, { fingerprint: string }]) => {
        fingerprint = args[2].fingerprint;
      },
    );
    await service.handle(
      identity,
      "admin.connections.setActive",
      connectionWrite,
    );
    setActive.mockClear();
    mocks.findKey.mockResolvedValue({
      operation: "admin.connections.setActive",
      fingerprint,
      resultJson: JSON.stringify({
        id: "c1",
        targetType: "connection",
        changed: true,
        affectedUserIds: ["ignored"],
      }),
    });
    await expect(
      service.handle(identity, "admin.connections.setActive", connectionWrite),
    ).resolves.toMatchObject({
      result: { id: "c1", changed: true, affectedUserIds: [] },
    });
    expect(setActive).not.toHaveBeenCalled();
  });

  it("conflicts when the stored call differs", async () => {
    const { service } = fixture();
    mocks.findKey.mockImplementation(
      stored("admin.connections.setActive", "{}"),
    );
    await expect(
      service.handle(identity, "admin.connections.setActive", connectionWrite),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    mocks.findKey.mockImplementation(stored("other", "{}"));
    await expect(
      service.handle(identity, "admin.connections.setActive", connectionWrite),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("conflicts on an unknown stored target type", async () => {
    const { service } = fixture();
    let fingerprint = "";
    mocks.insertKey.mockImplementation(
      async (...args: [string, string, { fingerprint: string }]) => {
        fingerprint = args[2].fingerprint;
      },
    );
    await service.handle(identity, "admin.settings.setCompanyName", nameWrite);
    mocks.findKey.mockImplementation(async () => ({
      operation: "admin.settings.setCompanyName",
      fingerprint,
      resultJson: JSON.stringify({ targetType: "person", id: "x" }),
    }));
    await expect(
      service.handle(identity, "admin.settings.setCompanyName", nameWrite),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rejects an oversized response", async () => {
    const { service } = fixture();
    vi.spyOn(Buffer, "byteLength").mockReturnValueOnce(2_000_000);
    await expect(
      service.handle(identity, "admin.settings.setCompanyName", nameWrite),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("ChatInstanceAdministrationService: error translation", () => {
  it.each([
    [new AgentAccessDeniedError(), "FORBIDDEN"],
    [new InstanceSettingsDeniedError(), "FORBIDDEN"],
    [new AgentError("connection_not_found"), "NOT_FOUND"],
    [new AgentError("login_limit_reached"), "CONFLICT"],
  ])("translates %s", async (failure, code) => {
    const { service, list } = fixture();
    list.mockRejectedValue(failure);
    await expect(
      service.handle(identity, "admin.connections.list", {}),
    ).rejects.toMatchObject({ code });
  });

  it("passes other failures through", async () => {
    const failure = new Error("db down");
    const { service, list } = fixture();
    list.mockRejectedValue(failure);
    await expect(
      service.handle(identity, "admin.connections.list", {}),
    ).rejects.toBe(failure);
  });
});
