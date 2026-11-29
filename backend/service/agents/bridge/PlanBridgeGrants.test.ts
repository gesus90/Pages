import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PlanBridgeGrants } from "./PlanBridgeGrants";

import type { PlanBridgeGrant, PlanBridgeGrantStore } from "./PlanBridgeGrants";

type StoredRow = Awaited<ReturnType<PlanBridgeGrantStore["find"]>>;

const grant: PlanBridgeGrant = {
  runId: "run",
  stepId: "step",
  instanceId: "instance",
  token: "plan-step-token",
  expiresAt: 0,
};

function createStore(): {
  store: PlanBridgeGrantStore;
  rows: Map<string, NonNullable<StoredRow>>;
} {
  const rows = new Map<string, NonNullable<StoredRow>>();
  const store = {
    insert: vi.fn(async (row: NonNullable<StoredRow>) => {
      rows.set(row.bearerHash, row);
    }),
    find: vi.fn(async (key: string) => rows.get(key) ?? null),
    delete: vi.fn(async (key: string) => {
      rows.delete(key);
    }),
    revoke: vi.fn(async () => {
      rows.clear();
    }),
  } as unknown as PlanBridgeGrantStore;
  return { store, rows };
}

describe("PlanBridgeGrants", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves an opened bearer while its session is active", async () => {
    const { store, rows } = createStore();
    const grants = new PlanBridgeGrants(async () => true, store);
    const bearer = await grants.open(grant);
    expect(rows.size).toBe(1);
    expect(await grants.resolve(bearer)).toBe(grant.token);
  });

  it("forgets a grant whose session is no longer active", async () => {
    const { store, rows } = createStore();
    const grants = new PlanBridgeGrants(async () => false, store);
    const bearer = await grants.open(grant);
    expect(await grants.resolve(bearer)).toBeNull();
    expect(rows.size).toBe(0);
  });

  it("forgets an expired grant but keeps one without expiry", async () => {
    const { store, rows } = createStore();
    const grants = new PlanBridgeGrants(async () => true, store);
    const bearer = await grants.open({ ...grant, expiresAt: 1_000 });
    expect(await grants.resolve(bearer)).toBeNull();
    expect(rows.size).toBe(0);
    const future = await grants.open({ ...grant, expiresAt: 2_000 });
    expect(await grants.resolve(future)).toBe(grant.token);
  });
});

describe("PlanBridgeGrants restore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("restores a stored grant in a new process", async () => {
    const { store } = createStore();
    const bearer = await new PlanBridgeGrants(async () => true, store).open(
      grant,
    );
    const restarted = new PlanBridgeGrants(async () => true, store);
    expect(await restarted.resolve(bearer)).toBe(grant.token);
    expect(await restarted.resolve(bearer)).toBe(grant.token);
  });

  it("refuses an unknown bearer and a row the bearer cannot open", async () => {
    const { store, rows } = createStore();
    const grants = new PlanBridgeGrants(async () => true, store);
    expect(await grants.resolve("unknown")).toBeNull();
    const bearer = await grants.open(grant);
    const [row] = [...rows.values()];
    const restarted = new PlanBridgeGrants(async () => true, store);
    if (row) rows.set(row.bearerHash, { ...row, stepId: "moved" });
    expect(await restarted.resolve(bearer)).toBeNull();
  });

  it("refuses a restore when a revocation removed the row meanwhile", async () => {
    const { store, rows } = createStore();
    const bearer = await new PlanBridgeGrants(async () => true, store).open(
      grant,
    );
    const grants = new PlanBridgeGrants(async () => true, store);
    const find = vi.mocked(store.find);
    const original = find.getMockImplementation();
    find.mockImplementationOnce(async (key) => {
      const row = await original?.(key);
      await grants.revoke("other-run", null);
      rows.clear();
      return row ?? null;
    });
    expect(await grants.resolve(bearer)).toBeNull();
  });

  it("keeps a restore when a revocation left the row stored", async () => {
    const { store } = createStore();
    const bearer = await new PlanBridgeGrants(async () => true, store).open(
      grant,
    );
    const grants = new PlanBridgeGrants(async () => true, store);
    const find = vi.mocked(store.find);
    const original = find.getMockImplementation();
    find.mockImplementationOnce(async (key) => {
      const row = await original?.(key);
      await grants.revoke("other-run", null);
      return row ?? null;
    });
    vi.mocked(store.revoke).mockImplementationOnce(async () => {});
    expect(await grants.resolve(bearer)).toBe(grant.token);
  });

  it("uses the grant a concurrent call restored first", async () => {
    const { store } = createStore();
    const bearer = await new PlanBridgeGrants(async () => true, store).open(
      grant,
    );
    const grants = new PlanBridgeGrants(async () => true, store);
    const [first, second] = await Promise.all([
      grants.resolve(bearer),
      grants.resolve(bearer),
    ]);
    expect(first).toBe(grant.token);
    expect(second).toBe(grant.token);
  });

  it("lets a revocation during the activity read win", async () => {
    const { store } = createStore();
    const holder: { grants?: PlanBridgeGrants } = {};
    const grants = new PlanBridgeGrants(async () => {
      await holder.grants?.revoke("run", "step");
      return true;
    }, store);
    holder.grants = grants;
    const bearer = await grants.open(grant);
    expect(await grants.resolve(bearer)).toBeNull();
  });

  it("revokes by step, by run, and skips other runs", async () => {
    const { store } = createStore();
    const grants = new PlanBridgeGrants(async () => true, store);
    await grants.open(grant);
    await grants.open({ ...grant, stepId: "second" });
    await grants.open({ ...grant, runId: "other" });
    expect(await grants.revoke("run", "step")).toBe(1);
    expect(await grants.revoke("run", null)).toBe(1);
    expect(store.revoke).toHaveBeenCalledWith("run", null);
    expect(await grants.revoke("none", null)).toBe(0);
  });
});
