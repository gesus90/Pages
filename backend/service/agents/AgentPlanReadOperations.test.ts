import { beforeEach, describe, expect, it, vi } from "vitest";

import { pageAgentEntries } from "./AgentCursor";
import {
  readPlanListRequest,
  readPlanReadRequest,
  readPlanReportsRequest,
  readPlanRunRequest,
  readPlanRunsRequest,
  readPlanSourcesRequest,
} from "./AgentPlanOperationInput";
import {
  agentEntry,
  hasReport,
  planDetail,
  planSummary,
  runDetail,
  runSummary,
  starterOf,
  stepReport,
} from "./AgentPlanOperationViews";
import { chunkPlanRead } from "./AgentPlanReadChunking";
import { AgentPlanReadOperations } from "./AgentPlanReadOperations";

vi.mock("./AgentCursor", () => ({ pageAgentEntries: vi.fn() }));
vi.mock("./AgentPlanOperationInput", () => ({
  readPlanListRequest: vi.fn(),
  readPlanReadRequest: vi.fn(),
  readPlanReportsRequest: vi.fn(),
  readPlanRunRequest: vi.fn(),
  readPlanRunsRequest: vi.fn(),
  readPlanSourcesRequest: vi.fn(),
}));
vi.mock("./AgentPlanOperationViews", () => ({
  agentEntry: vi.fn(),
  hasReport: vi.fn(),
  planDetail: vi.fn(),
  planSummary: vi.fn(),
  runDetail: vi.fn(),
  runSummary: vi.fn(),
  starterOf: vi.fn(),
  stepReport: vi.fn(),
}));
vi.mock("./AgentPlanReadChunking", () => ({ chunkPlanRead: vi.fn() }));

function loose(value: unknown): never {
  return value as never;
}

type Stub = ReturnType<typeof vi.fn>;

interface Built {
  readonly plans: {
    readonly visible: Stub;
    readonly view: Stub;
    readonly directory: Stub;
    readonly sources: Stub;
    readonly workspaces: Stub;
    readonly readableRun: Stub;
    readonly control?: Stub;
    readonly teamRuns: {
      readonly entries: Stub;
      readonly overview: Stub;
      readonly starters: Stub;
    };
  };
  readonly operations: AgentPlanReadOperations;
}

function build(overrides: Record<string, unknown> = {}): Built {
  const plans = {
    visible: vi.fn(),
    view: vi.fn(),
    directory: vi.fn().mockResolvedValue("directory"),
    sources: vi.fn(),
    workspaces: vi.fn(),
    readableRun: vi.fn(),
    control: vi.fn(),
    teamRuns: {
      entries: vi.fn(),
      overview: vi.fn(),
      starters: vi.fn().mockResolvedValue("starters"),
    },
    ...overrides,
  };
  return { plans, operations: new AgentPlanReadOperations(plans) };
}

beforeEach(() => {
  vi.resetAllMocks();
});
describe("AgentPlanReadOperations plans.list", () => {
  function listed(request: object, plans: object[]): Built {
    const built = build();
    vi.mocked(readPlanListRequest).mockReturnValue(
      loose({
        cursor: null,
        limit: 10,
        ...request,
      }),
    );
    built.plans.visible.mockResolvedValue(plans);
    vi.mocked(pageAgentEntries).mockImplementation((entries) =>
      loose({ entries, total: entries.length, nextCursor: null }),
    );
    built.plans.teamRuns.overview.mockResolvedValue(
      new Map([["p1", [{ userId: "u1" }, { userId: "u2" }]]]),
    );
    vi.mocked(planSummary).mockImplementation((plan, planDirectory, runs) =>
      loose({ id: plan.id, runs: runs.length }),
    );
    return built;
  }

  const plans = [
    { id: "p1", name: "Alpha", projectId: "a" },
    { id: "p2", name: "Beta", projectId: "b" },
  ];

  it("filters by project and text and summarizes the page", async () => {
    const { operations, plans: service } = listed(
      { projectId: "a", text: "ALP" },
      plans,
    );
    const response = await operations.read("u", "plans.list", {});
    expect(response.result).toEqual({
      plans: [{ id: "p1", runs: 2 }],
      total: 1,
      nextCursor: null,
    });
    expect(service.teamRuns.starters).toHaveBeenCalledWith(["u1"]);
  });

  it("lists all plans without filters and tolerates plans without runs", async () => {
    const { operations } = listed({ projectId: null, text: null }, plans);
    const response = await operations.read("u", "plans.list", {});
    expect(response.result).toMatchObject({
      plans: [
        { id: "p1", runs: 2 },
        { id: "p2", runs: 0 },
      ],
    });
  });

  it("skips plans of another project and with another name", async () => {
    const { operations } = listed({ projectId: "a", text: "zzz" }, plans);
    expect(await operations.read("u", "plans.list", {})).toMatchObject({
      result: { plans: [] },
    });
  });
});

describe("AgentPlanReadOperations plans.read", () => {
  const plan = {
    id: "p1",
    revision: 2,
    workspaceId: "w",
    isWorkspaceMissing: false,
  };

  function detailed(
    overrides: Record<string, unknown>,
    control?: object,
  ): Built {
    const built = build(overrides);
    vi.mocked(readPlanReadRequest).mockReturnValue(
      loose({
        planId: "p1",
        cursor: null,
      }),
    );
    built.plans.view.mockResolvedValue(plan);
    built.plans.sources.mockResolvedValue("sources");
    built.plans.teamRuns.entries.mockResolvedValue([{ userId: "u1" }]);
    built.plans.control?.mockResolvedValue(control);
    vi.mocked(planDetail).mockReturnValue("detail" as never);
    vi.mocked(chunkPlanRead).mockReturnValue(loose({ chunked: true }));
    return built;
  }

  it("reads a plan with its runnability", async () => {
    const { operations } = detailed({}, { canPlay: false, canResume: true });
    const response = await operations.read("u", "plans.read", {});
    expect(response.result).toEqual({ chunked: true });
    expect(planDetail).toHaveBeenCalledWith(
      plan,
      expect.objectContaining({ isRunnable: true, sources: "sources" }),
    );
    expect(chunkPlanRead).toHaveBeenCalledWith(
      { plan: "detail" },
      expect.objectContaining({
        context: JSON.stringify(["u", "plans.read", "p1", 2]),
      }),
    );
  });

  it("leaves runnability open without control", async () => {
    const { operations } = detailed({ control: undefined });
    await operations.read("u", "plans.read", {});
    expect(planDetail).toHaveBeenCalledWith(
      plan,
      expect.objectContaining({ isRunnable: undefined }),
    );
  });

  it("reads no sources of a missing workspace", async () => {
    const built = detailed({}, { canPlay: true, canResume: false });
    built.plans.view.mockResolvedValue({ ...plan, isWorkspaceMissing: true });
    await built.operations.read("u", "plans.read", {});
    expect(built.plans.sources).not.toHaveBeenCalled();
  });
});

describe("AgentPlanReadOperations plans.sources.read", () => {
  const workspace = {
    id: "w",
    name: "W",
    projectId: "p",
    projectName: "P",
    isUsable: true,
  };

  it("lists workspaces without a selected workspace", async () => {
    const built = build();
    vi.mocked(readPlanSourcesRequest).mockReturnValue(null);
    built.plans.workspaces.mockResolvedValue([
      workspace,
      { ...workspace, id: "w2", kind: "remote" },
    ]);
    const response = await built.operations.read("u", "plans.sources.read", {});
    const result = response.result as Record<string, unknown>;
    expect(result.workspaces).toEqual([
      workspace,
      { ...workspace, id: "w2", kind: "remote" },
    ]);
    expect(result).toMatchObject({
      agents: [],
      models: [],
      remoteTargets: [],
    });
    expect(result).not.toHaveProperty("interpreters");
    expect(result).not.toHaveProperty("remoteStatus");
    expect(result).not.toHaveProperty("callTargets");
    expect(built.plans.sources).not.toHaveBeenCalled();
  });

  it("includes the sources of the selected workspace", async () => {
    const built = build();
    vi.mocked(readPlanSourcesRequest).mockReturnValue("w");
    built.plans.workspaces.mockResolvedValue([]);
    vi.mocked(agentEntry).mockReturnValue("entry" as never);
    built.plans.sources.mockResolvedValue({
      agents: [{}],
      models: ["m"],
      remoteTargets: ["t"],
      interpreters: [
        { id: "i", name: "I", status: "ok", version: "1", path: "/x" },
      ],
      callTargets: ["c"],
      remoteStatus: [
        { workspaceId: "w", problem: null },
        {
          workspaceId: "w2",
          problem: "x",
          hasPagesAccess: true,
          hasOpenCodeAccess: true,
          hasExactResultPayload: true,
        },
      ],
    });
    const response = await built.operations.read("u", "plans.sources.read", {});
    expect(response.result).toMatchObject({
      agents: ["entry"],
      models: ["m"],
      remoteTargets: ["t"],
      interpreters: [{ id: "i", name: "I", status: "ok", version: "1" }],
      callTargets: ["c"],
      remoteStatus: [
        {
          workspaceId: "w",
          hasPagesAccess: false,
          hasOpenCodeAccess: false,
          hasExactResultPayload: false,
        },
        { workspaceId: "w2", hasPagesAccess: true },
      ],
    });
  });
});

describe("AgentPlanReadOperations plans.runs.list", () => {
  it("pages the runs of a plan", async () => {
    const built = build();
    vi.mocked(readPlanRunsRequest).mockReturnValue(
      loose({
        planId: "p1",
        order: "newest",
        cursor: null,
        limit: null,
      }),
    );
    built.plans.view.mockResolvedValue({ id: "p1" });
    built.plans.teamRuns.entries.mockResolvedValue([{ userId: "u1" }]);
    vi.mocked(pageAgentEntries).mockReturnValue(
      loose({
        entries: [{ userId: "u1" }],
        total: 1,
        nextCursor: "next",
      }),
    );
    vi.mocked(runSummary).mockReturnValue("run" as never);
    const response = await built.operations.read("u", "plans.runs.list", {});
    expect(response.result).toEqual({
      planId: "p1",
      order: "newest",
      runs: ["run"],
      total: 1,
      nextCursor: "next",
      hiddenFields: [],
    });
    expect(pageAgentEntries).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ limit: 20 }),
    );
  });

  it("honors a requested limit", async () => {
    const built = build();
    vi.mocked(readPlanRunsRequest).mockReturnValue(
      loose({
        planId: "p1",
        order: "oldest",
        cursor: null,
        limit: 5,
      }),
    );
    built.plans.view.mockResolvedValue({ id: "p1" });
    built.plans.teamRuns.entries.mockResolvedValue([]);
    vi.mocked(pageAgentEntries).mockReturnValue(
      loose({
        entries: [],
        total: 0,
        nextCursor: null,
      }),
    );
    await built.operations.read("u", "plans.runs.list", {});
    expect(pageAgentEntries).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ limit: 5 }),
    );
  });
});

describe("AgentPlanReadOperations plans.run.read", () => {
  const readable = {
    run: { planId: "p1" },
    startedBy: "starter",
    hiddenFields: ["x"],
  };

  it("reads a run by ID", async () => {
    const built = build();
    built.plans.readableRun.mockResolvedValue(readable);
    vi.mocked(runDetail).mockReturnValue("detail" as never);
    vi.mocked(readPlanRunRequest).mockReturnValue(
      loose({
        runId: "r1",
        planId: null,
      }),
    );
    expect(await built.operations.read("u", "plans.run.read", {})).toEqual({
      apiVersion: "1",
      result: { run: "detail", hiddenFields: ["x"] },
    });
    vi.mocked(readPlanRunRequest).mockReturnValue(
      loose({
        runId: "r1",
        planId: "p1",
      }),
    );
    await built.operations.read("u", "plans.run.read", {});
  });

  it("hides a run of another plan", async () => {
    const built = build();
    built.plans.readableRun.mockResolvedValue(readable);
    vi.mocked(readPlanRunRequest).mockReturnValue(
      loose({
        runId: "r1",
        planId: "other",
      }),
    );
    await expect(
      built.operations.read("u", "plans.run.read", {}),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("selects the latest or the oldest run of a plan", async () => {
    const built = build();
    built.plans.readableRun.mockResolvedValue(readable);
    built.plans.teamRuns.entries.mockResolvedValue([{ id: "r9" }]);
    for (const select of ["latest", "first"]) {
      vi.mocked(readPlanRunRequest).mockReturnValue(
        loose({
          planId: "p1",
          select,
        }),
      );
      await built.operations.read("u", "plans.run.read", {});
    }
    expect(built.plans.teamRuns.entries).toHaveBeenNthCalledWith(
      1,
      "u",
      "p1",
      "newest",
    );
    expect(built.plans.teamRuns.entries).toHaveBeenNthCalledWith(
      2,
      "u",
      "p1",
      "oldest",
    );
    expect(built.plans.readableRun).toHaveBeenCalledWith("u", "r9");
  });

  it("reports a plan without runs as missing", async () => {
    const built = build();
    built.plans.teamRuns.entries.mockResolvedValue([]);
    vi.mocked(readPlanRunRequest).mockReturnValue(
      loose({
        planId: "p1",
        select: "latest",
      }),
    );
    await expect(
      built.operations.read("u", "plans.run.read", {}),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("AgentPlanReadOperations plans.reports.read", () => {
  const run = {
    id: "r1",
    planId: "p1",
    planName: "Plan",
    startedAt: "t",
    status: "done",
    steps: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
    loops: [
      {
        id: "l1",
        iterations: [{ number: 1, nodes: [{ id: "s1" }, { id: "s3" }] }],
      },
    ],
  };

  function reported(request: object, runValue: object = run): Built {
    const built = build();
    vi.mocked(readPlanReportsRequest).mockReturnValue(
      loose({
        run: { runId: "r1", planId: null },
        ...request,
      }),
    );
    built.plans.readableRun.mockResolvedValue({
      run: runValue,
      startedBy: "starter",
      hiddenFields: [],
    });
    vi.mocked(hasReport).mockImplementation(
      (step) => (step as { id: string }).id !== "s3",
    );
    vi.mocked(stepReport).mockImplementation((reportedRun, step) =>
      loose({ id: (step as { id: string }).id }),
    );
    vi.mocked(runSummary).mockReturnValue("summary" as never);
    return built;
  }

  it("collects reports of steps and loop iterations", async () => {
    const built = reported({ stepId: null });
    const response = await built.operations.read(
      "u",
      "plans.run.reports.read",
      {},
    );
    expect(response.result).toEqual({
      run: "summary",
      reports: [
        { id: "s1" },
        { id: "s2" },
        { id: "s1", loopId: "l1", iteration: 1 },
      ],
      hiddenFields: [],
    });
  });

  it("limits the reports to one step", async () => {
    const built = reported({ stepId: "s2" });
    const response = await built.operations.read(
      "u",
      "plans.run.reports.read",
      {},
    );
    expect(response.result).toMatchObject({ reports: [{ id: "s2" }] });
  });

  it("tolerates a run without loops", async () => {
    const built = reported({ stepId: null }, { ...run, loops: undefined });
    const response = await built.operations.read(
      "u",
      "plans.run.reports.read",
      {},
    );
    expect(response.result).toMatchObject({
      reports: [{ id: "s1" }, { id: "s2" }],
    });
  });

  it("reports a missing step report as not found", async () => {
    const built = reported({ stepId: "s3" });
    await expect(
      built.operations.read("u", "plans.run.reports.read", {}),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("AgentPlanReadOperations", () => {
  it("refuses a response beyond the size budget", async () => {
    const built = build();
    vi.mocked(readPlanRunRequest).mockReturnValue(
      loose({
        runId: "r1",
        planId: null,
      }),
    );
    built.plans.readableRun.mockResolvedValue({
      run: {},
      startedBy: null,
      hiddenFields: [],
    });
    vi.mocked(runDetail).mockReturnValue("x".repeat(1_100_000) as never);
    await expect(
      built.operations.read("u", "plans.run.read", {}),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(starterOf).not.toHaveBeenCalled();
  });
});
