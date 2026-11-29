import { describe, expect, it, vi } from "vitest";

import { McpWikiContext } from "./McpWikiContext";

import type { McpWikiDependencies } from "./McpWikiContext";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const actor = double({ id: "u1" });

function fixture(): {
  context: McpWikiContext;
  getById: ReturnType<typeof vi.fn>;
  findCredentialsByUsername: ReturnType<typeof vi.fn>;
  ownerCandidates: ReturnType<typeof vi.fn>;
  view: ReturnType<typeof vi.fn>;
  announce: ReturnType<typeof vi.fn>;
} {
  const getById = vi.fn(async (id: string) =>
    id === "gone"
      ? null
      : { username: `name-${id}`, displayName: `Name ${id}` },
  );
  const findCredentialsByUsername = vi.fn(async (name: string) =>
    name === "ann" ? { user: { id: "u2" } } : null,
  );
  const ownerCandidates = vi.fn(async () => [{ id: "u2" }]);
  const view = vi.fn(async () => ({ page: { revision: 3 } }));
  const announce = vi.fn(async (work: () => Promise<unknown>) => work());
  const services = double({
    wiki: { view, ownerCandidates },
    users: { getById, findCredentialsByUsername },
    calls: { announce },
    operations: {},
  }) as McpWikiDependencies;
  return {
    context: new McpWikiContext(actor, services),
    getById,
    findCredentialsByUsername,
    ownerCandidates,
    view,
    announce,
  };
}

describe("McpWikiContext", () => {
  it("reads a page as the actor", async () => {
    const { context, view } = fixture();
    await context.page("p1");
    expect(view).toHaveBeenCalledWith(actor, "p1");
  });

  it("accepts the expected revision and reports a conflict with the current one", async () => {
    const { context } = fixture();
    await expect(context.pageAtRevision("p1", 3)).resolves.toEqual({
      page: { revision: 3 },
    });
    await expect(context.pageAtRevision("p1", 2)).rejects.toMatchObject({
      code: "conflict",
      revision: 3,
    });
  });

  it("runs work through a change-deciding call", async () => {
    const { context, announce } = fixture();
    await expect(context.atomically(async () => "done")).resolves.toBe("done");
    expect(announce.mock.calls[0]?.[2]).toEqual({ decidesChange: true });
    expect(announce.mock.calls[0]?.[1]()).toEqual([]);
  });

  it("names people once and falls back to the stored name", async () => {
    const { context, getById } = fixture();
    await expect(context.person("u1", "x")).resolves.toEqual({
      username: "name-u1",
      displayName: "Name u1",
    });
    await context.person("u1", "x");
    expect(getById).toHaveBeenCalledTimes(1);
    await expect(context.person("gone", "Stored")).resolves.toEqual({
      username: "",
      displayName: "Stored",
    });
  });

  it("resolves an owner candidate by trimmed username", async () => {
    const { context, findCredentialsByUsername } = fixture();
    await expect(context.requireOwnerCandidate(" ann ")).resolves.toBe("u2");
    expect(findCredentialsByUsername).toHaveBeenCalledWith("ann");
  });

  it("refuses an unknown name and an account that is no candidate", async () => {
    const { context, ownerCandidates } = fixture();
    await expect(context.requireOwnerCandidate("bob")).rejects.toMatchObject({
      code: "not_found",
    });
    ownerCandidates.mockResolvedValue([]);
    await expect(context.requireOwnerCandidate("ann")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
