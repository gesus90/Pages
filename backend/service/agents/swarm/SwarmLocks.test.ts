import { describe, expect, it } from "vitest";

import { SwarmLockTable } from "./SwarmLocks";

function table(): { readonly locks: SwarmLockTable; time: { now: number } } {
  const time = { now: 1000 };
  return { locks: new SwarmLockTable(() => time.now, 100), time };
}

describe("SwarmLockTable", () => {
  it("locks a file and names the holder to others", () => {
    const { locks } = table();

    expect(locks.lock("H1", "a.ts")).toStrictEqual({
      status: "locked",
      path: "a.ts",
    });
    expect(locks.lock("H1", "a.ts").status).toBe("locked");
    expect(locks.lock("H2", "a.ts")).toStrictEqual({
      status: "taken",
      path: "a.ts",
      owner: "H1",
    });
  });

  it("unlocks only for the owner", () => {
    const { locks } = table();
    locks.lock("H1", "a.ts");

    expect(locks.unlock("H2", "a.ts")).toBe(false);
    expect(locks.unlock("H1", "a.ts")).toBe(true);
    expect(locks.unlock("H1", "a.ts")).toBe(false);
  });

  it("releases every lock of an owner", () => {
    const { locks } = table();
    locks.lock("H1", "b.ts");
    locks.lock("H1", "a.ts");
    locks.lock("H2", "c.ts");

    expect(locks.releaseOwner("H1")).toStrictEqual(["a.ts", "b.ts"]);
    expect(locks.held("H1")).toStrictEqual([]);
    expect(locks.held("H2")).toStrictEqual(["c.ts"]);
  });

  it("renews the locks of a living helper only", () => {
    const { locks, time } = table();
    locks.lock("H1", "a.ts");
    locks.lock("H2", "b.ts");
    time.now = 1050;
    locks.renew("H1");
    time.now = 1120;

    expect(locks.expire()).toStrictEqual(["H2"]);
    expect(locks.list().map((lock) => lock.path)).toStrictEqual(["a.ts"]);
  });

  it("expires locks, each owner once, and frees them for others", () => {
    const { locks, time } = table();
    locks.lock("H1", "a.ts");
    locks.lock("H1", "b.ts");
    time.now = 1100;

    expect(locks.expire()).toStrictEqual(["H1"]);
    expect(locks.lock("H2", "a.ts").status).toBe("locked");
  });

  it("lists sorted locks and clears them", () => {
    const { locks } = table();
    locks.lock("H1", "b.ts");
    locks.lock("H2", "a.ts");

    expect(locks.list().map((lock) => lock.path)).toStrictEqual([
      "a.ts",
      "b.ts",
    ]);
    locks.clear();
    expect(locks.list()).toStrictEqual([]);
  });
});
