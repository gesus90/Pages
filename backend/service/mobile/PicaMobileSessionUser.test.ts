import { describe, expect, it } from "vitest";

import { readCurrentSessionUser } from "./PicaMobileSessionUser";

import type { AuthService } from "@/backend/auth/AuthService";
import type { User } from "@/definition/User";

function authWith(user: unknown): Pick<AuthService, "getAuthenticatedUser"> {
  return {
    getAuthenticatedUser: async () => user as User | null,
  };
}

const session = { userId: "u1", sessionToken: "t" };
const valid = { id: "u1", isActive: true, mustChangePassword: false };

describe("readCurrentSessionUser", () => {
  it("returns the account while everything holds", async () => {
    await expect(
      readCurrentSessionUser(authWith(valid), session),
    ).resolves.toBe(valid);
  });

  it("returns null when the session or account no longer holds", async () => {
    for (const user of [
      null,
      { ...valid, id: "other" },
      { ...valid, isActive: false },
      { ...valid, mustChangePassword: true },
    ]) {
      await expect(
        readCurrentSessionUser(authWith(user), session),
      ).resolves.toBeNull();
    }
  });
});
