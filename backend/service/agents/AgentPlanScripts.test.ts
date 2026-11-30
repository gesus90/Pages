import { beforeEach, describe, expect, it, vi } from "vitest";

import { access, stat } from "node:fs/promises";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanScripts } from "./AgentPlanScripts";

vi.mock("node:fs/promises", () => ({ access: vi.fn(), stat: vi.fn() }));

function loose(value: unknown): never {
  return value as never;
}

const profile = { id: "sh", name: "Shell", path: "/bin/sh" };

function scriptsWith(snapshot: object | null): AgentPlanScripts {
  return new AgentPlanScripts(
    snapshot === null
      ? null
      : { snapshot: vi.fn().mockResolvedValue(snapshot) },
  );
}

function snapshotOf(extra: object = {}): object {
  return { profiles: [profile], checks: {}, ...extra };
}

function script(id: string, profileId: string, extra: object = {}): never {
  return loose({
    id,
    type: "script",
    interpreterProfileId: profileId,
    ...extra,
  });
}

describe("AgentPlanScripts.interpreters", () => {
  it("lists nothing without a source", async () => {
    expect(await scriptsWith(null).interpreters()).toEqual([]);
  });

  it("lists the profiles with their checks", async () => {
    const scripts = scriptsWith(
      snapshotOf({ checks: { sh: { status: "ok", version: "1" } } }),
    );
    expect(await scripts.interpreters()).toEqual([
      { id: "sh", name: "Shell", status: "ok", version: "1", error: null },
    ]);
  });
});

describe("AgentPlanScripts.executable", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(access).mockResolvedValue(undefined);
    vi.mocked(stat).mockResolvedValue(loose({ isFile: () => true }));
  });

  it("refuses an unknown profile and a missing source", async () => {
    await expect(
      scriptsWith(snapshotOf()).executable("other"),
    ).rejects.toMatchObject({ code: "plan_script_profile_missing" });
    await expect(scriptsWith(null).executable("sh")).rejects.toBeInstanceOf(
      AgentError,
    );
  });

  it("refuses an invalid profile", async () => {
    const scripts = scriptsWith({
      profiles: [{ ...profile, path: "relative" }],
      checks: {},
    });
    await expect(scripts.executable("sh")).rejects.toMatchObject({
      code: "plan_script_invalid",
    });
  });

  it("refuses an executable that is missing or not a file", async () => {
    const scripts = scriptsWith(snapshotOf());
    vi.mocked(access).mockRejectedValueOnce(new Error("missing"));
    await expect(scripts.executable("sh")).rejects.toMatchObject({
      code: "plan_script_interpreter_unavailable",
    });
    vi.mocked(stat).mockResolvedValueOnce(loose({ isFile: () => false }));
    await expect(scripts.executable("sh")).rejects.toMatchObject({
      code: "plan_script_interpreter_unavailable",
    });
  });

  it("refuses a profile whose last check failed", async () => {
    const scripts = scriptsWith(
      snapshotOf({ checks: { sh: { status: "error" } } }),
    );
    await expect(scripts.executable("sh")).rejects.toMatchObject({
      code: "plan_script_interpreter_unavailable",
    });
  });

  it("returns a usable profile", async () => {
    const scripts = scriptsWith(
      snapshotOf({ checks: { sh: { status: "ok" } } }),
    );
    expect(await scripts.executable("sh")).toEqual(profile);
    expect(await scriptsWith(snapshotOf()).executable("sh")).toEqual(profile);
  });
});

describe("AgentPlanScripts.isStartable", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(access).mockResolvedValue(undefined);
    vi.mocked(stat).mockResolvedValue(loose({ isFile: () => true }));
  });

  it("accepts the unchanged path", async () => {
    expect(await scriptsWith(snapshotOf()).isStartable(profile)).toBe(true);
  });

  it("accepts a retained path of a managed profile", async () => {
    const frozen = { ...profile, path: "/old/sh" };
    const retained = scriptsWith(
      snapshotOf({ managed: [{ id: "sh", retainedPaths: ["/old/sh"] }] }),
    );
    expect(await retained.isStartable(frozen)).toBe(true);
    const other = scriptsWith(
      snapshotOf({ managed: [{ id: "sh", retainedPaths: [] }] }),
    );
    expect(await other.isStartable(frozen)).toBe(false);
    const unrelated = scriptsWith(
      snapshotOf({ managed: [{ id: "x", retainedPaths: ["/old/sh"] }] }),
    );
    expect(await unrelated.isStartable(frozen)).toBe(false);
    expect(await scriptsWith(snapshotOf()).isStartable(frozen)).toBe(false);
  });
});

describe("AgentPlanScripts.requireProfiles", () => {
  let scripts: AgentPlanScripts;

  beforeEach(() => {
    scripts = scriptsWith(snapshotOf());
  });

  it("ignores plans without local scripts", async () => {
    await expect(
      scripts.requireProfiles(
        [
          loose({ id: "a", type: "agent" }),
          script("r", "missing", { executionTarget: { kind: "remote" } }),
        ],
        [],
      ),
    ).resolves.toBeUndefined();
  });

  it("accepts configured profiles, also inside loops", async () => {
    await expect(
      scripts.requireProfiles(
        [
          script("a", "sh"),
          loose({ id: "loop", type: "loop", steps: [script("b", "sh")] }),
        ],
        [],
      ),
    ).resolves.toBeUndefined();
  });

  it("refuses a new or changed unknown profile", async () => {
    await expect(
      scripts.requireProfiles([script("a", "gone")], []),
    ).rejects.toMatchObject({ code: "plan_script_profile_missing" });
    await expect(
      scripts.requireProfiles([script("a", "gone")], [script("a", "old")]),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("keeps an unchanged missing profile of a saved script", async () => {
    await expect(
      scripts.requireProfiles([script("a", "gone")], [script("a", "gone")]),
    ).resolves.toBeUndefined();
  });
});
