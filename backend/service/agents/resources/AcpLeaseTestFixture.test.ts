import { describe, expect, it } from "vitest";

import { leaseOf, leaseRecord } from "./AcpLeaseTestFixture";

describe("leaseOf", () => {
  it("returns a stored lease and rejects a missing one", () => {
    const leases = new Map([["a", leaseRecord("a")]]);
    expect(leaseOf(leases, "a").instanceId).toBe("a");
    expect(() => leaseOf(leases, "b")).toThrow("Missing lease b");
  });
});
