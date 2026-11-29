import { describe, expect, it } from "vitest";

import type {
  PicaMobileDashboardProvider,
  PicaMobileSessionIdentity,
} from "./PicaMobileDashboardProvider";

describe("PicaMobileDashboardProvider", () => {
  it("is satisfied by a provider that answers both reads", async () => {
    const provider: PicaMobileDashboardProvider = {
      readDashboard: async () => ({ kind: "sessionEnded" }),
      readAvatar: async () => ({ kind: "notFound" }),
    };
    const session: PicaMobileSessionIdentity = {
      userId: "u1",
      sessionToken: "t",
    };

    await expect(provider.readDashboard(session)).resolves.toEqual({
      kind: "sessionEnded",
    });
    await expect(provider.readAvatar(session, "v")).resolves.toEqual({
      kind: "notFound",
    });
  });
});
