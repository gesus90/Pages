import { vi } from "vitest";

import { AgentSessionJournal } from "./AgentSessionJournal";
import { AgentSessionRecorder } from "./AgentSessionRecorder";

import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type {
  AgentSessionEvent,
  AgentSessionTurnUsage,
} from "@/definition/AgentSessionJournal";
import type { OpenRouterPricing } from "./OpenRouterPricing";
import type {
  AgentSessionAttemptRecord,
  AgentSessionStore,
} from "./AgentSessionStore";
import type { AgentSessionEventInput } from "./AgentSessionJournal";

/** The time every recorder of the tests reads. */
export const NOW = "2026-01-01T00:00:00.000Z";

/** The storage doubles every recorder of the tests writes to. */
export const doubles = {
  append:
    vi.fn<
      (
        attemptId: string,
        inputs: readonly AgentSessionEventInput[],
      ) => Promise<readonly AgentSessionEvent[]>
    >(),
  saveAttempt: vi.fn<AgentSessionStore["saveAttempt"]>(),
  saveTurnUsage: vi.fn<AgentSessionStore["saveTurnUsage"]>(),
  saveOpenRouterUsage: vi.fn<(usage: unknown) => Promise<boolean>>(),
};

/** A journal that hands the appended events to the `append` double. */
class RecordingJournal extends AgentSessionJournal {
  /** Records the inputs instead of storing them. */
  public override async append(
    attemptId: string,
    inputs: readonly AgentSessionEventInput[],
  ): Promise<readonly AgentSessionEvent[]> {
    return doubles.append(attemptId, inputs);
  }
}

/** A store whose writes go to the doubles; the other methods are not used by a recorder. */
function createStore(hasOpenRouterStore: boolean): AgentSessionStore {
  return {
    saveAttempt: doubles.saveAttempt,
    saveTurnUsage: doubles.saveTurnUsage,
    ...(hasOpenRouterStore
      ? { saveOpenRouterUsage: doubles.saveOpenRouterUsage }
      : {}),
    findAttempt: vi.fn(),
    appendEvents: vi.fn(),
    readEvents: vi.fn(),
    listRunUsage: vi.fn(),
    saveMessage: vi.fn(),
    updateMessage: vi.fn(),
    listMessages: vi.fn(),
    markUncertainDeliveries: vi.fn(),
  };
}

/** An attempt of a Claude Code step with every value unknown. */
export function attempt(
  fields: Partial<AgentSessionAttemptRecord> = {},
): AgentSessionAttemptRecord {
  return {
    key: { planId: "p", runId: "r", stepId: "s", attemptId: "a1" },
    userId: "u",
    provider: "claude_code",
    instanceId: "i",
    groupId: null,
    state: "running",
    context: {
      contextUsed: null,
      contextLimit: null,
      percent: null,
      source: null,
      reportedAt: null,
    },
    confirmedModel: { value: null, source: null, reportedAt: null },
    confirmedReasoning: { value: null, source: null, reportedAt: null },
    workspace: null,
    updatedAt: NOW,
    ...fields,
  };
}

/** A recorder on the storage doubles with a fixed clock. */
export function createRecorder(
  fields: Partial<AgentSessionAttemptRecord> = {},
  options: {
    saveUsage?: (usage: AgentSessionTurnUsage) => Promise<void>;
    pricing?: OpenRouterPricing;
    hasClock?: boolean;
    hasOpenRouterStore?: boolean;
  } = {},
): AgentSessionRecorder {
  const { hasClock = true, hasOpenRouterStore = true, ...rest } = options;
  const store = createStore(hasOpenRouterStore);
  return new AgentSessionRecorder(
    {
      journal: new RecordingJournal(store),
      store,
      ...(hasClock ? { clock: () => NOW } : {}),
      ...rest,
    },
    attempt(fields),
  );
}

/** Resets every double to a store that succeeds. */
export function resetDoubles(): void {
  doubles.append.mockReset().mockResolvedValue([]);
  doubles.saveAttempt.mockReset().mockResolvedValue(undefined);
  doubles.saveTurnUsage.mockReset().mockResolvedValue(undefined);
  doubles.saveOpenRouterUsage.mockReset().mockResolvedValue(true);
}

/** Every event the recorders appended so far, in order. */
export function events(): AgentSessionEventInput[] {
  return doubles.append.mock.calls.flatMap(([, inputs]) => [...inputs]);
}

/** An update that streams a piece of the answer. */
export function messageChunk(text: string): SessionUpdate {
  return {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  };
}

/** An update that streams a piece of the thought. */
export function thoughtChunk(text: string): SessionUpdate {
  return {
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text },
  };
}
