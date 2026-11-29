import { describe, expect, it } from "vitest";

import type {
  PicaMobilePushMessage,
  PicaMobilePushOutcome,
  PicaMobilePushSender,
} from "./PicaMobilePushSender";

describe("PicaMobilePushSender contract", () => {
  it("is satisfied by a sender that answers with an outcome", async () => {
    const message: PicaMobilePushMessage = {
      token: "t",
      title: "Title",
      body: "Body",
      data: { tag: "x" },
      channelId: "pica-plan-steps",
      tag: "x",
      ttlSeconds: 1,
    };
    const sender: PicaMobilePushSender = {
      ready: async () => true,
      send: async (): Promise<PicaMobilePushOutcome> => ({ kind: "sent" }),
    };

    await expect(sender.ready()).resolves.toBe(true);
    await expect(sender.send(message)).resolves.toEqual({ kind: "sent" });
  });
});
