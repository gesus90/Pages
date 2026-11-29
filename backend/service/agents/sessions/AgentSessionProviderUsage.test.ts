import { beforeEach, describe, expect, it, vi } from "vitest";

import { UNKNOWN_CONTEXT } from "./AgentSessionUsage";
import {
  readCodexUsageReport,
  recordOpenCodeMessages,
} from "./AgentSessionProviderUsage";
import { openRouterPriceCatalog } from "./OpenRouterPriceCatalog";

import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { OpenCodeMessageUsage } from "@/backend/agents/cli/OpenCodeSessionUsage";
import type { AcpProviderId } from "@/definition/AgentConfiguration";
import type { AgentSessionTurnUsage } from "@/definition/AgentSessionJournal";
import type { AgentSessionEventInput } from "./AgentSessionJournal";
import type {
  AgentSessionAttemptRecord,
  AgentSessionStore,
} from "./AgentSessionStore";
import type { ProviderUsageHost } from "./AgentSessionProviderUsage";
import type { StoredOpenCodeUsage } from "./OpenCodeUsage";

const calculate = vi.hoisted(() => vi.fn());

vi.mock("./OpenRouterPriceCatalog", () => ({
  openRouterPriceCatalog: vi.fn(() => ({ calculate })),
}));

type RecordedEvent = Omit<AgentSessionEventInput, "turn"> & {
  readonly turn?: number;
};

function attemptOf(
  provider: AcpProviderId,
  overrides: Partial<AgentSessionAttemptRecord> = {},
): AgentSessionAttemptRecord {
  return {
    key: {
      planId: "plan-1",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "attempt-1",
    },
    userId: "user-1",
    provider,
    instanceId: "instance-1",
    groupId: null,
    state: "running",
    context: UNKNOWN_CONTEXT,
    confirmedModel: { value: null, source: null, reportedAt: null },
    confirmedReasoning: { value: null, source: null, reportedAt: null },
    workspace: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeOf(
  saveOpenCodeMessage?: AgentSessionStore["saveOpenCodeMessage"],
): AgentSessionStore {
  return {
    saveAttempt: vi.fn(() => Promise.resolve()),
    findAttempt: vi.fn(() => Promise.resolve(null)),
    appendEvents: vi.fn(() => Promise.resolve([])),
    readEvents: vi.fn(() =>
      Promise.resolve({ events: [], retainedFrom: null }),
    ),
    saveTurnUsage: vi.fn(() => Promise.resolve()),
    listRunUsage: vi.fn(() => Promise.resolve([])),
    saveMessage: vi.fn(() => Promise.resolve()),
    updateMessage: vi.fn(() => Promise.resolve(true)),
    listMessages: vi.fn(() => Promise.resolve([])),
    markUncertainDeliveries: vi.fn(() => Promise.resolve(0)),
    ...(saveOpenCodeMessage ? { saveOpenCodeMessage } : {}),
  };
}

interface HostDouble {
  readonly host: ProviderUsageHost;
  readonly events: RecordedEvent[];
  readonly writes: (() => Promise<void>)[];
  readonly store: AgentSessionStore;
}

function hostOf(
  attempt: AgentSessionAttemptRecord,
  store: AgentSessionStore,
): HostDouble {
  const events: RecordedEvent[] = [];
  const writes: (() => Promise<void>)[] = [];
  return {
    events,
    writes,
    store,
    host: {
      store,
      openCodeSnapshots: new Map(),
      current: () => attempt,
      turn: () => 4,
      clock: () => "2026-01-01T00:00:02.000Z",
      enqueue: (write) => {
        writes.push(write);
      },
      record: (event) => {
        events.push(event);
      },
    },
  };
}

const COUNTS = {
  inputTokens: 100,
  cacheReadTokens: 40,
  outputTokens: 20,
  reasoningTokens: 5,
};

function codexUpdate(report: unknown): SessionUpdate {
  return {
    sessionUpdate: "usage_update",
    used: 1,
    size: 2,
    _meta: { pagesCodexUsage: report },
  };
}

interface CodexReportDouble {
  readonly threadId: string;
  readonly totals: {
    readonly [key in keyof typeof COUNTS]: number | null;
  };
  readonly baseline: boolean;
  readonly model: string;
}

function codexReport(
  overrides: Partial<CodexReportDouble> = {},
): CodexReportDouble {
  return {
    threadId: "thread-1",
    totals: COUNTS,
    baseline: false,
    model: "gpt-5",
    ...overrides,
  };
}

describe("readCodexUsageReport", () => {
  it("ignores an update without a valid report", () => {
    const { host, writes, events } = hostOf(attemptOf("codex_cli"), storeOf());

    expect(
      readCodexUsageReport(host, {
        sessionUpdate: "usage_update",
        used: 1,
        size: 2,
      }),
    ).toBe(false);
    expect(readCodexUsageReport(host, codexUpdate({ threadId: "?" }))).toBe(
      false,
    );
    expect(writes).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it("stores the thread usage of a turn and records the update", async () => {
    const double = hostOf(
      attemptOf("codex_cli", {
        connectionId: "connection-1",
        agentId: "agent-1",
      }),
      storeOf(),
    );
    const report = codexReport();

    const isOwnTurn = readCodexUsageReport(double.host, codexUpdate(report));
    await double.writes[0]?.();

    expect(isOwnTurn).toBe(true);
    expect(double.events).toEqual([
      { kind: "usage", text: "Codex thread usage updated" },
    ]);
    const saved: AgentSessionTurnUsage | undefined = vi.mocked(
      double.store.saveTurnUsage,
    ).mock.calls[0]?.[0];
    expect(saved).toMatchObject({
      ...COUNTS,
      totalTokens: 120,
      cacheWriteTokens: null,
      inputIncludesCache: true,
      isPartial: false,
      attemptId: "attempt-1",
      turn: 4,
      provider: "codex_cli",
      model: "gpt-5",
      reportedAt: "2026-01-01T00:00:02.000Z",
      codex: { connectionId: "connection-1", agentId: "agent-1", report },
    });
  });

  it("does not record a baseline and leaves its turn to the native usage", async () => {
    const double = hostOf(attemptOf("codex_cli"), storeOf());

    const isOwnTurn = readCodexUsageReport(
      double.host,
      codexUpdate(codexReport({ baseline: true })),
    );
    await double.writes[0]?.();

    expect(isOwnTurn).toBe(false);
    expect(double.events).toHaveLength(0);
    expect(
      vi.mocked(double.store.saveTurnUsage).mock.calls[0]?.[0].codex,
    ).toMatchObject({ connectionId: "", agentId: "" });
  });

  it("marks a report without input or output as partial without a total", async () => {
    const double = hostOf(attemptOf("codex_cli"), storeOf());
    const nullInput = { ...COUNTS, inputTokens: null };
    const nullOutput = { ...COUNTS, outputTokens: null };

    readCodexUsageReport(
      double.host,
      codexUpdate(codexReport({ totals: nullInput })),
    );
    readCodexUsageReport(
      double.host,
      codexUpdate(codexReport({ totals: nullOutput })),
    );
    for (const write of double.writes) await write();

    for (const [usage] of vi.mocked(double.store.saveTurnUsage).mock.calls)
      expect(usage).toMatchObject({ totalTokens: null, isPartial: true });
  });
});

function messageOf(
  id: string,
  overrides: Partial<OpenCodeMessageUsage> = {},
): OpenCodeMessageUsage {
  return {
    id,
    sessionId: "native-1",
    model: "openrouter/free-model",
    inputTokens: 10,
    outputTokens: 5,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: 0.01,
    ...overrides,
  };
}

const CONTEXT = {
  pricingDirectory: "/prices",
  freeModelId: "openrouter/free-model",
  mapping: { a: "b" },
};

describe("recordOpenCodeMessages", () => {
  beforeEach(() => {
    calculate.mockReset();
    vi.mocked(openRouterPriceCatalog).mockClear();
  });

  it("stores nothing for a store without OpenCode messages", () => {
    const double = hostOf(attemptOf("opencode"), storeOf());

    recordOpenCodeMessages(double.host, [messageOf("m1")], CONTEXT);

    expect(double.writes).toHaveLength(0);
    expect(double.events).toHaveLength(0);
  });

  it("stores nothing for a provider that does not run on OpenCode", () => {
    const double = hostOf(
      attemptOf("codex_cli"),
      storeOf(() => Promise.resolve()),
    );

    recordOpenCodeMessages(double.host, [messageOf("m1")], CONTEXT);

    expect(double.writes).toHaveLength(0);
  });

  it("stores nothing for a reading without messages", () => {
    const double = hostOf(
      attemptOf("opencode"),
      storeOf(() => Promise.resolve()),
    );

    recordOpenCodeMessages(double.host, [], CONTEXT);

    expect(double.writes).toHaveLength(0);
    expect(double.events).toHaveLength(0);
  });
});

describe("recordOpenCodeMessages pricing", () => {
  beforeEach(() => {
    calculate.mockReset();
    vi.mocked(openRouterPriceCatalog).mockClear();
  });

  it("prices and stores one changed message in one write and event", async () => {
    const save = vi.fn((usage: StoredOpenCodeUsage) => {
      void usage;
      return Promise.resolve();
    });
    const double = hostOf(attemptOf("opencode"), storeOf(save));
    const price = { amount: 0, state: "free", priceAsOf: null };
    calculate.mockResolvedValue(price);

    recordOpenCodeMessages(double.host, [messageOf("m1")], CONTEXT);
    await double.writes[0]?.();

    expect(double.writes).toHaveLength(1);
    expect(double.events).toEqual([
      { kind: "usage", text: "OpenCode message m1 usage updated" },
    ]);
    expect(openRouterPriceCatalog).toHaveBeenCalledWith("/prices");
    expect(calculate).toHaveBeenCalledWith(
      messageOf("m1"),
      CONTEXT.mapping,
      true,
    );
    expect(save).toHaveBeenCalledWith({
      ...messageOf("m1"),
      attemptId: "attempt-1",
      turn: 4,
      price,
      reportedAt: "2026-01-01T00:00:02.000Z",
    });
  });

  it("reports several changed messages as one update and skips unchanged ones", async () => {
    const save = vi.fn((usage: StoredOpenCodeUsage) => {
      void usage;
      return Promise.resolve();
    });
    const double = hostOf(attemptOf("openrouter"), storeOf(save));
    calculate.mockResolvedValue({
      amount: 1,
      state: "catalog",
      priceAsOf: "x",
    });
    const first = messageOf("m1");

    recordOpenCodeMessages(double.host, [first], CONTEXT);
    recordOpenCodeMessages(
      double.host,
      [
        first,
        messageOf("m2", { model: "other" }),
        messageOf("m3", { model: null }),
      ],
      { ...CONTEXT, freeModelId: null },
    );
    await double.writes[1]?.();

    expect(double.events[1]?.text).toBe("OpenCode usage of 2 messages updated");
    expect(save).toHaveBeenCalledTimes(2);
    expect(calculate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "m2" }),
      CONTEXT.mapping,
      false,
    );
    expect(calculate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "m3" }),
      CONTEXT.mapping,
      false,
    );
  });

  it("does not treat another model as free", async () => {
    const save = vi.fn((usage: StoredOpenCodeUsage) => {
      void usage;
      return Promise.resolve();
    });
    const double = hostOf(attemptOf("opencode"), storeOf(save));
    calculate.mockResolvedValue({
      amount: 1,
      state: "catalog",
      priceAsOf: null,
    });

    recordOpenCodeMessages(
      double.host,
      [messageOf("m1", { model: "x" })],
      CONTEXT,
    );
    await double.writes[0]?.();

    expect(calculate).toHaveBeenCalledWith(
      expect.anything(),
      CONTEXT.mapping,
      false,
    );
  });
});
