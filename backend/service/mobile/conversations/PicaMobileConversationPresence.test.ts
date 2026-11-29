import { describe, expect, it } from "vitest";

import {
  BROWSER_CONNECTIONS_PER_ACCOUNT,
  BROWSER_PRESENCE_MILLISECONDS,
  PicaMobileConversationPresence,
  sharedPicaMobileConversationPresence,
} from "./PicaMobileConversationPresence";

function presence(): {
  readonly presence: PicaMobileConversationPresence;
  advance(milliseconds: number): void;
} {
  let now = 1_000;

  return {
    presence: new PicaMobileConversationPresence(() => now),
    advance(milliseconds: number): void {
      now += milliseconds;
    },
  };
}

describe("PicaMobileConversationPresence", () => {
  it("tracks the conversation a connection shows", () => {
    const { presence: held } = presence();

    held.set("u", "c1", "conv");
    expect(held.isOpen("u", "conv")).toBe(true);
    expect(held.isOpen("u", "other")).toBe(false);
    expect(held.isOpen("v", "conv")).toBe(false);

    held.set("u", "c1", null);
    expect(held.isOpen("u", "conv")).toBe(false);
    held.set("u", "c2", null);
  });

  it("keeps the other connections of an account", () => {
    const { presence: held } = presence();

    held.set("u", "c1", "a");
    held.set("u", "c2", "b");
    held.set("u", "c1", null);

    expect(held.visibleChats("u").conversationIds).toEqual(["b"]);
  });

  it("shows browser tabs until they expire", () => {
    const { presence: held, advance } = presence();

    held.setBrowser("u", "t1", "chat", "conv");
    held.setBrowser("u", "t2", "page", null);

    expect(held.isOpen("u", "conv")).toBe(true);
    expect(held.visibleChats("u")).toEqual({
      chatKeys: ["chat", "page"],
      conversationIds: ["conv"],
    });
    expect(held.browserConnectionCount("u")).toBe(2);

    advance(BROWSER_PRESENCE_MILLISECONDS);
    expect(held.visibleChats("u")).toEqual({
      chatKeys: [],
      conversationIds: [],
    });
    expect(held.browserConnectionCount("u")).toBe(0);
    expect(held.browserConnectionCount("nobody")).toBe(0);
  });

  it("keeps unexpired tabs while dropping expired ones", () => {
    const { presence: held, advance } = presence();

    held.setBrowser("u", "old", "a", null);
    advance(BROWSER_PRESENCE_MILLISECONDS - 1);
    held.setBrowser("u", "new", "b", null);
    advance(1);

    expect(held.visibleChats("u").chatKeys).toEqual(["b"]);
  });

  it("drops expired tabs on a heartbeat and removes hidden ones", () => {
    const { presence: held, advance } = presence();

    held.setBrowser("u", "old", "a", null);
    advance(BROWSER_PRESENCE_MILLISECONDS);
    held.setBrowser("u", "new", "b", null);
    expect(held.browserConnectionCount("u")).toBe(1);

    held.setBrowser("u", "new", null, null);
    expect(held.browserConnectionCount("u")).toBe(0);
  });

  it("pushes out the longest unrenewed tab beyond the limit", () => {
    const { presence: held } = presence();

    for (let tab = 0; tab <= BROWSER_CONNECTIONS_PER_ACCOUNT; tab += 1)
      held.setBrowser("u", `t${tab}`, `chat${tab}`, null);

    const { chatKeys } = held.visibleChats("u");
    expect(chatKeys).toHaveLength(BROWSER_CONNECTIONS_PER_ACCOUNT);
    expect(chatKeys).not.toContain("chat0");
  });

  it("uses the system clock by default and shares one instance", () => {
    expect(new PicaMobileConversationPresence().visibleChats("u")).toEqual({
      chatKeys: [],
      conversationIds: [],
    });

    const first = sharedPicaMobileConversationPresence();
    expect(sharedPicaMobileConversationPresence()).toBe(first);
    globalThis.pagesPicaMobileConversationPresence = undefined;
  });
});
