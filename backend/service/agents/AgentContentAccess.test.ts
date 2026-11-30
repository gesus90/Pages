import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentContentAccess } from "./AgentContentAccess";

import type { ProjectRepository } from "@/backend/database/repositories/ProjectRepository";
import type { WikiRepository } from "@/backend/database/repositories/WikiRepository";
import type { AccountAccess } from "@/definition/Authorization";

function actor(overrides: Partial<AccountAccess> = {}): AccountAccess {
  return {
    userId: "user",
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: "A",
    lastName: "B",
    isActive: true,
    departments: ["d1"],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: true,
    ...overrides,
  };
}

const visible = { id: "p1", name: "Visible", departments: [{ id: "d1" }] };
const hidden = { id: "p2", name: "Hidden", departments: [{ id: "d2" }] };

function projects(): ProjectRepository {
  return {
    findAll: async () => [visible, hidden],
    findById: async (id: string) =>
      [visible, hidden].find((project) => project.id === id) ?? null,
  } as unknown as ProjectRepository;
}

function wikiReturning(
  page: { id: string; content: string; revision: number } | null,
): WikiRepository {
  return {
    pages: { findVisible: async () => page },
  } as unknown as WikiRepository;
}

describe("AgentContentAccess", () => {
  it("lists only accessible projects", async () => {
    const access = new AgentContentAccess(projects(), wikiReturning(null));
    expect(await access.projectChoices(actor())).toEqual([
      { id: "p1", name: "Visible" },
    ]);
  });

  it("reads a project only when it exists and is accessible", async () => {
    const access = new AgentContentAccess(projects(), wikiReturning(null));
    expect(await access.canReadProject(actor(), "p1")).toBe(true);
    expect(await access.canReadProject(actor(), "p2")).toBe(false);
    expect(await access.canReadProject(actor(), "none")).toBe(false);
  });

  it("resolves a visible wiki page", async () => {
    const access = new AgentContentAccess(
      projects(),
      wikiReturning({ id: "a b", content: "# Text", revision: 4 }),
    );
    expect(await access.wiki(actor(), "a b")).toEqual({
      markdown: "# Text",
      link: "/wiki/a%20b",
      version: "4",
    });
  });

  it("refuses an inactive account and an invisible page", async () => {
    const access = new AgentContentAccess(projects(), wikiReturning(null));
    await expect(
      access.wiki(actor({ isActive: false }), "x"),
    ).rejects.toBeInstanceOf(AgentError);
    await expect(access.wiki(actor(), "x")).rejects.toBeInstanceOf(AgentError);
  });
});
