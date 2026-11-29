import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolReadinessError } from "./AgentToolReadinessError";
import { agentToolDefinition } from "./AgentToolRegistry";
import { AgentToolUpdateSearch } from "./AgentToolUpdateSearch";
import {
  SEARCH_NOW,
  okOutcome,
  releaseDoubles,
  releaseOf,
  searchOn,
  storageDoubles,
} from "./AgentToolUpdateSearchFixture";

import type { AgentToolId } from "@/definition/AgentTools";
import type {
  AgentToolReleaseRecord,
  AgentToolUpdateSearchSnapshot,
} from "./AgentToolContracts";
import type { AgentToolReleaseOutcome } from "./AgentToolReleaseCheck";
import type { AgentToolActiveRelease } from "./AgentToolUpdateSearch";

const SIGNAL = new AbortController().signal;
const NOW_ISO = new Date(SEARCH_NOW).toISOString();
const HOUR = 3_600_000;

function record(
  version: string | null,
  checkedAt = NOW_ISO,
): AgentToolReleaseRecord {
  const release = version === null ? null : releaseOf(version);
  return { checkedAt, latest: release, target: release, failure: null };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("AgentToolUpdateSearch restore and clock", () => {
  it("restores without storage and uses the system clock by default", async () => {
    const search = new AgentToolUpdateSearch(releaseDoubles().check);
    await search.restore();
    expect(search.searchedAt()).toBeNull();
    expect(search.isDue(1)).toBe(true);
  });

  it("restores a persisted snapshot once", async () => {
    const { storage, read } = storageDoubles();
    const records: Record<string, AgentToolReleaseRecord | undefined> = {
      codex: record("0.170.0"),
      node: undefined,
      bogus: record("1.0.0"),
    };
    read.mockResolvedValue({ version: 1, searchedAt: NOW_ISO, records });
    const search = searchOn(releaseDoubles().check, storage);
    await search.restore();
    await search.restore();
    expect(read).toHaveBeenCalledOnce();
    expect(search.searchedAt()).toBe(NOW_ISO);
    expect(search.target("codex")?.version).toBe("0.170.0");
    expect(search.hasSearched("node")).toBe(false);
  });

  it("treats a restored record without a target as a failed check", async () => {
    const { storage, read } = storageDoubles();
    read.mockResolvedValue({
      version: 1,
      searchedAt: NOW_ISO,
      records: {
        node: { checkedAt: NOW_ISO, latest: null, target: null, failure: null },
      },
    });
    const search = searchOn(releaseDoubles().check, storage);
    await search.restore();
    const view = search.view(agentToolDefinition("node"), {
      installed: true,
      version: "1.0.0",
      source: "managed",
    });
    expect(view.state).toBe("check_failed");
    expect(search.target("node")).toBeNull();
    expect(search.target("python")).toBeNull();
  });

  it("uses the system clock for a search without an injected clock", async () => {
    const search = new AgentToolUpdateSearch(releaseDoubles().check);
    await search.search(SIGNAL);
    expect(Date.parse(search.searchedAt() ?? "")).toBeGreaterThan(SEARCH_NOW);
  });

  it("keeps results that exist when a persisted snapshot is applied late", async () => {
    const { storage, read } = storageDoubles();
    const search = searchOn(releaseDoubles().check, storage);
    await search.search(SIGNAL);
    read.mockResolvedValue({
      version: 1,
      searchedAt: "2020-01-01T00:00:00.000Z",
      records: { node: record("9.9.9"), bubblewrap: record("1.0.0") },
    });
    const load = Reflect.get(search, "loadPersisted") as () => Promise<void>;
    await load.call(search);
    expect(search.searchedAt()).toBe(NOW_ISO);
    expect(search.target("node")?.version).toBe("1.2.3");
    expect(search.target("bubblewrap")?.version).toBe("1.0.0");
  });

  it("leaves a replaced running search alone when one ends", async () => {
    const { storage, release } = storageDoubles();
    const search = searchOn(releaseDoubles().check, storage);
    const other = Promise.resolve(false);
    release.mockImplementation(() => {
      Reflect.set(search, "running", other);
      return Promise.resolve();
    });
    await search.search(SIGNAL);
    expect(Reflect.get(search, "running")).toBe(other);
  });

  it("ignores a missing snapshot and a storage without reading", async () => {
    const { storage } = storageDoubles();
    await searchOn(releaseDoubles().check, storage).restore();
    const bare = searchOn(releaseDoubles().check, {});
    await bare.restore();
    expect(bare.searchedAt()).toBeNull();
  });
});

describe("AgentToolUpdateSearch due check", () => {
  it("decides whether a search is due", async () => {
    const { storage, read } = storageDoubles();
    const search = searchOn(releaseDoubles().check, storage);
    expect(search.isDue(HOUR)).toBe(true);
    read.mockResolvedValue({
      version: 1,
      searchedAt: new Date(SEARCH_NOW - HOUR / 2).toISOString(),
      records: {},
    });
    await search.restore();
    expect(search.isDue(HOUR)).toBe(false);
    expect(search.isDue(HOUR / 2)).toBe(true);
    const future = searchOn(releaseDoubles().check, storage);
    read.mockResolvedValue({
      version: 1,
      searchedAt: new Date(SEARCH_NOW + HOUR).toISOString(),
      records: {},
    });
    await future.restore();
    expect(future.isDue(HOUR * 9)).toBe(true);
    const broken = searchOn(releaseDoubles().check, storage);
    read.mockResolvedValue({ version: 1, searchedAt: "garbage", records: {} });
    await broken.restore();
    expect(broken.isDue(HOUR)).toBe(true);
  });
});

describe("AgentToolUpdateSearch searching", () => {
  it("reads every source once and persists the result", async () => {
    const releases = releaseDoubles();
    const { storage, write, release, lock } = storageDoubles();
    const search = searchOn(releases.check, storage);
    await search.search(SIGNAL);
    expect(lock).toHaveBeenCalledWith("update_search");
    expect(release).toHaveBeenCalledOnce();
    expect(search.searchedAt()).toBe(NOW_ISO);
    expect(search.hasSearched("node")).toBe(true);
    expect(search.hasSearched("codex_acp")).toBe(true);
    expect(search.hasSearched("bubblewrap")).toBe(false);
    const snapshot = write.mock.calls[0]?.[0];
    expect(snapshot?.searchedAt).toBe(NOW_ISO);
    expect(Object.keys(snapshot?.records ?? {})).toContain("antigravity_acp");
  });

  it("works without any storage", async () => {
    const search = searchOn(releaseDoubles().check);
    await search.search(SIGNAL);
    expect(search.searchedAt()).toBe(NOW_ISO);
  });

  it("joins a running search and does not repeat after it succeeded", async () => {
    const releases = releaseDoubles();
    const search = searchOn(releases.check);
    await Promise.all([search.search(SIGNAL), search.search(SIGNAL)]);
    const calls = releases.latest.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(2 * 9);
  });

  it("searches again after a joined search that did not run", async () => {
    const releases = releaseDoubles();
    const { storage, lock, release } = storageDoubles();
    lock.mockRejectedValueOnce(
      new AgentToolReadinessError("workspace", "updating", "update_running"),
    );
    lock.mockResolvedValue(release);
    const search = searchOn(releases.check, storage);
    const automatic = search.searchIfDue(SIGNAL, HOUR);
    const first = search.search(SIGNAL);
    const second = search.search(SIGNAL);
    expect(await automatic).toBe(false);
    await Promise.all([first, second]);
    expect(search.searchedAt()).toBe(NOW_ISO);
  });

  it("does not search again after a joined search was aborted", async () => {
    const releases = releaseDoubles();
    const { storage, lock } = storageDoubles();
    lock.mockRejectedValueOnce(
      new AgentToolReadinessError("workspace", "updating", "update_running"),
    );
    const controller = new AbortController();
    const search = searchOn(releases.check, storage);
    const automatic = search.searchIfDue(SIGNAL, HOUR);
    const joined = search.search(controller.signal);
    controller.abort();
    await automatic;
    await joined;
    expect(releases.latest).not.toHaveBeenCalled();
  });

  it("does not record a search that was aborted", async () => {
    const releases = releaseDoubles();
    const controller = new AbortController();
    releases.latest.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(okOutcome("1.2.3"));
    });
    const { storage, write } = storageDoubles();
    const search = searchOn(releases.check, storage);
    await search.search(controller.signal);
    expect(search.searchedAt()).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(releases.latest).toHaveBeenCalledOnce();
  });

  it("keeps working when the snapshot cannot be written", async () => {
    const { storage, write } = storageDoubles();
    const search = searchOn(releaseDoubles().check, storage);
    write.mockRejectedValueOnce(
      Object.assign(new Error("x"), { code: "ENOSPC" }),
    );
    await search.search(SIGNAL);
    write.mockRejectedValueOnce("plain");
    await search.search(SIGNAL);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("ENOSPC"),
    );
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("unknown"),
    );
  });

  it("skips a snapshot write for a storage that cannot write", async () => {
    const { storage } = storageDoubles();
    const search = searchOn(releaseDoubles().check, {
      lock: storage.lock,
    });
    await search.search(SIGNAL);
    expect(search.searchedAt()).toBe(NOW_ISO);
  });
});

describe("AgentToolUpdateSearch searchIfDue", () => {
  it("searches when due and skips while the result is fresh", async () => {
    const releases = releaseDoubles();
    const { storage } = storageDoubles();
    const search = searchOn(releases.check, storage);
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(true);
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(false);
  });

  it("waits for a running search without repeating it", async () => {
    const search = searchOn(releaseDoubles().check);
    const running = search.search(SIGNAL);
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(false);
    await running;
  });

  it("skips when another process holds the lock", async () => {
    const { storage, lock, release } = storageDoubles();
    lock.mockRejectedValueOnce(
      new AgentToolReadinessError("workspace", "updating", "update_running"),
    );
    const search = searchOn(releaseDoubles().check, storage);
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(false);
    expect(release).not.toHaveBeenCalled();
  });

  it("rethrows other lock errors, also for a manual search", async () => {
    const { storage, lock } = storageDoubles();
    lock.mockRejectedValueOnce(new Error("io"));
    const search = searchOn(releaseDoubles().check, storage);
    await expect(search.searchIfDue(SIGNAL, HOUR)).rejects.toThrow("io");
    lock.mockRejectedValueOnce(
      new AgentToolReadinessError("workspace", "failed", "not_installed"),
    );
    await expect(search.searchIfDue(SIGNAL, HOUR)).rejects.toThrow();
    lock.mockRejectedValueOnce(
      new AgentToolReadinessError("workspace", "updating", "update_running"),
    );
    await expect(search.search(SIGNAL)).rejects.toThrow();
  });

  it("adopts a newer search another process stored instead of searching", async () => {
    const releases = releaseDoubles();
    const { storage, read } = storageDoubles();
    const search = searchOn(releases.check, storage);
    await search.restore();
    read.mockResolvedValue({
      version: 1,
      searchedAt: NOW_ISO,
      records: { codex: record("0.171.0") },
    });
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(false);
    expect(search.target("codex")?.version).toBe("0.171.0");
    expect(releases.latest).not.toHaveBeenCalled();
  });

  it("searches when the stored snapshot is not newer or has no time", async () => {
    const { storage, read } = storageDoubles();
    const stored = (hours: number | null): AgentToolUpdateSearchSnapshot => ({
      version: 1,
      searchedAt:
        hours === null
          ? null
          : new Date(SEARCH_NOW - hours * HOUR).toISOString(),
      records: {},
    });
    read.mockResolvedValue(stored(5));
    const search = searchOn(releaseDoubles().check, storage);
    await search.restore();
    read.mockResolvedValue(stored(6));
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(true);
    const fresh = searchOn(releaseDoubles().check, storage);
    read.mockResolvedValue(stored(null));
    expect(await fresh.searchIfDue(SIGNAL, HOUR)).toBe(true);
  });

  it("does not read a snapshot without a read method", async () => {
    const { lock } = storageDoubles();
    const search = searchOn(releaseDoubles().check, { lock });
    expect(await search.searchIfDue(SIGNAL, HOUR)).toBe(true);
  });

  it("prefers the older persisted record over a restored one only when newer is not asked", async () => {
    const { storage, read } = storageDoubles();
    const search = searchOn(releaseDoubles().check, storage);
    await search.search(SIGNAL);
    read.mockResolvedValue({
      version: 1,
      searchedAt: "2020-01-01T00:00:00.000Z",
      records: { node: record("9.9.9") },
    });
    const late = searchOn(releaseDoubles().check, storage);
    await late.search(SIGNAL);
    expect(late.target("node")?.version).toBe("1.2.3");
  });
});

describe("AgentToolUpdateSearch exact and view", () => {
  it("resolves an exact release or nothing", async () => {
    const releases = releaseDoubles();
    const search = searchOn(releases.check);
    const tool = agentToolDefinition("codex");
    expect(await search.exact(tool, "0.169.0", SIGNAL)).toEqual(
      releaseOf("0.169.0"),
    );
    releases.resolve.mockResolvedValue({ ok: false, failure: "failed" });
    expect(await search.exact(tool, "0.169.0", SIGNAL)).toBeNull();
  });

  const active = (
    installed: boolean | null,
    version: string | null,
    source: AgentToolActiveRelease["source"] = "managed",
  ): AgentToolActiveRelease => ({ installed, version, source });

  async function searched(
    version: string,
    check = releaseDoubles(),
  ): Promise<AgentToolUpdateSearch> {
    check.latest.mockResolvedValue(okOutcome(version));
    const search = searchOn(check.check);
    await search.search(SIGNAL);
    return search;
  }

  it("is not checked before a search", () => {
    const search = searchOn(releaseDoubles().check);
    expect(
      search.view(agentToolDefinition("codex"), active(true, "1.0.0")),
    ).toEqual({
      state: "not_checked",
      latestVersion: null,
      targetVersion: null,
      source: "registry.npmjs.org/@openai/codex",
      checkedAt: null,
    });
  });

  it("compares the target with the active generation", async () => {
    const search = await searched("2.0.0");
    const tool = agentToolDefinition("opencode");
    const state = (a: ReturnType<typeof active>): string =>
      search.view(tool, a).state;
    expect(state(active(true, "1.0.0"))).toBe("update_available");
    expect(state(active(true, "2.0.0"))).toBe("current");
    expect(state(active(true, "3.0.0"))).toBe("current");
    expect(state(active(true, "1.0.0", "system"))).toBe("external");
    expect(state(active(false, null))).toBe("not_installed");
    expect(state(active(null, "1.0.0"))).toBe("version_unknown");
    expect(state(active(true, null))).toBe("version_unknown");
    expect(state(active(true, "dev"))).toBe("version_unknown");
  });

  it("reports failures and unreadable targets", async () => {
    const releases = releaseDoubles();
    const failures: Record<string, AgentToolReleaseOutcome> = {
      node: { ok: false, failure: "unreachable" },
      python: { ok: false, failure: "failed" },
      opencode: { ok: false, failure: "incompatible" },
    };
    releases.latest.mockImplementation((tool) =>
      Promise.resolve(failures[tool.id] ?? okOutcome("beta")),
    );
    const search = searchOn(releases.check);
    await search.search(SIGNAL);
    const view = (id: AgentToolId): string =>
      search.view(agentToolDefinition(id), active(true, "1.0.0")).state;
    expect(view("node")).toBe("source_unreachable");
    expect(view("python")).toBe("check_failed");
    expect(view("opencode")).toBe("incompatible");
    expect(view("claude")).toBe("check_failed");
  });

  it("names the source of every release kind", async () => {
    const search = await searched("2.0.0");
    const label = (id: AgentToolId): string | null =>
      search.view(agentToolDefinition(id), active(true, "1.0.0")).source;
    expect(label("node")).toBe("nodejs.org/dist (v24.x)");
    expect(label("python")).toBe(
      "github.com/astral-sh/python-build-standalone/releases (3.14.x)",
    );
    expect(label("antigravity_acp")).toBe(
      "github.com/google-antigravity/antigravity-cli/releases",
    );
    expect(label("chromium")).toBeNull();
  });
});

describe("AgentToolUpdateSearch unexpected failures", () => {
  it("maps a thrown error of one source to a failure of that tool only", async () => {
    const releases = releaseDoubles();
    const { ReleaseIncompatibleError, ReleaseSourceUnreachableError } =
      await import("./AgentToolRuntimeReleases");
    releases.latest.mockImplementation((tool) => {
      if (tool.id === "node")
        return Promise.reject(new ReleaseSourceUnreachableError());
      if (tool.id === "python")
        return Promise.reject(new ReleaseIncompatibleError());
      if (tool.id === "opencode") return Promise.reject(new Error("boom"));
      return Promise.resolve(okOutcome("1.2.3"));
    });
    const search = searchOn(releases.check);
    await search.search(SIGNAL);
    const state = (id: AgentToolId): string =>
      search.view(agentToolDefinition(id), {
        installed: true,
        version: "1.0.0",
        source: "managed",
      }).state;
    expect(state("node")).toBe("source_unreachable");
    expect(state("python")).toBe("incompatible");
    expect(state("opencode")).toBe("check_failed");
    expect(state("claude")).toBe("update_available");
  });

  it("treats an error after an abort as unreachable and stops", async () => {
    const releases = releaseDoubles();
    const controller = new AbortController();
    releases.latest.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new Error("aborted"));
    });
    const search = searchOn(releases.check);
    await search.search(controller.signal);
    expect(search.searchedAt()).toBeNull();
    expect(search.hasSearched("node")).toBe(false);
  });
});
