import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyAgentWikiAnchors } from "./AgentWikiAnchors";

import type { AgentTaskContext } from "./AgentTaskAccess";

const h = vi.hoisted(() => ({
  resolve: vi.fn(),
  require: vi.fn(),
  findAnchors: vi.fn(),
  setAnchors: vi.fn(),
  record: vi.fn(),
}));

vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: h.resolve }),
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public anchors = { findAnchors: h.findAnchors };
  },
}));
vi.mock("@/backend/service/wiki/WikiActivity", () => ({
  recordWikiActivity: h.record,
}));
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public require = h.require;
  },
}));
vi.mock("@/backend/service/wiki/WikiPageService", () => ({
  WikiPageService: class {
    public setAnchors = h.setAnchors;
  },
}));

const context = {
  channel: "mcp",
  database: {},
  actor: { id: "u1" },
} as unknown as AgentTaskContext;

const a = { kind: "milestone", targetId: "m1" };
const b = { kind: "epic", targetId: "e1" };

function run(
  parameters: Record<string, unknown>,
): ReturnType<typeof applyAgentWikiAnchors> {
  return applyAgentWikiAnchors(context, { pageId: "p1", ...parameters });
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
  h.resolve.mockResolvedValue({ scope: {} });
  h.require.mockResolvedValue({ id: "p1", projectId: "pr" });
  h.findAnchors.mockResolvedValue([a]);
});

describe("applyAgentWikiAnchors", () => {
  it("replaces anchors and records the activity", async () => {
    const result = await run({ anchors: [b], expectedAnchors: [a] });
    expect(result).toEqual({ id: "p1", projectId: "pr", changed: true });
    expect(h.setAnchors).toHaveBeenCalledWith(context.actor, "p1", [b]);
    expect(h.record).toHaveBeenCalledWith(
      expect.anything(),
      { id: "p1", projectId: "pr" },
      "u1",
      "wiki_page_anchors_changed",
    );
  });

  it("changes nothing when the stored anchors already match", async () => {
    const result = await run({ anchors: [a], expectedAnchors: [b] });
    expect(result).toMatchObject({ changed: false });
    expect(h.setAnchors).not.toHaveBeenCalled();
  });

  it("conflicts when stored anchors match neither", async () => {
    expect(
      await failure(run({ anchors: [b], expectedAnchors: [] })),
    ).toMatchObject({ code: "CONFLICT" });
  });

  it("treats lists of different length as different", async () => {
    h.findAnchors.mockResolvedValue([a, b]);
    expect(
      await failure(run({ anchors: [a], expectedAnchors: [a] })),
    ).toMatchObject({ code: "CONFLICT" });
  });

  it("rejects malformed anchor lists", async () => {
    const bad: unknown[] = [
      "x",
      Array(51).fill(a),
      [{ kind: "milestone" }],
      [{ kind: "bogus", targetId: "t" }],
      [{ kind: "epic", targetId: "t", extra: 1 }],
      [{ kind: "epic", other: "t" }],
      [a, a],
      [1],
    ];
    for (const anchors of bad)
      expect(
        await failure(run({ anchors, expectedAnchors: [] })),
      ).toMatchObject({ code: "INVALID_REQUEST" });
    expect(
      await failure(run({ anchors: [], expectedAnchors: "x" })),
    ).toMatchObject({ code: "INVALID_REQUEST" });
  });
});
