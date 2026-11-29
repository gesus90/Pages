import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  isStableConnection,
  runnerConnectionView,
  runnerTools,
} from "./RunnerConnectionFacts";

import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RemoteConnectionView } from "@/definition/RemoteConnection";
import type { ToolInventory } from "@/definition/RemoteSetup";
import type { RunnerState } from "@/definition/RunnerProtocol";

const NOW = new Date("2026-01-01T00:00:10.000Z");
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const reportedTools: ToolInventory[] = [{ tool: "codex", version: "1" }];
const catalogTools: ToolInventory[] = [{ tool: "claude", version: "2" }];

function connection(
  overrides: Partial<RemoteConnectionView> = {},
): RemoteConnectionView {
  return {
    id: "c1",
    name: "Server",
    host: "example.org",
    port: 22,
    username: "pages",
    authMethod: "key",
    departmentId: "d1",
    departmentName: "Dept",
    hostKey: { algorithm: "ssh-ed25519", key: "AAAA", fingerprint: "SHA256:x" },
    allowedRoots: [],
    lastCheck: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      stage: null,
      code: null,
    },
    isChecking: false,
    session: {
      status: "connected",
      attempts: 0,
      maximumAttempts: 5,
      nextAttemptAt: null,
      cause: null,
      connectedAt: "2026-01-01T00:00:00.000Z",
    },
    workspaceCount: 0,
    revision: 3,
    canManage: true,
    canOpenConsole: true,
    storedSecrets: null,
    ...overrides,
  };
}

function record(state: Partial<RunnerState> = {}, revision = 3): RunnerRecord {
  return {
    connectionId: "c1",
    runnerId: "r1",
    tokenHash: "h",
    connectionRevision: revision,
    state: {
      version: 1,
      sessionId: SESSION_ID,
      sequence: 0,
      lastEventId: null,
      jobs: [],
      ...state,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("isStableConnection", () => {
  it("accepts a checked connection that stayed up for five seconds", () => {
    expect(isStableConnection(connection())).toBe(true);
  });

  it.each([
    [
      "disconnected",
      { session: { ...connection().session, status: "reconnecting" } },
    ],
    ["without host key", { hostKey: null }],
    ["checking", { isChecking: true }],
    ["without a check", { lastCheck: null }],
    [
      "failed check",
      { lastCheck: { checkedAt: "x", stage: null, code: "timeout" } },
    ],
    [
      "too young",
      {
        session: {
          ...connection().session,
          connectedAt: "2026-01-01T00:00:08.000Z",
        },
      },
    ],
    [
      "without connection time",
      { session: { ...connection().session, connectedAt: null } },
    ],
  ])("rejects a connection that is %s", (label, override) => {
    expect(
      isStableConnection(connection(override as Partial<RemoteConnectionView>)),
    ).toBe(false);
  });
});

describe("runnerTools", () => {
  it("returns reported or catalog tools depending on the protocol", () => {
    expect(runnerTools(null, reportedTools)).toBeNull();
    expect(runnerTools(record(), reportedTools)).toBe(reportedTools);
    expect(runnerTools(record(), undefined)).toBeNull();
    expect(
      runnerTools(
        record({
          communicationVersion: 1,
          catalog: {
            generation: 1,
            checkedAt: NOW.toISOString(),
            isComplete: true,
            areToolsComplete: true,
            interpreters: [],
            tools: catalogTools,
            removedInterpreterIds: [],
          },
        }),
        reportedTools,
      ),
    ).toBe(catalogTools);
    expect(
      runnerTools(record({ communicationVersion: 1 }), reportedTools),
    ).toBeNull();
  });
});

describe("runnerConnectionView", () => {
  const facts = {
    outputJournalVersion: 2 as const,
    isOnline: true,
    tools: reportedTools,
  };

  it("projects a paired online runner", () => {
    const view = runnerConnectionView(
      connection(),
      record({
        runnerVersion: "1.25.4",
        communicationVersion: 1,
        executionControlVersion: 1,
        cgroupVersion: 1,
      }),
      facts,
    );

    expect(view).toMatchObject({
      connectionId: "c1",
      endpoint: "pages@example.org:22",
      checkedAt: "2026-01-01T00:00:00.000Z",
      isStable: true,
      runnerId: "r1",
      needsPairing: false,
      isOnline: true,
      outputJournalVersion: 2,
      runnerVersion: "1.25.4",
      communicationVersion: 1,
      canFreezeExecution: true,
    });
  });

  it("asks for pairing when the revision changed", () => {
    const view = runnerConnectionView(connection(), record({}, 1), facts);

    expect(view).toMatchObject({
      needsPairing: true,
      isOnline: false,
      tools: null,
      canFreezeExecution: false,
    });
  });

  it("projects a connection without any runner", () => {
    const view = runnerConnectionView(connection({ lastCheck: null }), null, {
      ...facts,
      isOnline: false,
    });

    expect(view).toMatchObject({
      checkedAt: null,
      runnerId: null,
      needsPairing: false,
      runnerVersion: null,
      communicationVersion: null,
      canFreezeExecution: false,
    });
  });
});
