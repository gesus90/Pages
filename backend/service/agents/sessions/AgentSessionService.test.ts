import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  FakeRecorder,
  firstRecorder,
} from "./AgentSessionServiceRecorderTestFixture";
import {
  KEY,
  attemptOf,
  dependenciesOf,
  runOf,
  serviceOf,
} from "./AgentSessionServiceTestFixture";

const m = vi.hoisted(() => ({
  codexRunUsage: vi.fn(),
  describeSessionModel: vi.fn(),
  isOpenCodeRunner: vi.fn(),
  listSessionAttempts: vi.fn(),
  requireSessionAttempt: vi.fn(),
  sessionStart: vi.fn(),
  antigravityAttempts: vi.fn(),
  nodeAttemptIds: vi.fn(),
  openCodeUsageView: vi.fn(),
  openRouterRunSummary: vi.fn(),
  selectedAttemptUsage: vi.fn(),
  decideContinuation: vi.fn(),
  antigravityUsage: vi.fn(),
  claudeNodeUsage: vi.fn(),
  sumTurnUsage: vi.fn(),
  withCatalogContextWindow: vi.fn(),
  readViewWorkspace: vi.fn(),
  describeSessionIdentity: vi.fn(),
  followRemoteSession: vi.fn(),
  legacySessionHistory: vi.fn(),
}));

vi.mock("../usage/CodexRunUsage", () => ({
  codexRunUsage: m.codexRunUsage,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentSessionAttempts", () => ({
  describeSessionModel: m.describeSessionModel,
  isOpenCodeRunner: m.isOpenCodeRunner,
  listSessionAttempts: m.listSessionAttempts,
  requireSessionAttempt: m.requireSessionAttempt,
  sessionStart: m.sessionStart,
}));
vi.mock("./AgentSessionRunUsage", () => ({
  antigravityAttempts: m.antigravityAttempts,
  nodeAttemptIds: m.nodeAttemptIds,
  openCodeUsageView: m.openCodeUsageView,
  openRouterRunSummary: m.openRouterRunSummary,
  selectedAttemptUsage: m.selectedAttemptUsage,
}));
vi.mock("./AgentSessionContinuation", () => ({
  decideContinuation: m.decideContinuation,
}));
vi.mock("./AntigravityUsage", () => ({
  antigravityUsage: m.antigravityUsage,
}));
vi.mock("./AgentSessionRecorder", async () => {
  const fixture = await import("./AgentSessionServiceRecorderTestFixture");
  return { AgentSessionRecorder: fixture.FakeRecorder };
});
vi.mock("./AgentSessionUsage", () => ({
  UNKNOWN_CONTEXT: { unknown: true },
  claudeNodeUsage: m.claudeNodeUsage,
  sumTurnUsage: m.sumTurnUsage,
  withCatalogContextWindow: m.withCatalogContextWindow,
}));
vi.mock("./AgentSessionWorkspace", () => ({ checkSessionWorkspace: vi.fn() }));
vi.mock("./AgentSessionViewWorkspace", () => ({
  readViewWorkspace: m.readViewWorkspace,
}));
vi.mock("./AgentSessionModelIdentity", () => ({
  describeSessionIdentity: m.describeSessionIdentity,
}));
vi.mock("./RemoteSessionFollower", () => ({
  followRemoteSession: m.followRemoteSession,
}));
vi.mock("./AgentSessionLegacyHistory", () => ({
  legacySessionHistory: m.legacySessionHistory,
}));

function turn(attemptId: string): { attemptId: string } {
  return { attemptId };
}

beforeEach(() => {
  vi.resetAllMocks();
  FakeRecorder.created.length = 0;
  m.requireSessionAttempt.mockReturnValue(attemptOf());
  m.nodeAttemptIds.mockReturnValue(new Set(["attempt"]));
  m.openRouterRunSummary.mockReturnValue({
    openRouterRunTotal: null,
    isOpenRouterRunIncomplete: false,
  });
  m.describeSessionModel.mockReturnValue("model");
  m.describeSessionIdentity.mockResolvedValue({
    contextWindow: 10,
    identity: "id",
  });
  m.readViewWorkspace.mockResolvedValue({ workspace: null, runBranch: null });
  m.withCatalogContextWindow.mockImplementation(
    (context: object, window: number) => ({ ...context, window }),
  );
  m.sumTurnUsage.mockImplementation((turns: unknown[]) => ({
    count: turns.length,
  }));
  m.codexRunUsage.mockReturnValue("codex");
  m.claudeNodeUsage.mockReturnValue("claude");
  m.decideContinuation.mockReturnValue("continuation");
  m.isOpenCodeRunner.mockImplementation(
    (runner: string) => runner === "opencode",
  );
  m.selectedAttemptUsage.mockReturnValue(null);
  m.antigravityAttempts.mockReturnValue({ attempts: [] });
  m.antigravityUsage.mockResolvedValue("antigravity");
});

describe("AgentSessionService.view", () => {
  it("composes a view of a plain attempt without stored data", async () => {
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.store.listRunUsage).mockResolvedValue([
      turn("attempt"),
      turn("other"),
    ] as unknown as never);
    const view = await service.view("user", KEY);
    expect(view).toMatchObject({
      key: KEY,
      provider: "codex",
      state: "starting",
      groupId: null,
      model: "model",
      identity: "id",
      context: { unknown: true, window: 10 },
      turns: [turn("attempt")],
      totals: { count: 1 },
      runTotals: { count: 2 },
      nodeTotals: { count: 1 },
      codexRunUsage: "codex",
      continuation: "continuation",
      messages: [],
      actions: {
        canSend: false,
        canCancelTurn: false,
        canCancelRun: true,
        canRecover: false,
      },
    });
    expect(view).not.toHaveProperty("claudeUsage");
    expect(view).not.toHaveProperty("referenceRate");
    expect(m.decideContinuation).toHaveBeenCalledWith(
      expect.objectContaining({ hasPlanCheckpoint: false, capabilities: null }),
    );
  });

  it("adds Claude usage, group and stored context", async () => {
    m.requireSessionAttempt.mockReturnValue(
      attemptOf({ groupId: "group" }, { runner: "claude_code" }),
    );
    const { service, dependencies } = serviceOf({
      hasPlanCheckpoint: async () => true,
    });
    vi.mocked(dependencies.store.findAttempt).mockResolvedValue({
      context: { stored: true },
      state: "running",
      workspace: { directory: "/w" },
    } as unknown as never);
    const view = await service.view("user", KEY);
    expect(view).toMatchObject({
      claudeUsage: "claude",
      groupId: "group",
      state: "running",
      context: { stored: true, window: 10 },
    });
    expect(m.readViewWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ stored: { directory: "/w" } }),
    );
    expect(m.decideContinuation).toHaveBeenCalledWith(
      expect.objectContaining({ hasPlanCheckpoint: true }),
    );
  });
});

describe("AgentSessionService.view of a live session", () => {
  it("reports a live running session with cancellable turn and recorded capabilities", async () => {
    m.sessionStart.mockReturnValue({
      key: KEY,
      instanceId: "instance",
      directory: null,
    });
    m.requireSessionAttempt.mockReturnValue(
      attemptOf({}, { continuationCapabilities: "record" }),
    );
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.store.findAttempt).mockResolvedValue({
      state: "running",
    } as unknown as never);
    service.listen({} as unknown as never, "instance");
    firstRecorder().capabilities = "recorder";
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn(), cancelTurn: vi.fn() },
    );
    const view = await service.view("user", KEY);
    expect(view.actions).toMatchObject({ canSend: true, canCancelTurn: true });
    expect(m.decideContinuation).toHaveBeenCalledWith(
      expect.objectContaining({
        isProcessAlive: true,
        capabilities: "recorder",
      }),
    );
    firstRecorder().capabilities = null;
    await service.view("user", KEY);
    expect(m.decideContinuation).toHaveBeenLastCalledWith(
      expect.objectContaining({ capabilities: "record" }),
    );
  });

  it("does not allow cancelling a live turn that cannot be cancelled", async () => {
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.store.findAttempt).mockResolvedValue({
      state: "running",
    } as unknown as never);
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn() },
    );
    const view = await service.view("user", KEY);
    expect(view.actions).toMatchObject({ canSend: true, canCancelTurn: false });
  });

  it("is not live once the run is no longer active", async () => {
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.runs.run).mockResolvedValue(runOf("succeeded"));
    service.offer(
      { attemptId: "attempt", instanceId: "instance" },
      { instruct: vi.fn() },
    );
    const view = await service.view("user", KEY);
    expect(view.actions.canSend).toBe(false);
    expect(view.actions.canCancelRun).toBe(false);
  });
});

describe("AgentSessionService.view usage", () => {
  it("reads OpenCode usage with and without stored messages and rate", async () => {
    m.requireSessionAttempt.mockReturnValue(
      attemptOf({}, { runner: "opencode" }),
    );
    m.openCodeUsageView.mockReturnValue({ openCode: "oc" });
    const bare = serviceOf();
    expect(await bare.service.view("user", KEY)).toMatchObject({
      openCode: "oc",
      referenceRate: null,
    });
    expect(m.openCodeUsageView).toHaveBeenCalledWith(
      expect.anything(),
      [],
      expect.objectContaining({ attemptId: "attempt", isRunning: false }),
    );
    const full = serviceOf({
      referenceRate: { current: async () => "rate" } as unknown as never,
    });
    (
      full.dependencies.store as { listRunOpenCodeMessages?: unknown }
    ).listRunOpenCodeMessages = async () => ["message"];
    expect(await full.service.view("user", KEY)).toMatchObject({
      referenceRate: "rate",
    });
    expect(m.openCodeUsageView).toHaveBeenLastCalledWith(
      expect.anything(),
      ["message"],
      expect.anything(),
    );
  });

  it("reads Antigravity usage with and without a rate", async () => {
    m.requireSessionAttempt.mockReturnValue(
      attemptOf({}, { runner: "antigravity" }),
    );
    const bare = serviceOf();
    expect(await bare.service.view("user", KEY)).toMatchObject({
      antigravity: "antigravity",
      referenceRate: null,
    });
    const rated = serviceOf({
      referenceRate: { current: async () => "rate" } as unknown as never,
      priceCatalog: { calculate: vi.fn() } as unknown as never,
    });
    expect(await rated.service.view("user", KEY)).toMatchObject({
      referenceRate: "rate",
    });
    expect(m.antigravityUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({ attemptId: "attempt" }),
    );
  });

  it("adds the selected attempt usage with the rate", async () => {
    m.selectedAttemptUsage.mockReturnValue({ attemptUsage: "usage" });
    const bare = serviceOf();
    expect(await bare.service.view("user", KEY)).toMatchObject({
      attemptUsage: "usage",
      referenceRate: null,
    });
    const rated = serviceOf({
      referenceRate: { current: async () => "rate" } as unknown as never,
    });
    expect(await rated.service.view("user", KEY)).toMatchObject({
      referenceRate: "rate",
    });
  });
});

describe("AgentSessionService view state", () => {
  async function stateOf(
    step: Record<string, unknown>,
    record: Record<string, unknown>,
    options: {
      stored?: string;
      run?: string;
      isWaiting?: boolean | undefined;
    } = {},
  ): Promise<string> {
    m.requireSessionAttempt.mockReturnValue(attemptOf(step, record));
    const { service, dependencies } = serviceOf({
      isWaitingForCapacity:
        options.isWaiting === undefined
          ? undefined
          : () => options.isWaiting === true,
    });
    vi.mocked(dependencies.runs.run).mockResolvedValue(
      runOf(options.run ?? "running"),
    );
    vi.mocked(dependencies.store.findAttempt).mockResolvedValue(
      options.stored === undefined
        ? null
        : ({ state: options.stored } as unknown as never),
    );
    return (await service.view("user", KEY)).state;
  }

  it("derives a legacy state without a stored attempt", async () => {
    expect(await stateOf({ status: "cancelled" }, {})).toBe("cancelled");
    expect(await stateOf({ status: "failed" }, {})).toBe("failed");
    expect(await stateOf({}, { endedAt: "t" })).toBe("ended");
    expect(await stateOf({ status: "succeeded" }, { endedAt: null })).toBe(
      "ended",
    );
    expect(await stateOf({}, { endedAt: null, startedAt: null })).toBe(
      "starting",
    );
    expect(await stateOf({}, { endedAt: null, startedAt: "t" })).toBe(
      "running",
    );
    expect(await stateOf({ status: "waiting" }, { endedAt: null })).toBe(
      "idle",
    );
  });

  it("waits for capacity only when the node waits and the host says so", async () => {
    expect(await stateOf({ status: "waiting" }, {}, { isWaiting: true })).toBe(
      "waiting_for_capacity",
    );
    expect(
      await stateOf(
        { status: "waiting" },
        { endedAt: null },
        { isWaiting: false },
      ),
    ).toBe("idle");
    expect(
      await stateOf(
        { status: "running" },
        { endedAt: null },
        { isWaiting: true },
      ),
    ).toBe("starting");
  });

  it("ends a stored active state once the run is over", async () => {
    expect(await stateOf({}, {}, { stored: "running", run: "failed" })).toBe(
      "ended",
    );
    expect(
      await stateOf(
        { status: "failed" },
        {},
        { stored: "idle", run: "failed" },
      ),
    ).toBe("failed");
    expect(await stateOf({}, {}, { stored: "failed", run: "failed" })).toBe(
      "failed",
    );
    expect(await stateOf({}, {}, { stored: "idle", run: "paused" })).toBe(
      "idle",
    );
  });
});

const page = { after: 3, limit: 50 };

function setup(options: {
  attempts?: unknown[];
  readable?: boolean;
  hidden?: boolean;
  run?: Record<string, unknown>;
}): ReturnType<typeof serviceOf> {
  const run = runOf("running", options.run);
  m.listSessionAttempts.mockReturnValue(
    options.attempts ?? [{ key: KEY, record: {}, isLegacy: false }],
  );
  const built = serviceOf();
  const { runs } = built.dependencies;
  vi.mocked(runs.run).mockResolvedValue(run);
  if (options.readable)
    (runs as { readableRun?: unknown }).readableRun = vi.fn(async () => ({
      run,
      isContentHidden: options.hidden ?? false,
    }));
  return built;
}

describe("AgentSessionService.history", () => {
  it("reads a journal page", async () => {
    const { service, dependencies } = setup({});
    vi.mocked(dependencies.journal.page).mockResolvedValue({
      events: [{ text: "x", isTruncated: true }],
    } as unknown as never);
    expect(await service.history("user", KEY, page)).toEqual({
      events: [{ text: "x", isTruncated: true }],
    });
    expect(dependencies.journal.page).toHaveBeenCalledWith(
      "attempt",
      3,
      50,
      page,
    );
  });

  it("reads the short record of a legacy attempt and hides text when readable", async () => {
    const legacy = { key: KEY, record: {}, isLegacy: true };
    m.legacySessionHistory.mockReturnValue({
      cursor: 1,
      events: [{ text: "secret", isTruncated: true }],
    });
    const { service } = setup({
      attempts: [legacy],
      readable: true,
      hidden: true,
    });
    expect(await service.history("user", KEY, page)).toEqual({
      cursor: 1,
      events: [{ text: "", isTruncated: false }],
    });
    expect(m.legacySessionHistory).toHaveBeenCalledWith(legacy, page);
  });

  it("rejects a run of another plan or another identifier", async () => {
    await expect(
      setup({ run: { planId: "other" } }).service.history("user", KEY, page),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
    await expect(
      setup({ run: { id: "other" } }).service.history("user", KEY, page),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });
});

describe("AgentSessionService.history of a recorded retry", () => {
  const retryAttempts = [
    {
      key: { ...KEY, attemptId: "first" },
      record: { retry: { attempts: [{ attemptId: "attempt" }] } },
    },
    { key: { ...KEY, stepId: "elsewhere" }, record: {} },
    { key: { ...KEY, attemptId: "bare" }, record: {} },
  ];
  const stored = {
    userId: "user",
    key: KEY,
  };

  it("reads the journal of a stored retry", async () => {
    const { service, dependencies } = setup({ attempts: retryAttempts });
    vi.mocked(dependencies.store.findAttempt).mockResolvedValue(
      stored as unknown as never,
    );
    await service.history("user", KEY, page);
    expect(dependencies.journal.page).toHaveBeenCalled();
  });

  it("rejects an unknown attempt", async () => {
    const { service } = setup({
      attempts: [{ key: { ...KEY, attemptId: "bare" }, record: {} }],
    });
    await expect(service.history("user", KEY, page)).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("reports a retry without stored history", async () => {
    const { service } = setup({ attempts: retryAttempts });
    await expect(service.history("user", KEY, page)).rejects.toMatchObject({
      code: "plan_history_unavailable",
    });
  });

  it.each([
    ["user", { userId: "other" }],
    ["plan", { key: { ...KEY, planId: "other" } }],
    ["run", { key: { ...KEY, runId: "other" } }],
    ["step", { key: { ...KEY, stepId: "other" } }],
    ["attempt", { key: { ...KEY, attemptId: "other" } }],
  ])("rejects a stored attempt of another %s", async (name, change) => {
    const { service, dependencies } = setup({ attempts: retryAttempts });
    vi.mocked(dependencies.store.findAttempt).mockResolvedValue({
      ...stored,
      ...change,
    } as unknown as never);
    await expect(service.history("user", KEY, page)).rejects.toBeInstanceOf(
      AgentError,
    );
  });
});

describe("AgentSessionService.follow", () => {
  const listener = vi.fn();

  it("follows the journal of a local attempt", async () => {
    const stop = vi.fn();
    const { service, dependencies } = serviceOf();
    vi.mocked(dependencies.journal.follow).mockResolvedValue(stop);
    expect(await service.follow("user", KEY, 4, listener)).toBe(stop);
    expect(dependencies.journal.follow).toHaveBeenCalledWith(
      "attempt",
      4,
      listener,
    );
  });

  it("polls the history of a remote or runner-owned attempt", async () => {
    const stop = vi.fn();
    m.followRemoteSession.mockImplementation(
      async (read: (c: number) => Promise<unknown>) => {
        await read(7);
        return stop;
      },
    );
    m.listSessionAttempts.mockReturnValue([
      { key: KEY, record: {}, isLegacy: false },
    ]);
    for (const attempt of [
      attemptOf({}, { runnerOwned: true }),
      attemptOf({ execution: { target: { kind: "remote" } } }, {}),
    ]) {
      m.requireSessionAttempt.mockReturnValue(attempt);
      const { service, dependencies } = serviceOf();
      expect(await service.follow("user", KEY, 4, listener)).toBeTypeOf(
        "function",
      );
      expect(dependencies.journal.page).toHaveBeenCalledWith(
        "attempt",
        7,
        200,
        { after: 7, limit: 200 },
      );
    }
  });

  it("builds on a dependency set without optional parts", () => {
    expect(dependenciesOf().clock?.()).toBe("now");
  });
});
