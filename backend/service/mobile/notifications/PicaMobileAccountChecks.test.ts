import { describe, expect, it } from "vitest";

import { PagesPicaMobileAccountChecks } from "./PicaMobileAccountChecks";

interface UserState {
  readonly isActive: boolean;
  readonly mustChangePassword: boolean;
}

function checks(
  sessionActive: boolean,
  user: UserState | null,
): PagesPicaMobileAccountChecks {
  return new PagesPicaMobileAccountChecks(
    { isActive: async () => sessionActive },
    {
      getById: async () =>
        user as unknown as Awaited<
          ReturnType<
            ConstructorParameters<
              typeof PagesPicaMobileAccountChecks
            >[1]["getById"]
          >
        >,
    },
  );
}

describe("PagesPicaMobileAccountChecks", () => {
  it("rejects a binding whose session is gone", async () => {
    await expect(
      checks(false, {
        isActive: true,
        mustChangePassword: false,
      }).isBindingValid("a", "s"),
    ).resolves.toBe(false);
  });

  it("rejects a missing, inactive or password-bound account", async () => {
    for (const user of [
      null,
      { isActive: false, mustChangePassword: false },
      { isActive: true, mustChangePassword: true },
    ]) {
      await expect(checks(true, user).isBindingValid("a", "s")).resolves.toBe(
        false,
      );
    }
  });

  it("accepts a live session of a usable account", async () => {
    await expect(
      checks(true, {
        isActive: true,
        mustChangePassword: false,
      }).isBindingValid("a", "s"),
    ).resolves.toBe(true);
  });
});
