import { describe, expect, it } from "vitest";

import { credentialRevision } from "./QuotaCredentialRevision";

describe("credentialRevision", () => {
  it("names the connection with a fingerprint of the credential", () => {
    const revision = credentialRevision("connection", "secret");

    expect(revision).toMatch(/^connection:[0-9a-f]{64}$/);
    expect(credentialRevision("connection", "secret")).toBe(revision);
    expect(credentialRevision("connection", "other")).not.toBe(revision);
  });
});
