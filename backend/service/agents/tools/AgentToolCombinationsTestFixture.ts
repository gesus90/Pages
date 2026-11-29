import { vi } from "vitest";

import { AgentToolCombinations } from "./AgentToolCombinations";
import { AgentToolOperationLog } from "./AgentToolOperationLog";
import { agentToolDefinition } from "./AgentToolRegistry";
import { AgentToolReleaseCheck } from "./AgentToolReleaseCheck";
import { AgentToolStates } from "./AgentToolStates";
import { AgentToolUpdateSearch } from "./AgentToolUpdateSearch";

import type { AgentToolCombinationHost } from "./AgentToolCombinations";
import type { AgentToolActivated } from "./AgentToolActivation";
import type {
  AgentToolHealth,
  AgentToolLocation,
  AgentToolRelease,
  AgentToolStorage,
} from "./AgentToolContracts";
import type { AgentToolState } from "./AgentToolStates";
import type {
  AgentToolId,
  AgentToolReleaseView,
  AgentToolUpdateState,
} from "@/definition/AgentTools";

/** Test double. */
export const READY: AgentToolHealth = {
  status: "ready",
  diagnostic: "ready",
  version: "1.0.0",
};

/** Test double. */
export function location(
  file: string,
  overrides: Partial<AgentToolLocation> = {},
): AgentToolLocation {
  return {
    file,
    source: "managed",
    release: `/r/${file}`,
    version: "1.0.0",
    ...overrides,
  };
}

/** Test double. */
export function release(version: string): AgentToolRelease {
  return { version, integrity: null, archiveUrl: null, dependencies: {} };
}

/** Test double. */
export function state(
  loc: AgentToolLocation | null,
  health: AgentToolHealth = READY,
): AgentToolState {
  return { location: loc, health, dependency: null, checkedAt: "now" };
}

/** Test double. */
export function storage(
  lock?: AgentToolStorage["lock"],
  currentPair?: AgentToolStorage["currentPair"],
): AgentToolStorage {
  return {
    root: "/root",
    home: vi.fn(),
    current: vi.fn(),
    candidate: vi.fn(),
    activate: vi.fn(),
    previous: vi.fn(),
    discard: vi.fn(),
    remove: vi.fn(),
    readEnabled: vi.fn(),
    writeEnabled: vi.fn(),
    lock,
    currentPair,
  };
}

/** Test double. */
export interface Fixture {
  readonly host: AgentToolCombinationHost;
  readonly states: AgentToolStates;
  readonly updates: AgentToolUpdateSearch;
  readonly operations: AgentToolOperationLog;
  readonly release: ReturnType<typeof vi.fn>;
  readonly lock: ReturnType<typeof vi.fn>;
  readonly controller: AbortController;
  readonly combinations: AgentToolCombinations;
}

/** Test double. */
export function fixture(withLock = true): Fixture {
  const states = new AgentToolStates();
  const updates = new AgentToolUpdateSearch(
    new AgentToolReleaseCheck(vi.fn<typeof fetch>()),
  );
  const operations = new AgentToolOperationLog();
  const releaseLock = vi.fn(() => Promise.resolve());
  const lock = vi.fn(() => Promise.resolve(releaseLock));
  const controller = new AbortController();
  const host: AgentToolCombinationHost = {
    files: storage(withLock ? lock : undefined),
    installer: { install: vi.fn() },
    health: { check: vi.fn() },
    updates,
    operations,
    states,
    signal: controller.signal,
    inspect: vi.fn(() => Promise.resolve()),
    ready: vi.fn(() => Promise.resolve()),
    dependenciesReady: vi.fn(() => Promise.resolve()),
    exclusive: vi.fn((...[, operation]: [AgentToolId, () => Promise<void>]) =>
      operation(),
    ),
    published: vi.fn((...[, loc]: [unknown, AgentToolLocation]) =>
      Promise.resolve(loc),
    ),
  };
  return {
    host,
    states,
    updates,
    operations,
    release: releaseLock,
    lock,
    controller,
    combinations: new AgentToolCombinations(host),
  };
}

/** Test double. */
export function activated(
  id: AgentToolId,
  loc: AgentToolLocation,
): AgentToolActivated {
  return { tool: agentToolDefinition(id), location: loc, health: READY };
}

/** A release view with only its state set. */
export function releaseView(value: AgentToolUpdateState): AgentToolReleaseView {
  return {
    state: value,
    latestVersion: null,
    targetVersion: null,
    source: null,
    checkedAt: null,
  };
}
