import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";
import { readOpenCodeNativeUsage } from "./OpenCodeNativeUsage";
import {
  OpenRouterPricing,
  chargeOpenRouterMessage,
} from "./OpenRouterPricing";
import { recordOpenCodeMessages } from "./AgentSessionProviderUsage";
import {
  attempt,
  createRecorder,
  doubles,
  events,
  resetDoubles,
} from "./AgentSessionRecorderTestFixture";

import type * as OpenRouterPricingModule from "./OpenRouterPricing";
import type { OpenCodeMessageUsage } from "@/backend/agents/cli/OpenCodeSessionUsage";
import type { OpenCodeNativeMessage } from "./OpenCodeNativeUsage";
import type { OpenRouterCharge } from "./OpenRouterPricing";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));
vi.mock("./AgentSessionProviderUsage", () => ({
  readCodexUsageReport: vi.fn(),
  recordOpenCodeMessages: vi.fn(),
}));
vi.mock("./OpenCodeNativeUsage", () => ({ readOpenCodeNativeUsage: vi.fn() }));
vi.mock("./OpenRouterPricing", async (importOriginal) => ({
  ...(await importOriginal<typeof OpenRouterPricingModule>()),
  chargeOpenRouterMessage: vi.fn(),
}));

const CALLS = {
  calls: 2,
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 3,
};

beforeEach(() => {
  resetDoubles();
  vi.mocked(recordOpenCodeMessages).mockReset();
  vi.mocked(readOpenCodeNativeUsage).mockReset().mockReturnValue([]);
  vi.mocked(chargeOpenRouterMessage).mockReset();
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(logDiagnostic).mockReset();
});

describe("AgentSessionRecorder Antigravity usage", () => {
  it("ignores the calls of other providers", async () => {
    createRecorder().antigravityCalls(CALLS);
    await Promise.resolve();
    expect(doubles.saveTurnUsage).not.toHaveBeenCalled();
  });

  it("stores the live count and announces it", async () => {
    const saveUsage = vi.fn().mockResolvedValue(undefined);
    const recorder = createRecorder({ provider: "antigravity" }, { saveUsage });
    recorder.antigravityCalls(CALLS);
    await recorder.drained();
    expect(saveUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "antigravity",
        inputTokens: 10,
        cacheWriteTokens: null,
        isPartial: true,
      }),
    );
    expect(events()).toEqual([
      {
        kind: "usage",
        turn: 1,
        text: "Antigravity usage read from 2 model call(s)",
      },
    ]);
  });

  it("stores the live count through the store by default", async () => {
    const recorder = createRecorder({ provider: "antigravity" });
    recorder.antigravityCalls(CALLS);
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenCalledTimes(1);
  });

  it("lets the answer's sum replace the live count and checks it", async () => {
    const recorder = createRecorder({ provider: "antigravity" });
    recorder.antigravityCalls(CALLS);
    recorder.prompted({
      inputTokens: 10,
      outputTokens: 5,
      cachedReadTokens: 3,
      totalTokens: 18,
    });
    await recorder.drained();
    expect(events().map((event) => event.text)).toContain(
      "Antigravity prompt usage matches its 2 model call(s)",
    );
    expect(doubles.saveTurnUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({ inputTokens: 10, isPartial: false }),
    );
  });

  it("reports the counts that differ from the calls", async () => {
    const recorder = createRecorder({ provider: "antigravity" });
    recorder.antigravityCalls(CALLS);
    recorder.prompted({ inputTokens: 11, outputTokens: 5, totalTokens: 19 });
    await recorder.drained();
    expect(events().map((event) => event.text)).toContain(
      "Antigravity prompt usage differs from its 2 model call(s): input 11 reported, 10 read; cache read missing reported, 3 read",
    );
  });

  it("keeps the live count when the answer has no counts", async () => {
    const recorder = createRecorder({ provider: "antigravity" });
    recorder.antigravityCalls(CALLS);
    recorder.prompted(null);
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({ inputTokens: 10, totalTokens: null }),
    );
  });

  it("drops live calls that belong to another turn or attempt", async () => {
    const recorder = createRecorder({ provider: "antigravity" });
    recorder.antigravityCalls(CALLS);
    recorder.bind(
      attempt({
        provider: "antigravity",
        key: { planId: "p", runId: "r", stepId: "s", attemptId: "a2" },
      }),
    );
    recorder.prompted(null);
    recorder.antigravityCalls(CALLS);
    recorder.prompted(null);
    recorder.prompted(null);
    await recorder.drained();
    expect(doubles.saveTurnUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({ inputTokens: null, inputIncludesCache: null }),
    );
  });
});

describe("AgentSessionRecorder OpenCode messages", () => {
  it("hands the messages to the provider reader", () => {
    const messages: readonly OpenCodeMessageUsage[] = [];
    createRecorder({ provider: "opencode" }).openCodeMessages(
      messages,
      "dir",
      null,
      { a: "b" },
    );
    const [host, passed, context] =
      vi.mocked(recordOpenCodeMessages).mock.lastCall ?? [];
    expect(host?.openCodeSnapshots).toBeInstanceOf(Map);
    expect(passed).toBe(messages);
    expect(context).toEqual({
      pricingDirectory: "dir",
      freeModelId: null,
      mapping: { a: "b" },
    });
  });

  it("gives the reader access to the recorder", async () => {
    const recorder = createRecorder({ provider: "opencode" });
    recorder.openCodeMessages([], "dir", null, {});
    const host = vi.mocked(recordOpenCodeMessages).mock.calls[0]?.[0];
    expect(host?.current()).toBe(recorder.current);
    expect(host?.turn()).toBe(1);
    expect(host?.clock()).toBe("2026-01-01T00:00:00.000Z");
    host?.record({ kind: "usage", text: "from host" });
    host?.enqueue(() => doubles.saveAttempt(recorder.current));
    await recorder.drained();
    expect(events().map((event) => event.text)).toEqual(["from host"]);
    expect(doubles.saveAttempt).toHaveBeenCalledTimes(2);
  });
});

const NATIVE: OpenCodeNativeMessage = {
  sessionId: "s",
  messageId: "m1",
  model: "openrouter/x",
  tokens: { input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 },
  nativeCost: 0.5,
};

const CHARGE: OpenRouterCharge = {
  state: "known",
  amount: 0.5,
  prices: {
    prompt: 1,
    completion: 1,
    internalReasoning: 1,
    inputCacheRead: 1,
    inputCacheWrite: 1,
  },
  pricedAt: "then",
};

function openRouterRecorder(
  options: Parameters<typeof createRecorder>[1] = {},
): ReturnType<typeof createRecorder> {
  return createRecorder(
    { provider: "opencode", requestedModel: "openrouter/x" },
    options,
  );
}

async function startedPricing(fetchedAt: string): Promise<OpenRouterPricing> {
  const pricing = new OpenRouterPricing({
    load: () => Promise.resolve({ fetchedAt, prices: {} }),
    save: () => Promise.resolve(),
  });
  await pricing.start();
  return pricing;
}

describe("AgentSessionRecorder native OpenRouter usage", () => {
  it("reads nothing for other models or a store without the writer", async () => {
    await createRecorder().nativeUsage("s", "home");
    await createRecorder({ provider: "opencode" }).nativeUsage("s", "home");
    await openRouterRecorder({ hasOpenRouterStore: false }).nativeUsage(
      "s",
      "home",
    );
    expect(readOpenCodeNativeUsage).not.toHaveBeenCalled();
  });

  it("stores each new message with its charge and price stand", async () => {
    const fetchedAt = new Date().toISOString();
    vi.mocked(readOpenCodeNativeUsage).mockReturnValue([NATIVE]);
    vi.mocked(chargeOpenRouterMessage).mockReturnValue(CHARGE);
    const recorder = openRouterRecorder({
      pricing: await startedPricing(fetchedAt),
    });
    await recorder.nativeUsage("s", "home");
    await recorder.drained();
    expect(readOpenCodeNativeUsage).toHaveBeenCalledWith("home", "s");
    expect(chargeOpenRouterMessage).toHaveBeenCalledWith(
      "openrouter/x",
      NATIVE.tokens,
      { fetchedAt, prices: {} },
    );
    expect(doubles.saveOpenRouterUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "m1",
        attemptId: "a1",
        costAmount: 0.5,
        costState: "known",
        priceSnapshot: JSON.stringify(CHARGE.prices),
        reportedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    expect(events().map((event) => event.text)).toEqual([
      "OpenRouter usage m1",
    ]);
  });

  it("prices without a catalog and skips messages already stored", async () => {
    vi.mocked(readOpenCodeNativeUsage).mockReturnValue([NATIVE]);
    vi.mocked(chargeOpenRouterMessage).mockReturnValue({
      state: "unknown",
      amount: null,
      prices: null,
      pricedAt: null,
    });
    doubles.saveOpenRouterUsage.mockResolvedValueOnce(false);
    const recorder = openRouterRecorder();
    await recorder.nativeUsage("s", "home");
    expect(chargeOpenRouterMessage).toHaveBeenCalledWith(
      "openrouter/x",
      NATIVE.tokens,
      null,
    );
    await recorder.nativeUsage("s", "home");
    await recorder.drained();
    expect(doubles.saveOpenRouterUsage).toHaveBeenCalledTimes(2);
    expect(doubles.saveOpenRouterUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({ priceSnapshot: null, costAmount: null }),
    );
    expect(events()).toHaveLength(1);
  });

  it("notes a catalog cost that differs from the reported one", async () => {
    vi.mocked(readOpenCodeNativeUsage).mockReturnValue([
      NATIVE,
      { ...NATIVE, messageId: "m2", nativeCost: null },
      { ...NATIVE, messageId: "m3", nativeCost: 0.5 + 1e-10 },
      { ...NATIVE, messageId: "m4", nativeCost: 0.75 },
    ]);
    vi.mocked(chargeOpenRouterMessage).mockReturnValue(CHARGE);
    const recorder = openRouterRecorder();
    await recorder.nativeUsage("s", "home");
    await recorder.drained();
    expect(events().filter((event) => event.kind === "status")).toEqual([
      {
        kind: "status",
        text: "OpenRouter catalog cost $0.5 differs from OpenCode $0.75 for m4",
        turn: 1,
      },
    ]);
  });

  it("logs an unreadable native database and reads nothing", async () => {
    const failure = new Error("locked");
    vi.mocked(readOpenCodeNativeUsage).mockImplementation(() => {
      throw failure;
    });
    const recorder = openRouterRecorder();
    await recorder.nativeUsage("s", "home");
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentSessionRecorder",
      failure,
    );
    expect(doubles.saveOpenRouterUsage).not.toHaveBeenCalled();
  });
});

describe("AgentSessionRecorder write queue", () => {
  it("fails the drain after a write failed and logs the cause", async () => {
    const failure = new Error("disk");
    doubles.append.mockRejectedValueOnce(failure);
    const recorder = createRecorder();
    recorder.note({ kind: "status", text: "one" });
    await expect(recorder.drained()).rejects.toMatchObject({
      code: "plan_history_unavailable",
    });
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentSessionRecorder",
      failure,
    );
    expect(logDiagnostic).toHaveBeenCalledWith(
      "AgentSessionRecorder",
      "warn",
      "PageAgentCLI could not store a session entry",
      failure,
    );
    recorder.note({ kind: "status", text: "dropped" });
    await expect(recorder.settled()).rejects.toMatchObject({
      code: "plan_history_unavailable",
    });
    expect(doubles.append).toHaveBeenCalledTimes(1);
  });

  it("fails the history when too many writes wait", async () => {
    let release: () => void = () => undefined;
    doubles.saveAttempt.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const recorder = createRecorder();
    for (let index = 0; index < 64; index += 1)
      recorder.note({ kind: "status", text: `note ${String(index)}` });
    release();
    await expect(recorder.drained()).rejects.toMatchObject({
      code: "plan_history_unavailable",
    });
    expect(doubles.append).toHaveBeenCalledTimes(63);
  });
});
