import { describe, expect, it, vi } from "vitest";

import { decideWorkspaceCleanup } from "./AgentWorkspaceCleanupDecision";

import type { Mock } from "vitest";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentWorkspaceCleanup } from "@/definition/AgentWorkspaceCleanup";

const entry = {
  runId: "run-1",
  workspaceId: "workspace-1",
  ownerId: "user-1",
} as unknown as AgentWorkspaceCleanup;

const run = { id: "run-1", planId: "plan-1" } as unknown as AgentPlanRun;

interface PlanOptions {
  readonly canEdit?: boolean;
  readonly ownerId?: string;
}

function plan(options: PlanOptions = {}): Record<string, unknown> {
  return {
    id: "plan-1",
    canEdit: options.canEdit ?? true,
    ownerId: options.ownerId ?? "user-1",
  };
}

interface Fixture {
  readonly dependencies: Parameters<typeof decideWorkspaceCleanup>[0];
  readonly decide: Mock;
  readonly release: Mock;
}

function fixture(options: {
  readonly plan?: Record<string, unknown>;
  readonly run?: AgentPlanRun | null;
  readonly entries?: readonly AgentWorkspaceCleanup[];
  readonly withLocks?: boolean;
  readonly withRepository?: boolean;
}): Fixture {
  const decide = vi.fn(async () => {});
  const release = vi.fn(async () => {});
  const dependencies: unknown = {
    access: { require: vi.fn(async () => options.plan ?? plan()) },
    runs: { find: vi.fn(async () => options.run ?? null) },
    workspaceLocks: options.withLocks === false ? undefined : { release },
    workspaceCleanup:
      options.withRepository === false
        ? undefined
        : { forPlan: vi.fn(async () => options.entries ?? [entry]), decide },
  };
  return {
    dependencies: dependencies as Fixture["dependencies"],
    decide,
    release,
  };
}

const retry = {
  planId: "plan-1",
  runId: "run-1",
  workspaceId: "workspace-1",
  action: "retry",
} as const;

describe("decideWorkspaceCleanup", () => {
  it("records a retry without releasing locks", async () => {
    const { dependencies, decide, release } = fixture({});
    await decideWorkspaceCleanup(dependencies, "user-1", retry);
    expect(decide).toHaveBeenCalledWith(entry, "retry");
    expect(release).not.toHaveBeenCalled();
  });

  it("refuses a person who may not run the plan", async () => {
    const { dependencies } = fixture({ plan: plan({ canEdit: false }) });
    await expect(
      decideWorkspaceCleanup(dependencies, "user-1", retry),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });

  it("reports an unavailable run without repository", async () => {
    const { dependencies } = fixture({ withRepository: false });
    await expect(
      decideWorkspaceCleanup(dependencies, "user-1", retry),
    ).rejects.toMatchObject({ code: "plan_run_unavailable" });
  });

  it.each([
    { name: "another run", candidate: { ...entry, runId: "other" } },
    {
      name: "another workspace",
      candidate: { ...entry, workspaceId: "other" },
    },
    { name: "another owner", candidate: { ...entry, ownerId: "other" } },
  ])("ignores an obligation of $name", async ({ candidate }) => {
    const { dependencies } = fixture({
      entries: [candidate],
    });
    await expect(
      decideWorkspaceCleanup(dependencies, "user-1", retry),
    ).rejects.toMatchObject({ code: "plan_run_unavailable" });
  });

  it("releases the locks before an attestation", async () => {
    const { dependencies, decide, release } = fixture({ run });
    await decideWorkspaceCleanup(dependencies, "user-1", {
      ...retry,
      action: "release",
    });
    expect(release).toHaveBeenCalledWith(run);
    expect(decide).toHaveBeenCalledWith(entry, "release");
  });

  it("refuses an attestation by someone who may not release", async () => {
    const { dependencies } = fixture({
      plan: plan({ ownerId: "someone-else" }),
      run,
    });
    await expect(
      decideWorkspaceCleanup(dependencies, "user-1", {
        ...retry,
        action: "release",
      }),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });

  it.each([
    { name: "a missing run", options: { run: null } },
    { name: "missing locks", options: { run, withLocks: false } },
    {
      name: "a run of another plan",
      options: { run: { ...run, planId: "other" } },
    },
  ])("refuses an attestation with $name", async ({ options }) => {
    const { dependencies, decide } = fixture(options);
    await expect(
      decideWorkspaceCleanup(dependencies, "user-1", {
        ...retry,
        action: "release",
      }),
    ).rejects.toMatchObject({ code: "plan_run_unavailable" });
    expect(decide).not.toHaveBeenCalled();
  });
});
