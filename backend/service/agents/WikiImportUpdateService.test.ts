import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { WikiAccessDeniedError } from "@/backend/error/WikiErrors";

import { WikiImportUpdateService } from "./WikiImportUpdateService";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { WikiImportUpdateDependencies } from "./WikiImportUpdateService";

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  insert: vi.fn(),
  plan: vi.fn(),
  resolveContext: vi.fn(),
  requirePage: vi.fn(),
  readUpdate: vi.fn(),
  updateSource: vi.fn(),
  packageOf: vi.fn(),
  recordEvent: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agents/AgentImportRepository", () => ({
  AgentImportRepository: class {},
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
vi.mock("@/backend/service/events/PagesEventPublisher", () => ({
  recordPagesEvent: mocks.recordEvent,
}));
vi.mock("./WikiImportPlanner", () => ({
  WikiImportPlanner: class {
    public plan = mocks.plan;
  },
}));
vi.mock("./WikiImportContext", () => ({
  resolveWikiImportContext: mocks.resolveContext,
  requireWikiImportPage: mocks.requirePage,
}));
vi.mock("./WikiImportUpdateReader", () => ({
  readWikiImportUpdate: mocks.readUpdate,
}));
vi.mock("./WikiImportUpdateSource", () => ({
  updateWikiImportSource: mocks.updateSource,
}));
vi.mock("./WikiImportPackage", () => ({ wikiImportPackage: mocks.packageOf }));

const IDENTITY: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: [],
};
const INPUT = {
  projectId: "p1",
  parentId: null,
  operationId: "op",
  fingerprint: "fp",
  manifest: { version: "1", index: [], files: [] },
  updates: [
    { sourceKey: "a.md", expectedRevision: 1, overwrite: false },
    { sourceKey: "b.md", expectedRevision: 1, overwrite: false },
    { sourceKey: "c.md", expectedRevision: 1, overwrite: false },
    { sourceKey: "d.md", expectedRevision: 1, overwrite: false },
  ],
};

function item(
  sourceKey: string,
  action: string,
  pageId: string | null,
): unknown {
  return { sourceKey, action, pageId };
}

function verify(userId = "u1"): () => Promise<AgentIdentity> {
  return () => Promise.resolve({ ...IDENTITY, userId });
}

function build(): WikiImportUpdateService {
  const database = {
    transaction: (run: (transaction: unknown) => Promise<unknown>) => run({}),
  };
  return new WikiImportUpdateService({
    database,
    events: { publish: mocks.publish },
  } as unknown as WikiImportUpdateDependencies);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.readUpdate.mockReturnValue(INPUT);
  mocks.resolveContext.mockResolvedValue({
    actor: { id: "u1" },
    wiki: {},
    access: {},
    viewer: { canWrite: true },
  });
  mocks.find.mockResolvedValue(null);
  mocks.plan.mockResolvedValue({ result: { fingerprint: "fp" } });
  mocks.packageOf.mockReturnValue([
    { sourceKey: "a.md" },
    { sourceKey: "b.md" },
    { sourceKey: "c.md" },
    { sourceKey: "d.md" },
    { sourceKey: "ignored.md" },
  ]);
  mocks.updateSource.mockImplementation(
    (scope: unknown, source: { sourceKey: string }) =>
      Promise.resolve(
        {
          "a.md": item("a.md", "updated", "pg1"),
          "b.md": item("b.md", "skipped", "pg2"),
          "c.md": item("c.md", "updated", null),
          "d.md": item("d.md", "skipped", null),
        }[source.sourceKey],
      ),
  );
});

describe("WikiImportUpdateService.update", () => {
  it("updates the requested sources and publishes the changed pages", async () => {
    const response = await build().update(IDENTITY, {}, verify());

    expect(mocks.updateSource).toHaveBeenCalledTimes(4);
    expect(mocks.recordEvent).toHaveBeenCalledWith(expect.anything(), {
      type: "wiki.page.updated",
      id: "pg1",
    });
    expect(mocks.publish).toHaveBeenCalledWith({
      type: "wiki.page.updated",
      id: "pg1",
    });
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(mocks.insert).toHaveBeenCalledWith(
      "u1",
      "op",
      expect.objectContaining({ operation: "wiki.import.update" }),
    );
    expect(response).toMatchObject({
      apiVersion: "1",
      result: {
        status: "complete",
        counts: { updated: 2, skipped: 2, conflict: 0, failed: 0 },
      },
    });
  });

  it("reports a partial result with conflicts or failures", async () => {
    mocks.updateSource.mockResolvedValueOnce(item("a.md", "conflict", null));
    mocks.updateSource.mockResolvedValueOnce(item("b.md", "failed", null));

    const response = await build().update(IDENTITY, {}, verify());

    expect(response.result).toMatchObject({ status: "partial" });
  });

  it("reports a partial result for failures alone", async () => {
    mocks.packageOf.mockReturnValue([{ sourceKey: "a.md" }]);
    mocks.updateSource.mockResolvedValue(item("a.md", "failed", null));

    const response = await build().update(IDENTITY, {}, verify());

    expect(response.result).toMatchObject({ status: "partial" });
  });

  it("rejects a credential of another user", async () => {
    await expect(
      build().update(IDENTITY, {}, verify("other")),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("rejects a viewer without write permission", async () => {
    mocks.resolveContext.mockResolvedValue({ viewer: { canWrite: false } });

    await expect(build().update(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("WikiImportUpdateService.update rejections", () => {
  it("rejects a plan without fingerprint or with a different one", async () => {
    mocks.plan.mockResolvedValue({ result: { errors: [] } });
    await expect(build().update(IDENTITY, {}, verify())).rejects.toThrow(
      "Import plan unavailable.",
    );

    mocks.plan.mockResolvedValue({ result: { fingerprint: "other" } });
    await expect(build().update(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("WikiImportUpdateService.update replay", () => {
  describe("a repeated operation", () => {
    function previous(overrides: Record<string, unknown> = {}): unknown {
      return {
        operation: "wiki.import.update",
        fingerprint: undefined,
        resultJson: JSON.stringify({
          status: "complete",
          counts: {},
          items: [{ pageId: "pg1" }, { pageId: null }],
        }),
        ...overrides,
      };
    }

    async function hash(): Promise<string> {
      mocks.find.mockResolvedValueOnce(null);
      await build().update(IDENTITY, {}, verify());
      const stored = mocks.insert.mock.calls[0]?.[2] as { fingerprint: string };
      mocks.insert.mockReset();
      return stored.fingerprint;
    }

    it("returns the stored result without writing or publishing", async () => {
      const fingerprint = await hash();
      mocks.publish.mockReset();
      mocks.find.mockResolvedValue(previous({ fingerprint }));

      const response = await build().update(IDENTITY, {}, verify());

      expect(response.result).toMatchObject({ status: "complete" });
      expect(mocks.requirePage).toHaveBeenCalledTimes(1);
      expect(mocks.updateSource).toHaveBeenCalledTimes(4);
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(mocks.insert).not.toHaveBeenCalled();
    });

    it.each([
      ["another operation", { operation: "other" }],
      ["another fingerprint", { fingerprint: "x" }],
    ])("conflicts with %s", async (name, overrides) => {
      const fingerprint = await hash();
      mocks.find.mockResolvedValue(previous({ fingerprint, ...overrides }));

      await expect(
        build().update(IDENTITY, {}, verify()),
      ).rejects.toMatchObject({
        code: "CONFLICT",
      });
    });
  });

  it("translates anticipated errors and rethrows the others", async () => {
    mocks.resolveContext.mockRejectedValue(new WikiAccessDeniedError());
    await expect(build().update(IDENTITY, {}, verify())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    const authentication = new McpAuthorizationError("invalid_token", 401);
    mocks.resolveContext.mockRejectedValue(authentication);
    await expect(build().update(IDENTITY, {}, verify())).rejects.toBe(
      authentication,
    );

    const failure = new Error("db");
    mocks.resolveContext.mockRejectedValue(failure);
    await expect(build().update(IDENTITY, {}, verify())).rejects.toBe(failure);

    const operation = new AgentOperationError("NOT_FOUND");
    mocks.resolveContext.mockRejectedValue(operation);
    await expect(build().update(IDENTITY, {}, verify())).rejects.toBe(
      operation,
    );
  });
});
