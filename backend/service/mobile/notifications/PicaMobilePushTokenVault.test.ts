import { describe, expect, it } from "vitest";

import { PicaMobilePushTokenVault } from "./PicaMobilePushTokenVault";

const KEY = Buffer.alloc(32, 7);

describe("PicaMobilePushTokenVault", () => {
  it("encrypts a token bound to its device and decrypts it again", () => {
    const vault = new PicaMobilePushTokenVault(KEY);
    const stored = vault.encrypt("device", "native-token");

    expect(stored).not.toContain("native-token");
    expect(vault.encrypt("device", "native-token")).not.toBe(stored);
    expect(vault.decrypt("device", stored)).toBe("native-token");
  });

  it("returns null for another device, another key or damage", () => {
    const vault = new PicaMobilePushTokenVault(KEY);
    const stored = vault.encrypt("device", "native-token");

    expect(vault.decrypt("other", stored)).toBeNull();
    expect(
      new PicaMobilePushTokenVault(Buffer.alloc(32, 8)).decrypt(
        "device",
        stored,
      ),
    ).toBeNull();
    expect(vault.decrypt("device", "damaged")).toBeNull();
  });

  it("computes a keyed fingerprint that is equal for equal tokens only", () => {
    const vault = new PicaMobilePushTokenVault(KEY);
    const fingerprint = vault.fingerprint("token");

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/u);
    expect(vault.fingerprint("token")).toBe(fingerprint);
    expect(vault.fingerprint("other")).not.toBe(fingerprint);
    expect(
      new PicaMobilePushTokenVault(Buffer.alloc(32, 8)).fingerprint("token"),
    ).not.toBe(fingerprint);
  });
});
