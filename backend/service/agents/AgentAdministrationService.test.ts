import { beforeEach, describe, expect, it, vi } from "vitest";

import { AdministrationError } from "@/backend/error/AdministrationError";
import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import {
  EmailTakenError,
  UsernameTakenError,
} from "@/backend/error/UserErrors";

import { AgentAdministrationService } from "./AgentAdministrationService";

import type { ServerCache } from "@/backend/cache/ServerCache";
import type { Database } from "@/backend/database/Database";
import type { AgentAdministrationContext } from "./AgentAdministrationContext";
import type { AgentIdentity } from "@/definition/McpAuthorization";

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  insertKey: vi.fn(),
  insertActivity: vi.fn(),
  confirm: vi.fn(),
  read: vi.fn(),
  rights: vi.fn(),
  member: vi.fn(),
  chat: vi.fn(),
  translate: vi.fn((error: unknown) => error),
  contexts: [] as unknown[],
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/auth/PasswordHasher", () => ({ PasswordHasher: class {} }));
vi.mock("@/backend/cache/ServerCache", () => ({
  ServerCache: { disabled: () => "disabled" },
}));
vi.mock("@/backend/service/AdministrationService", () => ({
  AdministrationService: class {},
}));
vi.mock("@/backend/service/GroupAdministrationService", () => ({
  GroupAdministrationService: class {},
}));
vi.mock(
  "@/backend/database/repositories/AdministrationActivityRepository",
  () => ({
    AdministrationActivityRepository: class {
      /** Stub of the activity insert. */
      public insert = mocks.insertActivity;
    },
  }),
);
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      /** Stub of the key lookup. */
      public find = mocks.find;
      /** Stub of the key insert. */
      public insert = mocks.insertKey;
    },
  }),
);
vi.mock("./AgentAdministrationParameters", () => ({
  readAdminParameters: (...parameters: unknown[]) => parameters[1],
  readAdminChanged: (input: unknown) => input,
}));
vi.mock("./AgentAdministrationReads", () => ({
  readAgentAdministration: mocks.read,
}));
vi.mock("./AgentAdministratorAccess", () => ({
  requireAgentAdministratorActor: async () => ({
    actor: { id: "admin" },
    repository: "repository",
    snapshot: "snapshot",
  }),
}));
vi.mock("./AgentAdministrationRights", () => ({
  assignAdminRole: mocks.rights,
  setAdminRolePermissions: mocks.rights,
  setAdminScope: mocks.rights,
}));
vi.mock("./AgentAdministrationMemberships", () => ({
  renameAdminDepartment: mocks.member,
  setAdminDepartments: mocks.member,
  setAdminUserName: mocks.member,
  updateAdminGroup: mocks.member,
}));
vi.mock("./AgentConfirmation", () => ({
  requireAgentConfirmation: mocks.confirm,
}));
vi.mock("./AgentTicketErrors", () => ({
  translateAgentTicketError: mocks.translate,
}));
vi.mock("./ChatAdministrationWrites", () => ({
  applyChatAdministration: mocks.chat,
}));

const identity: AgentIdentity = {
  userId: "admin",
  isAdmin: true,
  permissions: [],
};
const changed = {
  id: "x",
  targetType: "person",
  changed: true,
  affectedUserIds: ["x"],
};
const invalidations = {
  invalidateProjectMembership: vi.fn(),
  invalidateUsers: vi.fn(),
  invalidateWorkItems: vi.fn(),
  invalidateLabels: vi.fn(),
  invalidateGitHub: vi.fn(),
};
const database = {
  transaction: async (work: (transaction: string) => Promise<unknown>) =>
    work("transaction"),
} as unknown as Database;

function service(
  channel: "mcp" | "chat" = "mcp",
  employees?: AgentAdministrationContext["employees"],
): AgentAdministrationService {
  return new AgentAdministrationService(
    database,
    invalidations as unknown as ServerCache,
    channel,
    employees,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.find.mockResolvedValue(null);
  mocks.rights.mockResolvedValue(changed);
  mocks.member.mockResolvedValue(changed);
  mocks.chat.mockResolvedValue({ result: changed });
  mocks.read.mockResolvedValue({ entries: [] });
  mocks.translate.mockImplementation((error: unknown) => error);
});

describe("handle reads", () => {
  it("ignores operations outside its catalog", async () => {
    expect(await service().handle(identity, "other", {})).toBeNull();
    expect(
      await service("mcp").handle(identity, "admin.users.create", {}),
    ).toBeNull();
  });

  it("answers a read without touching the caches", async () => {
    expect(await service().handle(identity, "admin.roles.list", {})).toEqual({
      apiVersion: "1",
      result: { entries: [] },
    });
    expect(invalidations.invalidateUsers).not.toHaveBeenCalled();
  });

  it("refuses a response above the size limit", async () => {
    mocks.read.mockResolvedValue({ text: "x".repeat(1_048_577) });
    await expect(
      service().handle(identity, "admin.roles.list", {}),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("handle writes", () => {
  const input = { operationId: "op" };

  it.each([
    ["admin.roles.setPermissions", mocks.rights],
    ["admin.roles.assign", mocks.rights],
    ["admin.users.setScope", mocks.rights],
    ["admin.users.setName", mocks.member],
    ["admin.users.setDepartments", mocks.member],
    ["admin.groups.update", mocks.member],
    ["admin.departments.rename", mocks.member],
  ])("applies %s and records it", async (operation, handler) => {
    const response = await service().handle(identity, operation, input);
    expect(response).toEqual({ apiVersion: "1", result: changed });
    expect(handler).toHaveBeenCalledOnce();
    expect(mocks.insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ operation, source: "mcp" }),
    );
    expect(mocks.insertKey).toHaveBeenCalledWith(
      "admin",
      "op",
      expect.objectContaining({ operation }),
    );
    expect(invalidations.invalidateGitHub).toHaveBeenCalled();
  });

  it("passes the employee access to the operation context", async () => {
    const employees =
      vi.fn<NonNullable<AgentAdministrationContext["employees"]>>();
    await service("mcp", employees).handle(
      identity,
      "admin.roles.assign",
      input,
    );
    expect(mocks.rights).toHaveBeenCalledWith(
      expect.objectContaining({ employees }),
      input,
    );
  });

  it("routes chat-only operations and records the chat source", async () => {
    await service("chat").handle(identity, "admin.groups.create", input);
    expect(mocks.chat).toHaveBeenCalledOnce();
    expect(mocks.insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ source: "ai" }),
    );
  });

  it("skips activity and caches for an unchanged result", async () => {
    mocks.rights.mockResolvedValue({ ...changed, changed: false });
    await service().handle(identity, "admin.roles.assign", input);
    expect(mocks.insertActivity).not.toHaveBeenCalled();
    expect(invalidations.invalidateUsers).not.toHaveBeenCalled();
    expect(mocks.insertKey).toHaveBeenCalled();
  });

  it("confirms a given confirmation, but never for deletions", async () => {
    await service().handle(identity, "admin.roles.assign", {
      ...input,
      confirmation: "yes",
    });
    expect(mocks.confirm).toHaveBeenCalledWith("transaction", "admin", "yes");
    mocks.confirm.mockClear();
    await service("chat").handle(identity, "admin.groups.delete", {
      ...input,
      confirmation: "yes",
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.chat).toHaveBeenLastCalledWith(
      expect.anything(),
      "admin.groups.delete",
      input,
    );
  });
});

describe("handle replays and limits", () => {
  const input = { operationId: "op" };

  it("replays a stored result for the same request", async () => {
    const first = service();
    await first.handle(identity, "admin.roles.assign", input);
    const stored = mocks.insertKey.mock.calls[0]?.[2] as {
      operation: string;
      fingerprint: string;
      resultJson: string;
    };
    mocks.find.mockResolvedValue(stored);
    mocks.rights.mockClear();
    expect(await first.handle(identity, "admin.roles.assign", input)).toEqual({
      apiVersion: "1",
      result: changed,
    });
    expect(mocks.rights).not.toHaveBeenCalled();
  });

  it("conflicts with another operation or other parameters", async () => {
    mocks.find.mockResolvedValue({
      operation: "admin.roles.assign",
      fingerprint: "other",
      resultJson: "{}",
    });
    await expect(
      service().handle(identity, "admin.roles.assign", input),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    mocks.find.mockResolvedValue({
      operation: "admin.users.setScope",
      fingerprint: "other",
      resultJson: "{}",
    });
    await expect(
      service().handle(identity, "admin.roles.assign", input),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses an oversized result", async () => {
    mocks.rights.mockResolvedValue({
      ...changed,
      affectedUserIds: ["x".repeat(1_048_577)],
    });
    await expect(
      service().handle(identity, "admin.roles.assign", input),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("error translation", () => {
  async function failure(error: Error): Promise<unknown> {
    mocks.read.mockRejectedValue(error);
    return service()
      .handle(identity, "admin.roles.list", {})
      .catch((caught: unknown) => caught);
  }

  it("maps employee and administration errors", async () => {
    expect(await failure(new AgentEmployeeError("forbidden"))).toMatchObject({
      code: "INVALID_REQUEST",
    });
    expect(await failure(new AdministrationError("forbidden"))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await failure(new AdministrationError("notFound"))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      await failure(new AdministrationError("invalidInput")),
    ).toMatchObject({ code: "INVALID_REQUEST" });
    expect(
      await failure(new AdministrationError("lastAdministrator")),
    ).toMatchObject({
      code: "CONFLICT",
    });
  });

  it("maps taken names and defers other errors", async () => {
    expect(await failure(new EmailTakenError("a@b.c"))).toMatchObject({
      code: "CONFLICT",
    });
    expect(await failure(new UsernameTakenError("a"))).toMatchObject({
      code: "CONFLICT",
    });
    const other = new Error("other");
    expect(await failure(other)).toBe(other);
  });
});
