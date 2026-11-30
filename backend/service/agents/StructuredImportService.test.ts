import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { WikiPageNotFoundError } from "@/backend/error/WikiErrors";
import { WIKI_SCOPE } from "@/definition/Wiki";

import { previewStructuredImport } from "./StructuredImportPreview";
import { StructuredImportService } from "./StructuredImportService";
import { buildStructuredWiki } from "./StructuredImportWiki";
import { wikiImportPackage } from "./WikiImportPackage";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { StructuredImportDependencies } from "./StructuredImportService";

const mocks = vi.hoisted(() => ({
  operations: { find: vi.fn(), insert: vi.fn() },
  imports: {
    findRun: vi.fn(),
    insertRun: vi.fn(),
    listStoredItems: vi.fn(),
    finishRun: vi.fn(),
  },
  getById: vi.fn(),
  requirePage: vi.fn(),
  stepApply: vi.fn(),
  wikiApply: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public readonly find = mocks.operations.find;
      public readonly insert = mocks.operations.insert;
    },
  }),
);
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public readonly require = mocks.requirePage;
  },
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: vi.fn((transaction: unknown) => transaction),
}));
vi.mock("./StructuredImportEnvironment", () => ({
  createStructuredImportEnvironment: vi.fn(async () => ({
    actor: { id: "u1" },
    wiki: {},
    access: {},
    viewer: { scope: "scope" },
    tasks: { tasks: { getById: mocks.getById } },
    imports: mocks.imports,
  })),
}));
vi.mock("./StructuredImportManifestReader", () => ({
  canonicalStructuredManifest: vi.fn((manifest: unknown) => manifest),
  readStructuredImportApply: vi.fn((request: unknown) => request),
  readStructuredImportPlan: vi.fn((request: unknown) => request),
}));
vi.mock("./StructuredImportPreview", () => ({
  previewStructuredImport: vi.fn(),
}));
vi.mock("./StructuredImportStepService", () => ({
  StructuredImportStepService: class {
    public readonly apply = mocks.stepApply;
  },
}));
vi.mock("./StructuredImportWiki", () => ({
  buildStructuredWiki: vi.fn(),
  readStructuredAssetMap: vi.fn(() => ({ assets: new Map(), errors: [] })),
  structuredWikiApplyInput: vi.fn(() => ({ input: true })),
}));
vi.mock("./StructuredImportPlanner", () => ({
  planStructuredImport: vi.fn(() => ({
    steps: ["s1", "s2"],
    sources: {
      projects: new Map([["p", { key: "p", projectId: "pid" }]]),
    },
  })),
}));
vi.mock("./WikiImportContext", () => ({
  readWikiImportParents: vi.fn(async () => ["parent"]),
}));
vi.mock("./WikiImportPackage", () => ({ wikiImportPackage: vi.fn(() => []) }));
vi.mock("./WikiImportSourceService", async (importOriginal) => {
  const original: Record<string, unknown> = await importOriginal();
  return {
    ...original,
    WikiImportSourceService: class {
      public readonly apply = mocks.wikiApply;
    },
  };
});

const identity: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: ["write"],
};
const verify = vi.fn(async () => identity);
const transaction = {};
const service = new StructuredImportService({
  creation: {
    database: {
      transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work(transaction),
      ),
    },
  },
  planning: { tickets: {}, milestones: {}, announcer: {} },
} as unknown as StructuredImportDependencies);

function manifestOf(wikiProject: string | null = null): object {
  return {
    version: "1",
    sources: [
      { kind: "project", key: "p", projectId: "pid" },
      { kind: "ticket", key: "t" },
    ],
    links: [],
    assets: [],
    wiki:
      wikiProject === null ? null : { project: wikiProject, parentId: null },
  };
}

function requestOf(wikiProject: string | null = null): object {
  return {
    operationId: "op",
    fingerprint: "fp",
    manifest: manifestOf(wikiProject),
  };
}

function previewOf(overrides: Record<string, unknown> = {}): never {
  const preview: unknown = {
    plan: { errors: [], fingerprint: "fp" },
    projectIds: new Map([["p", "pid"]]),
    wiki: null,
    ...overrides,
  };
  return preview as never;
}

function runOf(status = "running", snapshot: unknown = { wiki: null }): object {
  return {
    id: "run1",
    userId: "u1",
    projectId: "pid",
    status,
    snapshotJson: JSON.stringify(snapshot),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stepApply.mockReset();
  mocks.requirePage.mockReset();
  verify.mockResolvedValue(identity);
  mocks.operations.find.mockResolvedValue(null);
  mocks.imports.listStoredItems.mockResolvedValue([]);
  mocks.imports.finishRun.mockResolvedValue({ conflict: 0, failed: 0 });
  vi.mocked(previewStructuredImport).mockResolvedValue(previewOf());
});

describe("plan", () => {
  it("returns the plan of the preview", async () => {
    vi.mocked(previewStructuredImport).mockResolvedValue(
      previewOf({ plan: { marker: 1 } }),
    );
    expect(await service.plan(identity, {})).toEqual({
      apiVersion: "1",
      result: { marker: 1 },
    });
  });

  it("refuses a response that is too large", async () => {
    vi.mocked(previewStructuredImport).mockResolvedValue(
      previewOf({ plan: { text: "x".repeat(1_048_576) } }),
    );
    await expect(service.plan(identity, {})).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  it("translates failures", async () => {
    vi.mocked(previewStructuredImport).mockRejectedValue(new Error("boom"));
    await expect(service.plan(identity, {})).rejects.toThrow("boom");
  });
});

describe("apply of a new run", () => {
  it("applies the steps and reports a complete run", async () => {
    mocks.imports.listStoredItems.mockResolvedValue([
      { kind: "ticket", targetId: "t1" },
      { kind: "milestone", targetId: "m1" },
      { kind: "ticket", targetId: null },
    ]);
    const response = await service.apply(identity, requestOf(), verify);
    expect(mocks.stepApply).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ userId: "u1" }),
      "s2",
      1,
      verify,
    );
    expect(mocks.getById).toHaveBeenCalledWith({ id: "u1" }, "t1");
    expect(mocks.getById).toHaveBeenCalledTimes(1);
    expect(mocks.imports.insertRun).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "pid", status: "running" }),
    );
    expect(mocks.operations.insert).toHaveBeenCalled();
    expect(response.result).toMatchObject({ status: "complete" });
  });

  it("reports partial runs", async () => {
    mocks.imports.finishRun.mockResolvedValue({ conflict: 1, failed: 0 });
    expect(await service.apply(identity, requestOf(), verify)).toMatchObject({
      result: { status: "partial" },
    });
    mocks.imports.finishRun.mockResolvedValue({ conflict: 0, failed: 1 });
    expect(await service.apply(identity, requestOf(), verify)).toMatchObject({
      result: { status: "partial" },
    });
  });

  it("uses an empty project ID without projects", async () => {
    vi.mocked(previewStructuredImport).mockResolvedValue(
      previewOf({ projectIds: new Map() }),
    );
    await service.apply(identity, requestOf(), verify);
    expect(mocks.imports.insertRun).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "" }),
    );
  });

  it("refuses plans with errors by their strongest code", async () => {
    const cases = [
      [["NOT_FOUND", "FORBIDDEN"], "FORBIDDEN"],
      [["INVALID_REQUEST", "NOT_FOUND"], "NOT_FOUND"],
      [["INVALID_REQUEST"], "INVALID_REQUEST"],
    ] as const;
    for (const [codes, expected] of cases) {
      vi.mocked(previewStructuredImport).mockResolvedValue(
        previewOf({
          plan: { errors: codes.map((code) => ({ code })), fingerprint: "fp" },
        }),
      );
      await expect(
        service.apply(identity, requestOf(), verify),
      ).rejects.toMatchObject({ code: expected });
    }
  });

  it("refuses a stale fingerprint", async () => {
    vi.mocked(previewStructuredImport).mockResolvedValue(
      previewOf({ plan: { errors: [], fingerprint: "other" } }),
    );
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses a changed credential", async () => {
    verify.mockResolvedValue({ ...identity, userId: "other" });
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses a response that is too large", async () => {
    mocks.imports.listStoredItems.mockResolvedValue([
      { kind: "milestone", targetId: null, link: "x".repeat(1_048_576) },
    ]);
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("apply of a known operation", () => {
  async function previous(
    fingerprintMatches: boolean,
    operation: string,
  ): Promise<void> {
    // Learn the fingerprint of the request from a first call.
    mocks.operations.find.mockResolvedValue(null);
    await service.apply(identity, requestOf(), verify);
    const stored = mocks.operations.insert.mock.calls[0]?.[2] as {
      fingerprint: string;
      resultJson: string;
    };
    mocks.operations.find.mockResolvedValue({
      operation,
      fingerprint: fingerprintMatches ? stored.fingerprint : "other",
      resultJson: stored.resultJson,
    });
    vi.clearAllMocks();
    verify.mockResolvedValue(identity);
    mocks.imports.listStoredItems.mockResolvedValue([]);
    mocks.imports.finishRun.mockResolvedValue({ conflict: 0, failed: 0 });
  }

  it("rejects a different manifest or operation", async () => {
    await previous(false, "import.structured.apply");
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await previous(true, "other.operation");
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("resumes a running run", async () => {
    await previous(true, "import.structured.apply");
    mocks.imports.findRun.mockResolvedValue(runOf("running"));
    await service.apply(identity, requestOf(), verify);
    expect(mocks.stepApply).toHaveBeenCalledTimes(2);
    expect(previewStructuredImport).not.toHaveBeenCalled();
  });

  it("only reports a finished run", async () => {
    await previous(true, "import.structured.apply");
    mocks.imports.findRun.mockResolvedValue(runOf("complete"));
    await service.apply(identity, requestOf(), verify);
    expect(mocks.stepApply).not.toHaveBeenCalled();
  });

  it("fails when the run is gone", async () => {
    await previous(true, "import.structured.apply");
    mocks.imports.findRun.mockResolvedValue(null);
    await expect(service.apply(identity, requestOf(), verify)).rejects.toThrow(
      "Import run unavailable.",
    );
  });
});

describe("apply error mapping", () => {
  it("maps anticipated failures to codes", async () => {
    mocks.stepApply.mockRejectedValue(new WikiPageNotFoundError());
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps authorization failures and unknown errors", async () => {
    mocks.stepApply.mockRejectedValue(
      new McpAuthorizationError("invalid_token", 401),
    );
    await expect(
      service.apply(identity, requestOf(), verify),
    ).rejects.toBeInstanceOf(McpAuthorizationError);
    mocks.stepApply.mockRejectedValue(new Error("boom"));
    await expect(service.apply(identity, requestOf(), verify)).rejects.toThrow(
      "boom",
    );
  });
});

describe("apply of wiki pages", () => {
  const wikiPlan = {
    package: { projectId: "pid", request: { parentId: "parent" } },
    plan: { fingerprint: "wfp" },
  };

  beforeEach(() => {
    vi.mocked(previewStructuredImport).mockResolvedValue(
      previewOf({ wiki: wikiPlan }),
    );
  });

  it("applies the pages after the steps", async () => {
    vi.mocked(buildStructuredWiki).mockReturnValue(wikiPlan.package as never);
    vi.mocked(wikiImportPackage).mockReturnValue([
      { ordinal: 0 },
      { ordinal: 1 },
    ] as never);
    await service.apply(identity, requestOf("p"), verify);
    expect(mocks.wikiApply).toHaveBeenCalledTimes(2);
    expect(mocks.wikiApply.mock.calls[1]?.[1]).toMatchObject({ ordinal: 3 });
    expect(mocks.wikiApply.mock.calls[0]?.[0]).toMatchObject({
      projectId: "pid",
      snapshot: { parents: ["parent"] },
    });
  });

  it("stops without a wiki package", async () => {
    vi.mocked(buildStructuredWiki).mockReturnValue(null);
    await service.apply(identity, requestOf("p"), verify);
    expect(mocks.wikiApply).not.toHaveBeenCalled();
  });
});

describe("visibility of targets", () => {
  function page(overrides: Record<string, unknown> = {}): object {
    return { projectId: "pid", scope: WIKI_SCOPE.PROJECT, ...overrides };
  }

  async function finishWith(wikiProject: string | null): Promise<unknown> {
    mocks.imports.findRun.mockResolvedValue(runOf("complete"));
    mocks.imports.listStoredItems.mockResolvedValue([
      { kind: "wiki", targetId: "w1" },
    ]);
    return service.apply(identity, requestOf(wikiProject), verify);
  }

  it("accepts a visible page of the project", async () => {
    mocks.requirePage.mockResolvedValue(page());
    expect(await finishWith("p")).toMatchObject({
      result: { status: "complete" },
    });
    expect(mocks.requirePage).toHaveBeenCalledWith("scope", "w1");
  });

  it("hides pages of other projects, scopes and a missing wiki target", async () => {
    mocks.requirePage.mockResolvedValue(page({ projectId: "other" }));
    await expect(finishWith("p")).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.requirePage.mockResolvedValue(page({ scope: WIKI_SCOPE.INSTANCE }));
    await expect(finishWith("p")).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.requirePage.mockResolvedValue(page());
    await expect(finishWith(null)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("maps a missing page and passes on other failures", async () => {
    mocks.requirePage.mockRejectedValue(new WikiPageNotFoundError());
    await expect(finishWith("p")).rejects.toBeInstanceOf(AgentOperationError);
    mocks.requirePage.mockRejectedValue(new Error("boom"));
    await expect(finishWith("p")).rejects.toThrow("boom");
  });
});
