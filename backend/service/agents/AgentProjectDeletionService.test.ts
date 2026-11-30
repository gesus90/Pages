import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectAccessDeniedError,
  ProjectManagementDeniedError,
  ProjectNotFoundError,
  ProjectRunsActiveError,
} from "@/backend/error/ProjectErrors";
import { finishProjectDeletion } from "@/backend/service/project/ProjectDeletionService";

import { AgentProjectDeletionService } from "./AgentProjectDeletionService";

function loose(value: unknown): never {
  return value as never;
}

const mocks = vi.hoisted(() => ({
  describe: vi.fn(),
  authorize: vi.fn(),
  remove: vi.fn(),
  find: vi.fn(),
  insertKey: vi.fn(),
  insertActivity: vi.fn(),
  requireAdministrator: vi.fn(),
  translateTicket: vi.fn(),
}));

vi.mock("@/backend/cache/ServerCache", () => ({
  ServerCache: { disabled: () => "disabled-cache" },
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock(
  "@/backend/database/repositories/AdministrationActivityRepository",
  () => ({
    AdministrationActivityRepository: class {
      public insert = mocks.insertActivity;
    },
  }),
);
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = mocks.find;
      public insert = mocks.insertKey;
    },
  }),
);
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/service/project/ProjectDeletionService", () => ({
  finishProjectDeletion: vi.fn(),
  ProjectDeletionService: class {
    public describe = mocks.describe;
    public authorize = mocks.authorize;
    public delete = mocks.remove;
  },
}));
vi.mock("./AgentAdministratorAccess", () => ({
  requireAgentAdministratorActor: mocks.requireAdministrator,
}));
vi.mock("./AgentProjectDeletionResult", () => ({
  projectDeletionResult: () => ({ deleted: true }),
  readStoredProjectDeletion: (json: string) => JSON.parse(json),
}));
vi.mock("./AgentTicketErrors", () => ({
  translateAgentTicketError: mocks.translateTicket,
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: (transaction: unknown) => transaction,
}));

const identity = loose({ userId: "admin" });

interface Built {
  readonly service: AgentProjectDeletionService;
  readonly database: { readonly transaction: ReturnType<typeof vi.fn> };
  readonly effects: object | null;
}

function build(effects: object | null = { stopRuns: vi.fn() }): Built {
  const database = {
    transaction: vi.fn(async (work: (tx: object) => unknown) => work({})),
  };
  const service = new AgentProjectDeletionService({
    database: loose(database),
    cache: "cache" as never,
    effects: effects as never,
  });
  return { service, database, effects };
}

const deleteInput = { operationId: "op", projectId: "p1" };

function createFingerprint(projectId: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ channel: "mcp", projectId }))
    .digest("hex");
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireAdministrator.mockResolvedValue({ actor: { id: "admin" } });
  mocks.find.mockResolvedValue(null);
  mocks.remove.mockResolvedValue({ files: "files" });
  mocks.translateTicket.mockImplementation((error: unknown) => error);
});
describe("AgentProjectDeletionService (1)", () => {
  it("ignores other operations", async () => {
    expect(await build().service.handle(identity, "other", {})).toBeNull();
  });

  it("describes the deletion scope", async () => {
    mocks.describe.mockResolvedValue({ scope: { tickets: 3 } });
    expect(
      await build().service.handle(identity, "admin.projects.deletionScope", {
        projectId: "p1",
      }),
    ).toEqual({ apiVersion: "1", result: { tickets: 3 } });
    await expect(
      build().service.handle(identity, "admin.projects.deletionScope", null),
    ).rejects.toBeDefined();
  });

  it("deletes a project, records it and finishes the files", async () => {
    const { service, effects } = build();
    const response = await service.handle(
      identity,
      "admin.projects.delete",
      deleteInput,
    );
    expect(response).toEqual({ apiVersion: "1", result: { deleted: true } });
    expect(effects).toHaveProperty("stopRuns");
    expect(mocks.insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "admin.projects.delete" }),
    );
    expect(mocks.insertKey).toHaveBeenCalledTimes(1);
    expect(finishProjectDeletion).toHaveBeenCalledWith(
      "cache",
      effects,
      "p1",
      "files",
    );
  });

  it("deletes without effects and skips the file step when none remain", async () => {
    mocks.remove.mockResolvedValue({ files: null });
    await build(null).service.handle(
      identity,
      "admin.projects.delete",
      deleteInput,
    );
    expect(finishProjectDeletion).not.toHaveBeenCalled();
  });

  it("replays an earlier call with the same operation ID", async () => {
    mocks.find.mockResolvedValue({
      operation: "admin.projects.delete",
      fingerprint: createFingerprint("p1"),
      resultJson: JSON.stringify({ replayed: true }),
    });
    const response = await build().service.handle(
      identity,
      "admin.projects.delete",
      deleteInput,
    );
    expect(response).toEqual({ apiVersion: "1", result: { replayed: true } });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("returns the stored result when a parallel call committed meanwhile", async () => {
    mocks.find.mockResolvedValueOnce(null).mockResolvedValueOnce({
      operation: "admin.projects.delete",
      fingerprint: createFingerprint("p1"),
      resultJson: JSON.stringify({ parallel: true }),
    });
    const response = await build().service.handle(
      identity,
      "admin.projects.delete",
      deleteInput,
    );
    expect(response).toEqual({ apiVersion: "1", result: { parallel: true } });
    expect(finishProjectDeletion).not.toHaveBeenCalled();
  });

  it("refuses an operation ID used for another operation or project", async () => {
    mocks.find.mockResolvedValue({
      operation: "other",
      fingerprint: "x",
      resultJson: "{}",
    });
    await expect(
      build().service.handle(identity, "admin.projects.delete", deleteInput),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    mocks.find.mockResolvedValue({
      operation: "admin.projects.delete",
      fingerprint: "other-project",
      resultJson: "{}",
    });
    await expect(
      build().service.handle(identity, "admin.projects.delete", deleteInput),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("AgentProjectDeletionService (2)", () => {
  it("translates domain errors", async () => {
    const cases: [Error, string][] = [
      [new ProjectManagementDeniedError(), "FORBIDDEN"],
      [new ProjectNotFoundError(), "NOT_FOUND"],
      [new ProjectAccessDeniedError(), "NOT_FOUND"],
      [new ProjectRunsActiveError(), "CONFLICT"],
    ];
    for (const [error, code] of cases) {
      mocks.authorize.mockRejectedValueOnce(error);
      await expect(
        build().service.handle(identity, "admin.projects.delete", deleteInput),
      ).rejects.toMatchObject({ code });
    }
    const unknown = new Error("boom");
    mocks.authorize.mockRejectedValueOnce(unknown);
    await expect(
      build().service.handle(identity, "admin.projects.delete", deleteInput),
    ).rejects.toBe(unknown);
  });

  it("accepts the confirmation parameter and refuses unknown ones", async () => {
    await expect(
      build().service.handle(identity, "admin.projects.delete", {
        ...deleteInput,
        confirmation: "yes",
      }),
    ).resolves.toBeDefined();
    await expect(
      build().service.handle(identity, "admin.projects.delete", {
        ...deleteInput,
        surprise: true,
      }),
    ).rejects.toBeDefined();
    await expect(
      build().service.handle(identity, "admin.projects.delete", undefined),
    ).rejects.toBeDefined();
  });
});
