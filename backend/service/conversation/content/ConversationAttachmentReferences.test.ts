import { expect, it, vi } from "vitest";

import { ConversationAttachmentReferences } from "./ConversationAttachmentReferences";

import type { ConversationAttachmentReferencesDependencies } from "./ConversationAttachmentReferences";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-03-01T00:00:00.000Z");

function original(
  id: string,
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    messageId: "m0",
    senderId: "s1",
    sentAt: "2026-02-28T00:00:00.000Z",
    attachment: {
      id,
      conversationId: "c1",
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes: 5,
      thumbnail: null,
      createdAt: "2026-02-28T00:00:00.000Z",
      expiresAt: null,
      expiredAt: null,
      ...overrides,
    },
  };
}

function create(options: { isMember?: boolean; now?: boolean } = {}): {
  references: ConversationAttachmentReferences;
  library: Record<string, ReturnType<typeof vi.fn>>;
  conversations: { findForMember: ReturnType<typeof vi.fn> };
} {
  const library = {
    attachment: vi.fn((...[, id]: [string, string]) =>
      Promise.resolve(id === "missing" ? null : original(id)),
    ),
    insertReferences: vi.fn(() => Promise.resolve()),
    referencesForMessages: vi.fn(() => Promise.resolve(new Map())),
    findMany: vi.fn(() => Promise.resolve(new Map())),
  };
  const conversations = {
    findForMember: vi.fn(() =>
      Promise.resolve(options.isMember === false ? null : { id: "c1" }),
    ),
  };
  const dependencies = doubleOf<ConversationAttachmentReferencesDependencies>({
    library,
    conversations,
    directory: {
      read: () =>
        Promise.resolve({ participant: (id: string) => ({ name: `N-${id}` }) }),
    },
    ...(options.now === false ? {} : { now: () => NOW }),
  });
  return {
    references: new ConversationAttachmentReferences(dependencies),
    library,
    conversations,
  };
}

it("leaves a text without reference lines untouched", async () => {
  const { references, conversations } = create();
  expect(await references.select("c1", "a1", "plain")).toEqual({
    text: "plain",
    references: [],
  });
  expect(conversations.findForMember).not.toHaveBeenCalled();
});

it("takes reference lines, refuses missing ones and ignores code", async () => {
  const { references } = create();
  const text = [
    "Intro",
    "![Bild](anhang:abc)",
    "![x](anhang:missing)",
    "```",
    "![Code](anhang:abc)",
    "```",
  ].join("\n");
  const selection = await references.select("c1", "a1", text);
  expect(selection.references).toEqual([
    {
      attachmentId: "abc",
      name: "abc.png",
      mimeType: "image/png",
      sourceMessageId: "m0",
      sourceSenderId: "s1",
    },
  ]);
  expect(selection.text).toBe(
    [
      "Intro",
      "![x](anhang:missing) (Anhang nicht gezeigt: in diesem Chat nicht vorhanden)",
      "```",
      "![Code](anhang:abc)",
      "```",
    ].join("\n"),
  );
});

it("refuses every line for an agent that is no member", async () => {
  const { references, library } = create({ isMember: false });
  const selection = await references.select("c1", "a1", "![x](anhang:abc)");
  expect(selection.references).toEqual([]);
  expect(selection.text).toContain("nicht vorhanden");
  expect(library.attachment).not.toHaveBeenCalled();
});

it("refuses lines beyond the most references of a message", async () => {
  const { references } = create();
  const lines = Array.from(
    Array(11).keys(),
    (index) => `![x](anhang:id${String(index)})`,
  );
  const selection = await references.select("c1", "a1", lines.join("\n"));
  expect(selection.references).toHaveLength(10);
  expect(selection.text).toContain("höchstens 10 Verweise je Nachricht");
});

it("binds references to a message, or nothing for none", async () => {
  const { references, library } = create();
  await references.bind({ id: "m1", conversationId: "c1" }, []);
  expect(library.insertReferences).not.toHaveBeenCalled();
  const pending = {
    attachmentId: "a",
    name: "a.png",
    mimeType: "image/png",
    sourceMessageId: "m0",
    sourceSenderId: "s1",
  };
  await references.bind({ id: "m1", conversationId: "c1" }, [pending]);
  expect(library.insertReferences).toHaveBeenCalledWith([
    {
      ...pending,
      messageId: "m1",
      conversationId: "c1",
      position: 0,
      createdAt: NOW.toISOString(),
    },
  ]);
  const clock = create({ now: false });
  await clock.references.bind({ id: "m1", conversationId: "c1" }, [pending]);
  expect(clock.library.insertReferences).toHaveBeenCalledTimes(1);
});

function storedReference(attachmentId: string): Record<string, unknown> {
  return {
    attachmentId,
    conversationId: "c1",
    name: `${attachmentId}.png`,
    sourceMessageId: "m0",
    sourceSenderId: "s1",
  };
}

it("returns nothing when no message has references", async () => {
  const { references } = create();
  expect((await references.forMessages(["m1"])).size).toBe(0);
});

it("shows the state of every original", async () => {
  const { references, library } = create();
  library.referencesForMessages.mockResolvedValue(
    new Map([
      [
        "m1",
        [
          storedReference("ok"),
          storedReference("gone"),
          storedReference("foreign"),
          storedReference("old"),
          storedReference("older"),
        ],
      ],
    ]),
  );
  library.findMany.mockResolvedValue(
    new Map([
      ["ok", original("ok")],
      ["foreign", original("foreign", { conversationId: "c2" })],
      ["old", original("old", { expiresAt: "2026-02-01T00:00:00.000Z" })],
      ["older", original("older", { expiredAt: "2026-02-02T00:00:00.000Z" })],
    ]),
  );
  const result = await references.forMessages(["m1"]);
  const views = result.get("m1") ?? [];
  expect(views.map((view) => view.state)).toEqual([
    "available",
    "deleted",
    "deleted",
    "expired",
    "expired",
  ]);
  expect(views[0]?.senderName).toBe("N-s1");
  expect(views[3]?.attachment?.expiredAt).toBe(NOW.toISOString());
  expect(views[4]?.attachment?.expiredAt).toBe("2026-02-02T00:00:00.000Z");
});

it("reads the system clock without a given one", async () => {
  const { references, library } = create({ now: false });
  library.referencesForMessages.mockResolvedValue(
    new Map([["m1", [storedReference("ok")]]]),
  );
  library.findMany.mockResolvedValue(new Map([["ok", original("ok")]]));
  expect((await references.forMessages(["m1"])).get("m1")).toHaveLength(1);
});
