import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentWikiCreateTransaction } from "./AgentWikiCreateTransaction";

import type { AgentWikiCreateDependencies } from "./AgentWikiCreateService";
import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type { AgentWikiCreateInput } from "@/definition/PagesAgentWrites";
import type { User } from "@/definition/User";

const h = vi.hoisted(() => ({
  resolve: vi.fn(),
  require: vi.fn(),
  findOperation: vi.fn(),
  insertOperation: vi.fn<AgentOperationKeyRepository["insert"]>(),
  findAsset: vi.fn(),
  linkAsset: vi.fn(),
  insertAttachment: vi.fn(),
  create: vi.fn(),
  record: vi.fn(),
}));

vi.mock("./AgentTransactionScope", () => ({ agentTransactionScope: vi.fn() }));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: h.resolve }),
}));
vi.mock("@/backend/service/events/PagesEventPublisher", () => ({
  recordPagesEvent: h.record,
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public attachments = { insert: h.insertAttachment };
  },
}));
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = h.findOperation;
      public insert = h.insertOperation;
    },
  }),
);
vi.mock("@/backend/database/repositories/agents/AgentAssetRepository", () => ({
  AgentAssetRepository: class {
    public find = h.findAsset;
    public link = h.linkAsset;
  },
}));
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public require = h.require;
  },
}));
vi.mock("@/backend/service/wiki/WikiPageService", () => ({
  WikiPageService: class {
    public create = h.create;
  },
}));

const actor = { id: "u1" } as unknown as User;
const transaction = {} as unknown as DatabaseTransaction;
const publish = vi.fn();
const copyTo = vi.fn();
const remove = vi.fn(async () => {});

function build(channel?: "chat"): AgentWikiCreateTransaction {
  return new AgentWikiCreateTransaction({
    staging: { copyTo },
    wikiFiles: { remove },
    events: { publish },
    channel,
  } as unknown as AgentWikiCreateDependencies);
}

function input(
  overrides: Partial<AgentWikiCreateInput> = {},
): AgentWikiCreateInput {
  return {
    operationId: "op",
    projectId: "pr",
    parentId: null,
    title: "T",
    content: "C",
    icon: null,
    assetIds: [],
    ...overrides,
  };
}

function asset(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "a1",
    userId: "u1",
    status: "staged",
    expiresAt: Date.now() + 100_000,
    storageName: "s1",
    ...overrides,
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

beforeEach(() => {
  vi.resetAllMocks();
  h.resolve.mockResolvedValue({
    canWrite: true,
    scope: { projectIds: ["pr"] },
  });
  h.findOperation.mockResolvedValue(null);
  h.create.mockResolvedValue({ id: "pg" });
  h.insertAttachment.mockResolvedValue({ id: "att" });
  copyTo.mockResolvedValue("copied");
});

describe("AgentWikiCreateTransaction.create", () => {
  it("rejects accounts without write right and invisible projects", async () => {
    h.resolve.mockResolvedValueOnce({
      canWrite: false,
      scope: { projectIds: [] },
    });
    expect(
      await failure(build().create(actor, input(), transaction)),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await failure(
        build().create(actor, input({ projectId: "x" }), transaction),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  it("creates a page without parent, assets or project", async () => {
    const created = await build("chat").create(
      actor,
      input({ projectId: null }),
      transaction,
    );
    expect(created).toEqual({ pageId: "pg", link: "/wiki/pg", assets: [] });
    expect(h.create.mock.calls[0]?.[1]).toMatchObject({ scope: "project" });
    expect(h.record).toHaveBeenCalledWith(transaction, {
      type: "wiki.page.created",
      id: "pg",
    });
  });

  it("checks the parent", async () => {
    h.require.mockResolvedValueOnce({ projectId: "pr", scope: "project" });
    await build().create(actor, input({ parentId: "par" }), transaction);
    h.require.mockResolvedValueOnce({ projectId: "other", scope: "project" });
    expect(
      await failure(
        build().create(
          actor,
          input({ parentId: "par", operationId: "o2" }),
          transaction,
        ),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    h.require.mockResolvedValueOnce({ projectId: "pr", scope: "private" });
    expect(
      await failure(
        build().create(
          actor,
          input({ parentId: "par", operationId: "o3" }),
          transaction,
        ),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    h.require.mockResolvedValueOnce({ projectId: "pr", scope: "private" });
    await build().create(
      actor,
      input({ parentId: "par", scope: "private" }),
      transaction,
    );
  });
});

describe("AgentWikiCreateTransaction.create assets", () => {
  it("links owned assets and publishes after commit", async () => {
    h.findAsset.mockResolvedValue(asset());
    const transactionBuilder = build();
    const created = await transactionBuilder.create(
      actor,
      input({ assetIds: ["a1"] }),
      transaction,
    );
    expect(created.assets).toEqual([
      { assetId: "a1", attachmentId: "att", link: "/agent-assets/a1" },
    ]);
    expect(h.linkAsset).toHaveBeenCalledWith("a1", "pg", "att");
    transactionBuilder.publish();
    expect(publish).toHaveBeenCalledWith({
      type: "wiki.page.created",
      id: "pg",
    });
    expect(publish).toHaveBeenCalledWith({ type: "asset.linked", id: "a1" });
    await transactionBuilder.rollback();
    expect(remove).toHaveBeenCalledWith(["copied"]);
  });

  it("rejects missing, foreign, used and expired assets", async () => {
    for (const found of [
      null,
      asset({ userId: "other" }),
      asset({ status: "linked" }),
      asset({ expiresAt: 0 }),
    ]) {
      h.findAsset.mockResolvedValueOnce(found);
      expect(
        await failure(
          build().create(actor, input({ assetIds: ["a1"] }), transaction),
        ),
      ).toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("replays a matching stored creation", async () => {
    const builder = build();
    h.findAsset.mockResolvedValue(asset());
    await builder.create(actor, input(), transaction);
    const [, , stored] = h.insertOperation.mock.calls[0] ?? [];
    h.findOperation.mockResolvedValue({
      operation: "wiki.page.create",
      fingerprint: stored?.fingerprint,
      resultJson: stored?.resultJson,
    });
    h.create.mockClear();
    const replay = build();
    expect(await replay.create(actor, input(), transaction)).toMatchObject({
      pageId: "pg",
    });
    expect(h.create).not.toHaveBeenCalled();
    replay.publish();
    expect(publish).not.toHaveBeenCalled();
  });

  it("conflicts on a different operation or input", async () => {
    h.findOperation.mockResolvedValue({
      operation: "other",
      fingerprint: "x",
      resultJson: "{}",
    });
    expect(
      await failure(build().create(actor, input(), transaction)),
    ).toMatchObject({ code: "CONFLICT" });
    h.findOperation.mockResolvedValue({
      operation: "wiki.page.create",
      fingerprint: "x",
      resultJson: "{}",
    });
    expect(
      await failure(build().create(actor, input(), transaction)),
    ).toMatchObject({ code: "CONFLICT" });
  });
});

describe("AgentWikiCreateTransaction.publish", () => {
  it("publishes nothing before a creation", () => {
    build().publish();
    expect(publish).not.toHaveBeenCalled();
  });
});
