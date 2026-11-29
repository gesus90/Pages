import { vi } from "vitest";

import { AgentToolUpdateSearch } from "./AgentToolUpdateSearch";

import type { AgentToolRelease, AgentToolStorage } from "./AgentToolContracts";
import type { AgentToolDefinition } from "./AgentToolRegistry";
import type {
  AgentToolReleaseCheck,
  AgentToolReleaseOutcome,
} from "./AgentToolReleaseCheck";
import type { AgentToolUpdateSearchOptions } from "./AgentToolUpdateSearch";

/** The fixed clock the update search tests run on. */
export const SEARCH_NOW = Date.parse("2026-03-01T12:00:00.000Z");

/** A resolved release of one version. */
export function releaseOf(
  version: string,
  dependencies: Record<string, string> = {},
): AgentToolRelease {
  return { version, integrity: null, archiveUrl: null, dependencies };
}

/** A successful outcome of one version. */
export function okOutcome(
  version: string,
  dependencies: Record<string, string> = {},
): AgentToolReleaseOutcome {
  return { ok: true, release: releaseOf(version, dependencies) };
}

type Latest = (
  tool: AgentToolDefinition,
  signal: AbortSignal,
) => Promise<AgentToolReleaseOutcome>;
type Resolve = (
  tool: AgentToolDefinition,
  version: string | null,
  signal: AbortSignal,
) => Promise<AgentToolReleaseOutcome>;
type NewestInRange = (
  tool: AgentToolDefinition,
  range: string,
  signal: AbortSignal,
) => Promise<AgentToolReleaseOutcome>;

/** A release check double that answers every tool with a fixed version. */
export interface ReleaseDoubles {
  readonly check: AgentToolReleaseCheck;
  readonly latest: ReturnType<typeof vi.fn<Latest>>;
  readonly resolve: ReturnType<typeof vi.fn<Resolve>>;
  readonly newestInRange: ReturnType<typeof vi.fn<NewestInRange>>;
}

/** Builds the release check double; `latest` answers `1.2.3` and `resolve` the requested version until a test changes them; `newestInRange` needs an answer from the test. */
export function releaseDoubles(): ReleaseDoubles {
  const latest = vi
    .fn<Latest>()
    .mockImplementation(() => Promise.resolve(okOutcome("1.2.3")));
  const resolve = vi
    .fn<Resolve>()
    .mockImplementation((_, version) =>
      Promise.resolve(okOutcome(String(version))),
    );
  const newestInRange = vi.fn<NewestInRange>();
  const check = {
    latest,
    resolve,
    newestInRange,
  } as unknown as AgentToolReleaseCheck;
  return { check, latest, resolve, newestInRange };
}

/** The storage methods the update search uses. */
export type SearchStorage = NonNullable<
  AgentToolUpdateSearchOptions["storage"]
>;

/** Persistence double that records every write. */
export interface StorageDoubles {
  readonly storage: SearchStorage;
  readonly lock: ReturnType<
    typeof vi.fn<NonNullable<AgentToolStorage["lock"]>>
  >;
  readonly release: ReturnType<typeof vi.fn<() => Promise<void>>>;
  readonly read: ReturnType<
    typeof vi.fn<NonNullable<AgentToolStorage["readUpdateSearch"]>>
  >;
  readonly write: ReturnType<
    typeof vi.fn<NonNullable<AgentToolStorage["writeUpdateSearch"]>>
  >;
}

/** Builds a storage double whose lock is free and whose snapshot is empty. */
export function storageDoubles(): StorageDoubles {
  const release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const lock = vi
    .fn<NonNullable<AgentToolStorage["lock"]>>()
    .mockResolvedValue(release);
  const read = vi
    .fn<NonNullable<AgentToolStorage["readUpdateSearch"]>>()
    .mockResolvedValue(null);
  const write = vi
    .fn<NonNullable<AgentToolStorage["writeUpdateSearch"]>>()
    .mockResolvedValue(undefined);
  const isLocked = vi.fn().mockResolvedValue(false);
  const storage: SearchStorage = {
    lock,
    isLocked,
    readUpdateSearch: read,
    writeUpdateSearch: write,
  };
  return { storage, lock, release, read, write };
}

/** An update search on the fixed clock. */
export function searchOn(
  check: AgentToolReleaseCheck,
  storage?: SearchStorage,
): AgentToolUpdateSearch {
  return new AgentToolUpdateSearch(check, {
    ...(storage ? { storage } : {}),
    now: () => SEARCH_NOW,
  });
}
