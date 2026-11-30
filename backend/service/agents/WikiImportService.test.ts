import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { WikiAccessDeniedError } from "@/backend/error/WikiErrors";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { WikiImportService } from "./WikiImportService";

import type * as SourceModule from "./WikiImportSourceService";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentWikiCreateDependencies } from "./AgentWikiCreateService";

type WikiImportSourceModule = typeof SourceModule;

const mocks = vi.hoisted(() => ({
  findRun: vi.fn(),
  insertRun: vi.fn(),
  listItems: vi.fn(),
  finishRun: vi.fn(),
  find: vi.fn(),
  insert: vi.fn(),
  plan: vi.fn(),
  applySource: vi.fn(),
  resolveContext: vi.fn(),
  readParents: vi.fn(),
  requirePage: vi.fn(),
  readApply: vi.fn(),
  packageOf: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agents/AgentImportRepository", () => ({
  AgentImportRepository: class {
    public findRun = mocks.findRun;
    public insertRun = mocks.insertRun;
    public listItems = mocks.listItems;
    public finishRun = mocks.finishRun;
  },
}));
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = mocks.find;
      public insert = mocks.insert;
    },
  }),
);
vi.mock("./WikiImportPlanner", () => ({
  WikiImportPlanner: class {
    public plan = mocks.plan;
  },
}));
vi.mock("./WikiImportApplyReader", () => ({
  readWikiImportApply: mocks.readApply,
}));
vi.mock("./WikiImportContext", () => ({
  resolveWikiImportContext: mocks.resolveContext,
  readWikiImportParents: mocks.readParents,
  requireWikiImportPage: mocks.requirePage,
}));
vi.mock("./WikiImportPackage", () => ({
  wikiImportOperationFingerprint: () => "hash",
  wikiImportPackage: mocks.packageOf,
}));
vi.mock("./WikiImportSourceService", async (importOriginal) => {
  const original = await importOriginal<WikiImportSourceModule>();
  return {
    wikiImportErrorCode: original.wikiImportErrorCode,
    WikiImportSourceService: class {
      public apply = mocks.applySource;
    },
  };
});

const IDENTITY: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: [],
};
const INPUT = {
  operationId: "op",
  projectId: "p1",
  parentId: null,
  fingerprint: "fp",
};
const SNAPSHOT = { plan: { fingerprint: "fp" }, parents: [] };

function verify(userId = "u1"): () => Promise<AgentIdentity> {
  return () => Promise.resolve({ ...IDENTITY, userId });
}

function build(): WikiImportService {
  const database = {
    transaction: (run: (transaction: unknown) => Promise<unknown>) => run({}),
  };
  return new WikiImportService({
    database,
  } as unknown as AgentWikiCreateDependencies);
}

function stored(status = "running"): unknown {
  return {
    id: "run1",
    userId: "u1",
    projectId: "p1",
    status,
    snapshotJson: JSON.stringify(SNAPSHOT),
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.readApply.mockReturnValue(INPUT);
  mocks.resolveContext.mockResolvedValue({
    actor: { id: "u1" },
    wiki: {},
    access: {},
    viewer: { canWrite: true },
  });
  mocks.readParents.mockResolvedValue([]);
  mocks.find.mockResolvedValue(null);
  mocks.plan.mockResolvedValue({ result: { fingerprint: "fp" } });
  mocks.packageOf.mockReturnValue([{ sourceKey: "a" }, { sourceKey: "b" }]);
  mocks.listItems.mockResolvedValue([{ pageId: "pg1" }, { pageId: null }]);
  mocks.finishRun.mockResolvedValue({
    created: 2,
    skipped: 0,
    conflict: 0,
    failed: 0,
  });
});

describe("WikiImportService.apply", () => {
  it("accepts a new package, applies its sources and finishes the run", async () => {
    const response = await build().apply(IDENTITY, {}, verify());

    expect(mocks.insertRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: "running", userId: "u1" }),
    );
    expect(mocks.insert).toHaveBeenCalledWith(
      "u1",
      "op",
      expect.objectContaining({
        operation: "wiki.import.apply",
        fingerprint: "hash",
      }),
    );
    expect(mocks.applySource).toHaveBeenCalledTimes(2);
    expect(mocks.requirePage).toHaveBeenCalledTimes(1);
    expect(response.result).toMatchObject({ status: "complete" });
  });

  it("reports a partial result with conflicts or failures", async () => {
    mocks.finishRun.mockResolvedValue({
      created: 1,
      skipped: 0,
      conflict: 1,
      failed: 0,
    });
    const conflicted = await build().apply(IDENTITY, {}, verify());
    mocks.finishRun.mockResolvedValue({
      created: 1,
      skipped: 0,
      conflict: 0,
      failed: 1,
    });
    const failed = await build().apply(IDENTITY, {}, verify());

    expect(conflicted.result).toMatchObject({ status: "partial" });
    expect(failed.result).toMatchObject({ status: "partial" });
  });
});

describe("WikiImportService.apply replay", () => {
  describe("a repeated operation", () => {
    beforeEach(() => {
      mocks.find.mockResolvedValue({
        operation: "wiki.import.apply",
        fingerprint: "hash",
        resultJson: JSON.stringify({ runId: "run1" }),
      });
    });

    it("resumes a running run", async () => {
      mocks.findRun.mockResolvedValue(stored());

      await build().apply(IDENTITY, {}, verify());

      expect(mocks.insertRun).not.toHaveBeenCalled();
      expect(mocks.applySource).toHaveBeenCalledTimes(2);
    });

    it("replays a completed run without processing sources", async () => {
      mocks.findRun.mockResolvedValue(stored("complete"));

      await build().apply(IDENTITY, {}, verify());

      expect(mocks.applySource).not.toHaveBeenCalled();
    });

    it("fails when the run is gone", async () => {
      mocks.findRun.mockResolvedValue(null);

      await expect(build().apply(IDENTITY, {}, verify())).rejects.toThrow(
        "Import run unavailable.",
      );
    });

    it.each([
      ["another operation", { operation: "other", fingerprint: "hash" }],
      [
        "another fingerprint",
        { operation: "wiki.import.apply", fingerprint: "x" },
      ],
    ])("conflicts with %s", async (name, previous) => {
      mocks.find.mockResolvedValue({ ...previous, resultJson: "{}" });

      await expect(build().apply(IDENTITY, {}, verify())).rejects.toMatchObject(
        {
          code: "CONFLICT",
        },
      );
    });
  });

  it("rejects a viewer without write permission", async () => {
    mocks.resolveContext.mockResolvedValue({ viewer: { canWrite: false } });

    await expect(build().apply(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("WikiImportService.apply rejections", () => {
  it("rejects a plan without fingerprint or with a different one", async () => {
    mocks.plan.mockResolvedValue({ result: { errors: [] } });
    await expect(build().apply(IDENTITY, {}, verify())).rejects.toThrow(
      "Import plan unavailable.",
    );

    mocks.plan.mockResolvedValue({ result: { fingerprint: "other" } });
    await expect(build().apply(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("rejects a credential of another user after the sources", async () => {
    await expect(
      build().apply(IDENTITY, {}, verify("other")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects a response above the limit", async () => {
    mocks.listItems.mockResolvedValue([
      { pageId: null, filler: "x".repeat(PAGES_AGENT_LIMITS.responseBytes) },
    ]);

    await expect(build().apply(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  it("translates anticipated errors and rethrows the others", async () => {
    mocks.resolveContext.mockRejectedValue(new WikiAccessDeniedError());
    await expect(build().apply(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    const authentication = new McpAuthorizationError("invalid_token", 401);
    mocks.resolveContext.mockRejectedValue(authentication);
    await expect(build().apply(IDENTITY, {}, verify())).rejects.toBe(
      authentication,
    );

    const failure = new Error("db");
    mocks.resolveContext.mockRejectedValue(failure);
    await expect(build().apply(IDENTITY, {}, verify())).rejects.toBe(failure);

    const operation = new AgentOperationError("NOT_FOUND");
    mocks.resolveContext.mockRejectedValue(operation);
    await expect(build().apply(IDENTITY, {}, verify())).rejects.toBe(operation);
  });
});
