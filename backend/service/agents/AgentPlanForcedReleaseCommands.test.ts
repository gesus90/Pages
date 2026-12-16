import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanForcedReleaseCommands } from "./AgentPlanForcedReleaseCommands";
import { readPlanControlEntry } from "./AgentPlanControlViews";
import { savedPlan } from "./recovery/AgentPlanRecoveryTestFixture";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlanView } from "@/definition/AgentPlan";

vi.mock("./AgentPlanControlViews", () => ({
  readPlanControlEntry: vi.fn(),
}));

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

type Dependencies = ConstructorParameters<
  typeof AgentPlanForcedReleaseCommands
>[0];
type Plans = Dependencies["plans"];

function viewOf(isAdministrator: boolean): AgentPlanView {
  return {
    ...savedPlan({ revision: 7 }),
    canEdit: true,
    projectName: "Project",
    github: null,
    rights: {
      canRead: true,
      canEdit: true,
      canRun: true,
      canManageTeams: true,
      canChangeOwner: true,
      canDelete: true,
      isAdministrator,
      isAdminAccess: false,
    },
  };
}

const DIGEST = "a".repeat(64);
const TARGET = { planId: "plan", runId: "run" };
const CONFIRMED = {
  ...TARGET,
  confirmed: true,
  operationId: "operation",
  reason: " stale ",
  previewDigest: DIGEST,
  confirmUnverifiedEnd: true,
};

/** A key store that behaves like the table of operation identifiers. */
function memoryDatabase(): {
  readonly database: Dependencies["database"];
  readonly transaction: DatabaseTransaction;
} {
  const store = new Map<string, readonly string[]>();
  const transaction: DatabaseTransaction = {
    query: async (statement, parameters) => {
      const entry = store.get(String(parameters?.operation_id));
      return entry ? [[...entry]] : [];
    },
    execute: async (statement, parameters) => {
      store.set(String(parameters?.operation_id), [
        String(parameters?.fingerprint),
        String(parameters?.operation),
        String(parameters?.result_json),
      ]);
    },
  };
  return {
    transaction,
    database: {
      transaction: async <Result>(
        work: (connection: DatabaseTransaction) => Promise<Result>,
      ) => work(transaction),
    },
  };
}

function fixture(): {
  readonly commands: AgentPlanForcedReleaseCommands;
  readonly view: ReturnType<typeof vi.fn<Plans["view"]>>;
  readonly preview: ReturnType<
    typeof vi.fn<Plans["previewForcedWorkspaceRelease"]>
  >;
  readonly release: ReturnType<
    typeof vi.fn<Plans["forceReleaseWorkspaceLocks"]>
  >;
  readonly transaction: DatabaseTransaction;
} {
  const { database, transaction } = memoryDatabase();
  const view = vi.fn<Plans["view"]>(async () => viewOf(true));
  const preview = vi.fn<Plans["previewForcedWorkspaceRelease"]>(async () =>
    double({ previewDigest: DIGEST }),
  );
  const release = vi.fn<Plans["forceReleaseWorkspaceLocks"]>(
    async (userId, runId, options) => {
      await options.journal?.(transaction, ["ws"]);
      return ["ws"];
    },
  );
  const plans = {
    view,
    previewForcedWorkspaceRelease: preview,
    forceReleaseWorkspaceLocks: release,
  } as unknown as Plans;
  return {
    commands: new AgentPlanForcedReleaseCommands({
      database,
      plans,
      source: "mcp",
    }),
    view,
    preview,
    release,
    transaction,
  };
}

const OUTCOME = {
  planId: "plan",
  revision: 7,
  releasedRunId: "run",
  releasedResources: ["ws"],
  action: "plans.workspace_locks.force_release",
  status: "idle",
  control: { status: "idle" },
};

beforeEach(() => {
  vi.mocked(readPlanControlEntry).mockResolvedValue(
    double({
      status: "idle",
    }),
  );
});

describe("preview step", () => {
  it("returns the preview without releasing anything", async () => {
    const { commands, preview, release } = fixture();
    expect(await commands.write("admin", TARGET)).toEqual({
      planId: "plan",
      revision: 7,
      runId: "run",
      action: "plans.workspace_locks.force_release",
      forcedReleasePreview: { previewDigest: DIGEST },
    });
    expect(preview).toHaveBeenCalledWith("admin", "run", "plan");
    expect(release).not.toHaveBeenCalled();
  });

  it("refuses someone who is not an administrator before reading more", async () => {
    const { commands, view, preview } = fixture();
    view.mockResolvedValue(viewOf(false));
    await expect(
      commands.write("owner", { ...TARGET, confirmed: "yes" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(preview).not.toHaveBeenCalled();
  });
});

describe("confirmed step", () => {
  it("releases once and replays the stored outcome", async () => {
    const { commands, release } = fixture();
    expect(await commands.write("admin", CONFIRMED)).toEqual(OUTCOME);
    expect(release.mock.calls[0]?.[2]).toMatchObject({
      planId: "plan",
      source: "mcp",
      reason: "stale",
      previewDigest: DIGEST,
      isUnverifiedEndConfirmed: true,
    });
    expect(await commands.write("admin", CONFIRMED)).toEqual(OUTCOME);
    expect(release).toHaveBeenCalledTimes(1);
    await expect(
      commands.write("admin", { ...CONFIRMED, reason: "another" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("answers with the outcome of a call that committed first", async () => {
    const { commands, release, transaction } = fixture();
    release.mockImplementationOnce(async (userId, runId, options) => {
      await options.journal?.(transaction, ["ws"]);
      await options.journal?.(transaction, []);
      return [];
    });
    expect(await commands.write("admin", CONFIRMED)).toEqual(OUTCOME);
  });

  it("passes a refusal of the release on", async () => {
    const { commands, release } = fixture();
    release.mockRejectedValueOnce(new Error("refused"));
    await expect(commands.write("admin", CONFIRMED)).rejects.toThrow("refused");
  });

  it("withholds the outcome when the right was withdrawn", async () => {
    const { commands, view } = fixture();
    view.mockResolvedValueOnce(viewOf(true)).mockResolvedValue(viewOf(false));
    await expect(commands.write("admin", CONFIRMED)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(readPlanControlEntry).not.toHaveBeenCalled();
  });
});

describe("parameters", () => {
  it.each<readonly [Record<string, unknown>, object]>([
    [{ reason: 1 }, { refusal: { code: "reason_required" } }],
    [{ reason: "  " }, { refusal: { code: "reason_required" } }],
    [{ reason: "a".repeat(501) }, { code: "INVALID_REQUEST" }],
    [{ previewDigest: 1 }, { refusal: { code: "preview_required" } }],
    [{ previewDigest: "abc" }, { refusal: { code: "preview_required" } }],
    [{ confirmed: "yes" }, { code: "INVALID_REQUEST" }],
    [{ confirmUnverifiedEnd: 1 }, { code: "INVALID_REQUEST" }],
    [{ unknown: true }, { code: "INVALID_REQUEST" }],
  ])("refuses %j", async (overrides, error) => {
    const { commands, release } = fixture();
    await expect(
      commands.write("admin", { ...CONFIRMED, ...overrides }),
    ).rejects.toMatchObject(error);
    expect(release).not.toHaveBeenCalled();
  });

  it("treats an omitted or false confirmation as the preview", async () => {
    const { commands, release } = fixture();
    await commands.write("admin", { ...CONFIRMED, confirmed: false });
    expect(release).not.toHaveBeenCalled();
    await commands.write("admin", {
      ...CONFIRMED,
      confirmUnverifiedEnd: undefined,
    });
    expect(release.mock.calls[0]?.[2].isUnverifiedEndConfirmed).toBe(false);
  });
});
