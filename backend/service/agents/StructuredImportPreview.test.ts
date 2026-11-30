import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { previewStructuredImport } from "./StructuredImportPreview";

import type { AgentStructuredImportInput } from "@/definition/AgentStructuredImportManifest";
import type { StructuredImportEnvironment } from "./StructuredImportEnvironment";

const mocks = vi.hoisted(() => ({
  previewSteps: vi.fn(),
  previewWiki: vi.fn(),
  buildStructuredWiki: vi.fn(),
  readStructuredAssetMap: vi.fn(),
  plan: vi.fn(),
}));

vi.mock("./StructuredImportStepPreview", () => ({
  previewSteps: mocks.previewSteps,
}));
vi.mock("./StructuredImportWikiPreview", () => ({
  previewWiki: mocks.previewWiki,
}));
vi.mock("./StructuredImportWiki", () => ({
  buildStructuredWiki: mocks.buildStructuredWiki,
  readStructuredAssetMap: mocks.readStructuredAssetMap,
}));
vi.mock("./WikiImportPlanner", () => ({
  WikiImportPlanner: class {
    public plan = mocks.plan;
  },
}));

const findAsset = vi.fn();
const findIntegration = vi.fn();
const canWriteProject = vi.fn();
const hasCapability = vi.fn();

const environment = {
  actor: { id: "u1" },
  viewer: { scope: { projectIds: ["id"] } },
  tasks: {
    projects: { canWriteProject },
    permissions: { hasCapability },
  },
  assets: { find: findAsset },
  projects: { findIntegration },
  wiki: {},
  access: {},
} as unknown as StructuredImportEnvironment;

function input(
  extra: Partial<AgentStructuredImportInput["manifest"]> = {},
): AgentStructuredImportInput {
  return {
    manifest: {
      version: "1",
      sources: [
        { kind: "project", key: "p", projectId: "id" },
        {
          kind: "milestone",
          key: "m",
          project: "p",
          name: "M",
          description: "",
          startAt: null,
          dueAt: null,
        },
        {
          kind: "ticket",
          key: "t",
          project: "p",
          type: "task",
          title: "T",
          description: "",
        },
      ],
      links: [],
      assets: [],
      wiki: null,
      ...extra,
    },
  };
}

const ticketObject = {
  kind: "ticket",
  key: "ticket:t",
  action: "create",
  reason: null,
  targetId: null,
  project: "p",
};

function contribution(
  objects: object[] = [],
): Record<string, unknown[] | object[]> {
  return { objects, edges: [], errors: [], conflicts: [] };
}

beforeEach(() => {
  vi.resetAllMocks();
  canWriteProject.mockResolvedValue(true);
  hasCapability.mockResolvedValue(true);
  mocks.readStructuredAssetMap.mockReturnValue({
    assets: new Map(),
    errors: [],
  });
  mocks.buildStructuredWiki.mockReturnValue(null);
  mocks.previewSteps.mockResolvedValue(contribution([ticketObject]));
  findIntegration.mockResolvedValue({ syncEnabled: true });
});

describe("previewStructuredImport projects and rights", () => {
  it("refuses a project the account cannot see", async () => {
    const hidden = {
      ...environment,
      viewer: { scope: { projectIds: [] } },
    } as unknown as StructuredImportEnvironment;
    await expect(previewStructuredImport(hidden, input())).rejects.toThrow(
      AgentOperationError,
    );
  });

  it("builds a valid plan with effects", async () => {
    const result = await previewStructuredImport(environment, input());
    expect(result.plan.valid).toBe(true);
    expect(result.plan.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(result.plan.projects).toEqual([
      {
        key: "p",
        projectId: "id",
        canWriteTickets: true,
        canManageMilestones: true,
      },
    ]);
    expect(result.plan.externalEffects).toEqual([
      {
        kind: "github_publication",
        project: "p",
        projectId: "id",
        syncEnabled: true,
        tickets: 1,
      },
    ]);
    expect(result.wiki).toBeNull();
    expect(result.plan.links).toEqual([]);
  });

  it("reports missing write rights for each kind of step", async () => {
    canWriteProject.mockResolvedValue(false);
    hasCapability.mockResolvedValue(false);
    const result = await previewStructuredImport(environment, input());
    expect(result.plan.valid).toBe(false);
    expect(result.plan.errors.map((error) => error.keys[0])).toEqual([
      "milestone:m",
      "ticket:t",
    ]);
    expect(result.plan.projects[0]).toMatchObject({
      canWriteTickets: false,
      canManageMilestones: false,
    });
  });
});

describe("previewStructuredImport effects", () => {
  it("skips unknown projects and counts only created tickets", async () => {
    findIntegration.mockResolvedValue(null);
    mocks.previewSteps.mockResolvedValue(
      contribution([
        ticketObject,
        { ...ticketObject, key: "ticket:u", project: "unknown" },
        { ...ticketObject, key: "ticket:v", action: "unchanged" },
        { ...ticketObject, key: "ticket:w", project: "" },
        { ...ticketObject, key: "milestone:m", kind: "milestone" },
      ]),
    );
    const result = await previewStructuredImport(environment, input());
    expect(result.plan.externalEffects).toEqual([
      {
        kind: "github_publication",
        project: "p",
        projectId: "id",
        syncEnabled: false,
        tickets: 1,
      },
    ]);
  });
});

function assetInput(): AgentStructuredImportInput {
  return input({
    assets: [
      { path: "a.png", assetId: "a1" },
      { path: "b.png", assetId: "a2" },
      { path: "c.png", assetId: "a3" },
      { path: "d.png", assetId: "a4" },
      { path: "e.png", assetId: "a5" },
      { path: "f.png", assetId: "a6" },
    ],
  });
}

describe("previewStructuredImport assets", () => {
  it("derives the state of each asset", async () => {
    const future = Date.now() + 100_000;
    const stored: Record<string, object | null> = {
      a1: null,
      a2: { userId: "other", status: "staged", expiresAt: future },
      a3: { userId: "u1", status: "staged", expiresAt: future },
      a4: { userId: "u1", status: "staged", expiresAt: 1 },
      a5: { userId: "u1", status: "linked", pageId: null },
      a6: { userId: "u1", status: "linked", pageId: "pg" },
    };
    findAsset.mockImplementation((id: string) =>
      Promise.resolve(stored[id] ?? null),
    );
    const result = await previewStructuredImport(environment, assetInput());
    expect(result.plan.assets.map((asset) => asset.state)).toEqual([
      "unavailable",
      "unavailable",
      "staged",
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    expect(
      result.plan.errors.filter((e) => e.reason === "asset_unavailable"),
    ).toHaveLength(5);
  });
});

const wikiPackage = {
  projectId: "id",
  request: { projectId: "id" },
  bindings: [
    { sourceKey: "a.md", assetIds: ["a1"] },
    { sourceKey: "none.md", assetIds: ["a1"] },
  ],
  links: [{ link: true }],
  usage: new Map([["a1", ["a.md"]]]),
  errors: [{ code: "INVALID_REQUEST", reason: "invalid_key", keys: ["w"] }],
};

describe("previewStructuredImport wiki", () => {
  beforeEach(() => {
    mocks.buildStructuredWiki.mockReturnValue(wikiPackage);
    mocks.plan.mockResolvedValue({
      result: {
        fingerprint: "f".repeat(64),
        pages: [{ key: "page1", sourceKeys: ["a.md"] }],
      },
    });
    mocks.previewWiki.mockResolvedValue({
      objects: [
        { key: "page1", targetId: "pg" },
        { key: "orphan", targetId: "x" },
      ],
      edges: [{ type: "parent", from: "a", to: "b" }],
      errors: [{ code: "X", reason: "r", keys: ["e"] }],
      conflicts: [{ code: "Y", reason: "c", keys: ["c"] }],
    });
  });

  it("plans pages and links assets to them", async () => {
    findAsset.mockResolvedValue({
      userId: "u1",
      status: "linked",
      pageId: "pg",
    });
    const result = await previewStructuredImport(
      environment,
      input({
        assets: [{ path: "a.png", assetId: "a1" }],
        wiki: { project: "p", parentId: null },
      }),
    );
    expect(result.wiki?.plan.fingerprint).toBe("f".repeat(64));
    expect(result.plan.assets[0]?.state).toBe("linked");
    expect(result.plan.edges).toEqual([
      { type: "parent", from: "a", to: "b" },
      { type: "asset", from: "page1", to: "asset:a1" },
      { type: "asset", from: "none.md", to: "asset:a1" },
    ]);
    expect(result.plan.links).toEqual([{ link: true }]);
    expect(result.plan.valid).toBe(false);
  });

  it("fails when the planner returns no plan", async () => {
    mocks.plan.mockResolvedValue({ result: { reason: "x" } });
    await expect(
      previewStructuredImport(
        environment,
        input({ wiki: { project: "p", parentId: null } }),
      ),
    ).rejects.toThrow("Import plan unavailable.");
    mocks.plan.mockResolvedValue({ result: { fingerprint: "f" } });
    await expect(
      previewStructuredImport(
        environment,
        input({ wiki: { project: "p", parentId: null } }),
      ),
    ).rejects.toThrow("Import plan unavailable.");
  });

  it("does not plan pages without a resolved project", async () => {
    mocks.buildStructuredWiki.mockReturnValue({
      ...wikiPackage,
      projectId: "",
    });
    const result = await previewStructuredImport(environment, input());
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(result.wiki).toBeNull();
    expect(result.plan.errors).toHaveLength(1);
  });
});
