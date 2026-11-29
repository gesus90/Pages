import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { allRunAssetReferences } from "@/backend/agents/AgentPlanRunResources";
import { withReadScope } from "@/backend/database/ReadScope";

import { isPlanHistoryReadFailure } from "../AgentPlanControlAccess";
import {
  findPlanRun,
  readAuthorizedPlanRun,
  withClaudeRunUsage,
} from "../AgentPlanRunReader";
import { withRunCommand } from "../runs/RunCommandView";
import { AgentPlanRunTeamReader } from "./AgentPlanRunTeamReader";

vi.mock("@/backend/database/ReadScope", () => ({
  withReadScope: vi.fn((work: () => unknown) => work()),
}));
vi.mock("@/backend/agents/AgentPlanRunResources", () => ({
  allRunAssetReferences: vi.fn(),
}));
vi.mock("../AgentPlanControlAccess", () => ({
  isPlanHistoryReadFailure: vi.fn(),
}));
vi.mock("../AgentPlanRunReader", () => ({
  findPlanRun: vi.fn(),
  readAuthorizedPlanRun: vi.fn(),
  withClaudeRunUsage: vi.fn(),
}));
vi.mock("../runs/RunCommandView", () => ({ withRunCommand: vi.fn() }));

class Denied extends Error {}

const stored = {
  id: "r1",
  planId: "p1",
  userId: "owner",
  steps: [{ id: "t1", name: "Ticket", status: "succeeded" }],
};

interface Setup {
  readonly dependencies: {
    readonly tasks: { readonly requireReadable: Mock };
    readonly parameters: {
      readonly requireTicketAssets: Mock;
      readonly requireWiki: Mock;
    };
    readonly workspaces: { readonly requireAccess: Mock };
    readonly workspaceCatalog: { readonly requireAccess: Mock } | undefined;
  };
  readonly reader: AgentPlanRunTeamReader;
}

function create(
  options: {
    resources?: object;
    rights?: object;
    catalog?: boolean;
  } = {},
): Setup {
  vi.mocked(findPlanRun).mockResolvedValue(stub<never>(stored));
  vi.mocked(allRunAssetReferences).mockReturnValue([]);
  vi.mocked(withClaudeRunUsage).mockImplementation((_, run) =>
    Promise.resolve(run),
  );
  vi.mocked(withRunCommand).mockImplementation((_, run) =>
    Promise.resolve(stub<never>({ ...run, commanded: true })),
  );
  vi.mocked(isPlanHistoryReadFailure).mockImplementation(
    (error) => error instanceof Denied,
  );
  vi.mocked(readAuthorizedPlanRun).mockReset();
  const dependencies = {
    access: {
      require: vi.fn().mockResolvedValue({ rights: options.rights }),
    },
    runs: {
      resources: vi.fn().mockResolvedValue({
        taskIds: ["t1"],
        ticketIds: ["t2"],
        ticketAssets: [],
        wikiIds: ["w1"],
        workspaceIds: ["ws1"],
        projectId: "pr",
        stepTickets: { t1: "t1" },
        ...options.resources,
      }),
    },
    tasks: { requireReadable: vi.fn().mockResolvedValue(undefined) },
    parameters: {
      requireTicketAssets: vi.fn().mockResolvedValue(undefined),
      requireWiki: vi.fn().mockResolvedValue(undefined),
    },
    workspaces: { requireAccess: vi.fn().mockResolvedValue(undefined) },
    workspaceCatalog: options.catalog
      ? { requireAccess: vi.fn().mockResolvedValue(undefined) }
      : undefined,
    engine: {},
  };
  const starters = {
    displayName: vi.fn((id: string) =>
      Promise.resolve(id === "owner" ? "Owner" : null),
    ),
  };
  return {
    dependencies,
    reader: new AgentPlanRunTeamReader(dependencies as never, starters),
  };
}

describe("AgentPlanRunTeamReader", () => {
  it("denies a missing run", async () => {
    const { reader } = create();
    vi.mocked(findPlanRun).mockResolvedValue(null);

    await expect(reader.read("u", "r1")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    expect(withReadScope).toHaveBeenCalled();
  });

  it("reads the stored view for another reader", async () => {
    const { reader } = create();

    const result = await reader.read("other", "r1");

    expect(result).toMatchObject({
      run: { id: "r1", commanded: true },
      startedBy: { id: "owner", displayName: "Owner" },
      hiddenFields: [],
      hiddenSources: [],
    });
    expect(readAuthorizedPlanRun).not.toHaveBeenCalled();
  });

  it("reads the own run with its progress", async () => {
    const { reader } = create();
    vi.mocked(readAuthorizedPlanRun).mockResolvedValue(
      stub<never>({ id: "full" }),
    );

    const result = await reader.read("owner", "r1");

    expect(result.run).toEqual({ id: "full" });
  });

  it("falls back to the stored view when the owner lacks model access", async () => {
    const { reader } = create();
    vi.mocked(readAuthorizedPlanRun).mockRejectedValue(new Denied());

    const result = await reader.read("owner", "r1");

    expect(result.run).toMatchObject({ id: "r1", commanded: true });
  });

  it("rethrows other failures of the own read", async () => {
    const { reader } = create();
    vi.mocked(readAuthorizedPlanRun).mockRejectedValue(new Error("boom"));

    await expect(reader.read("owner", "r1")).rejects.toThrow("boom");
  });

  it("names a starter whose account is gone by the identifier", async () => {
    const { reader } = create();

    await expect(reader.describeStarter("gone")).resolves.toEqual({
      id: "gone",
      displayName: "gone",
    });
  });
});

describe("AgentPlanRunTeamReader resource checks", () => {
  it("checks nothing for a reader who may read all runs", async () => {
    const { reader, dependencies } = create({
      rights: { canReadAllRuns: true },
    });

    await reader.read("other", "r1");

    expect(dependencies.tasks.requireReadable).not.toHaveBeenCalled();
  });

  it("checks every resource of a run the reader may see", async () => {
    const { reader, dependencies } = create();
    vi.mocked(allRunAssetReferences).mockReturnValue([{ id: "a" }] as never);

    const result = await reader.read("other", "r1");

    expect(dependencies.tasks.requireReadable).toHaveBeenCalledTimes(2);
    expect(dependencies.parameters.requireTicketAssets).toHaveBeenCalledOnce();
    expect(dependencies.parameters.requireWiki).toHaveBeenCalledWith(
      "other",
      "w1",
    );
    expect(dependencies.workspaces.requireAccess).toHaveBeenCalledWith(
      "other",
      "ws1",
      "pr",
    );
    expect(result.hiddenSources).toEqual([]);
  });

  it("hides the sources the reader may not see", async () => {
    const { reader, dependencies } = create({ catalog: true });
    dependencies.tasks.requireReadable.mockRejectedValue(new Denied());
    dependencies.parameters.requireWiki.mockRejectedValue(new Denied());
    dependencies.workspaceCatalog?.requireAccess.mockRejectedValue(
      new Denied(),
    );

    const result = await reader.read("other", "r1");

    expect(result.hiddenSources).toEqual(["tickets", "wiki", "workspaces"]);
    expect(result.hiddenFields).toContain("steps.name");
    expect(result.run).toMatchObject({ commanded: true });
    expect(result.run.steps[0]?.name).toBe("t1");
  });

  it("hides content without ticket steps when only a page is hidden", async () => {
    const { reader, dependencies } = create({
      resources: { stepTickets: undefined },
    });
    dependencies.parameters.requireWiki.mockRejectedValue(new Denied());

    const result = await reader.read("other", "r1");

    expect(result.hiddenSources).toEqual(["wiki"]);
    expect(result.hiddenFields).not.toContain("steps.name");
  });

  it("hides tickets with an unreadable ticket asset and no step tickets", async () => {
    const { reader, dependencies } = create({
      resources: { stepTickets: undefined },
    });
    vi.mocked(allRunAssetReferences).mockReturnValue([{ id: "a" }] as never);
    dependencies.parameters.requireTicketAssets.mockRejectedValue(new Denied());

    const result = await reader.read("other", "r1");

    expect(result.hiddenSources).toEqual(["tickets"]);
  });

  it("rethrows an unexpected failure of a check", async () => {
    const { reader, dependencies } = create();
    dependencies.parameters.requireWiki.mockRejectedValue(new Error("boom"));

    await expect(reader.read("other", "r1")).rejects.toThrow("boom");
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
