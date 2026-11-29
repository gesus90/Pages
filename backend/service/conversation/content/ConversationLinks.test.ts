import { expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  ConversationLinks,
  conversationLinkImageUrl,
  findLinkUrls,
  readLinkLine,
} from "./ConversationLinks";

import type { ConversationLinksDependencies } from "./ConversationLinks";
import type { StoredLinkPreview } from "@/backend/database/repositories/conversation/ConversationLinkPreviewRepository";
import type { User } from "@/definition/User";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-05-10T12:00:00Z");
const person = doubleOf<User>({ id: "u1" });
const stream = doubleOf<
  ReturnType<ConversationLinksDependencies["files"]["open"]>
>({
  name: "stream",
});

function previewOf(
  url: string,
  overrides: Partial<StoredLinkPreview> = {},
): StoredLinkPreview {
  return {
    url,
    title: "T",
    description: "D",
    image: null,
    fetchedAt: NOW.toISOString(),
    ...overrides,
  };
}

interface Doubles {
  readonly dependencies: ConversationLinksDependencies;
  readonly previews: {
    find: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    removeBefore: ReturnType<typeof vi.fn>;
    storageNames: ReturnType<typeof vi.fn>;
  };
  readonly domains: Record<string, ReturnType<typeof vi.fn>>;
  readonly files: Record<string, ReturnType<typeof vi.fn>>;
  readonly fetcher: Record<string, ReturnType<typeof vi.fn>>;
  readonly publish: ReturnType<typeof vi.fn>;
  readonly findForMember: ReturnType<typeof vi.fn>;
}

function doublesOf(
  ownHosts?: () => readonly string[],
  hasClock = true,
): Doubles {
  const previews = {
    find: vi.fn(async () => new Map<string, StoredLinkPreview>()),
    save: vi.fn(async () => null),
    removeBefore: vi.fn(async () => ["old"]),
    storageNames: vi.fn(async () => ["keep"]),
  };
  const domains = {
    global: vi.fn(async () => ["global.example"]),
    forConversations: vi.fn(async () => new Map([["c1", ["member.example"]]])),
    add: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    addGlobal: vi.fn(async () => undefined),
    removeGlobal: vi.fn(async () => undefined),
  };
  const files = {
    write: vi.fn(
      async (
        input: unknown,
        limits: { readonly limitFor: (head: Buffer) => number },
      ) => {
        expect(limits.limitFor(Buffer.alloc(0))).toBe(2);
        return { storageName: "stored" };
      },
    ),
    open: vi.fn(() => stream),
    remove: vi.fn(async () => undefined),
    sweep: vi.fn(async () => undefined),
  };
  const fetcher = {
    fetch: vi.fn(async () => null),
    fetchImage: vi.fn(async () => null),
  };
  const publish = vi.fn();
  const findForMember = vi.fn(async () => ({ id: "c1" }));
  const dependencies = doubleOf<ConversationLinksDependencies>({
    previews,
    domains,
    conversations: { findForMember },
    fetcher,
    files,
    publisher: { publish },
    ...(ownHosts ? { ownHosts } : {}),
    ...(hasClock ? { now: () => NOW } : {}),
  });
  return {
    dependencies,
    previews,
    domains,
    files,
    fetcher,
    publish,
    findForMember,
  };
}

it("reads a line with one url", () => {
  expect(readLinkLine(" <https://Example.com/a> ")).toBe(
    "https://example.com/a",
  );
  expect(readLinkLine(`https://a.example/${"x".repeat(2000)}`)).toBeNull();
  expect(readLinkLine("see https://a.example")).toBeNull();
  expect(readLinkLine("ftp://a.example")).toBeNull();
  expect(readLinkLine("http://[")).toBeNull();
  expect(readLinkLine("https://u:p@a.example")).toBeNull();
  expect(readLinkLine("https://u@a.example")).toBeNull();
  expect(readLinkLine("https://:p@a.example")).toBeNull();
});

it("finds standalone urls outside code", () => {
  const lines = [
    "https://a.example/",
    "```",
    "https://code.example/",
    "```",
    "https://a.example/",
    "text",
    "~~~",
    "~~~",
    "https://b.example/",
  ];
  expect(findLinkUrls(lines.join("\n"))).toEqual([
    "https://a.example/",
    "https://b.example/",
  ]);
  const many = Array.from({ length: 15 }, (_, i) => `https://h${i}.example/`);
  expect(findLinkUrls(many.join("\n"))).toHaveLength(10);
});

it("builds the image address", () => {
  expect(conversationLinkImageUrl("https://a.example/?x=1")).toBe(
    "/chat/link-image?url=https%3A%2F%2Fa.example%2F%3Fx%3D1",
  );
});

it("returns no links without urls", async () => {
  const doubles = doublesOf();
  const links = new ConversationLinks(doubles.dependencies);
  const result = await links.forMessages([
    { id: "m", conversationId: "c1", text: "plain" },
  ]);
  expect(result.size).toBe(0);
  expect(doubles.previews.find).not.toHaveBeenCalled();
});

it("builds links with preview data and refreshes stale ones", async () => {
  const doubles = doublesOf(() => ["pages.example"]);
  const fresh = "https://fresh.example/";
  const old = "https://old.example/";
  const missing = "https://member.example/";
  doubles.previews.find.mockResolvedValue(
    new Map([
      [
        fresh,
        previewOf(fresh, {
          image: { storageName: "s", mimeType: "image/png" },
        }),
      ],
      [old, previewOf(old, { fetchedAt: "2020-01-01T00:00:00Z" })],
    ]),
  );
  const links = new ConversationLinks(doubles.dependencies);
  const result = await links.forMessages([
    {
      id: "m1",
      conversationId: "c1",
      text: [
        fresh,
        old,
        missing,
        "https://pages.example/",
        "http://localhost:3000/",
      ].join("\n"),
    },
    { id: "m2", conversationId: "c2", text: old },
  ]);
  const first = result.get("m1");
  expect(first?.[0]).toMatchObject({
    domain: "fresh.example",
    title: "T",
    imageUrl: conversationLinkImageUrl(fresh),
    embeddable: false,
  });
  expect(first?.[2]).toMatchObject({ title: "", embeddable: true });
  expect(first?.[3]?.embeddable).toBe(true);
  expect(first?.[4]?.embeddable).toBe(true);
  expect(result.get("m2")?.[0]?.embeddable).toBe(false);
  await vi.waitFor(() => {
    expect(doubles.publish).toHaveBeenCalledWith({
      type: "conversation.changed",
      id: "c2",
    });
  });
  expect(doubles.fetcher.fetch).toHaveBeenCalledTimes(2);
});

it("fetches each url once at a time and logs failures", async () => {
  const doubles = doublesOf();
  let fail: (error: Error) => void = () => undefined;
  doubles.fetcher.fetch.mockReturnValue(
    new Promise((resolve, reject) => {
      fail = reject;
    }),
  );
  const links = new ConversationLinks(doubles.dependencies);
  const message = { id: "m", conversationId: "c1", text: "https://a.example/" };
  await links.forMessages([message]);
  await links.forMessages([message]);
  expect(doubles.fetcher.fetch).toHaveBeenCalledTimes(1);
  fail(new Error("down"));
  await vi.waitFor(() => {
    expect(logCaughtError).toHaveBeenCalled();
  });
  await vi.waitFor(() => {
    expect(doubles.fetcher.fetch).toHaveBeenCalledTimes(1);
  });
  doubles.fetcher.fetch.mockResolvedValue(null);
  await vi.waitFor(async () => {
    await links.forMessages([message]);
    expect(doubles.fetcher.fetch).toHaveBeenCalledTimes(2);
  });
});

it("reads embed domains", async () => {
  const links = new ConversationLinks(doublesOf().dependencies);
  expect(await links.embedDomains(["c1"])).toEqual({
    global: ["global.example"],
    byConversation: { c1: ["member.example"] },
  });
  expect(await links.globalDomains()).toEqual(["global.example"]);
});

it("tells which urls may be embedded", async () => {
  const doubles = doublesOf(() => ["pages.example"]);
  const links = new ConversationLinks(doubles.dependencies);
  const check = (
    url: string,
    conversationId: string | null,
    requestHost?: string,
  ): Promise<boolean> =>
    links.isEmbeddable(person, {
      url,
      conversationId,
      ...(requestHost ? { requestHost } : {}),
    });
  expect(await check("nonsense", null)).toBe(false);
  expect(await check("https://localhost/", null)).toBe(true);
  expect(await check("https://pages.example/", null)).toBe(true);
  expect(await check("https://asked.example/", null, "asked.example")).toBe(
    true,
  );
  expect(await check("https://global.example/", null)).toBe(true);
  expect(await check("https://member.example/", "c1")).toBe(true);
  expect(await check("https://other.example/", "c1")).toBe(false);
  expect(await check("https://member.example/", "bad id!")).toBe(true);
  doubles.findForMember.mockResolvedValue(null);
  expect(await check("https://other.example/", "c1")).toBe(false);
});

it("releases and withdraws domains for a conversation", async () => {
  const doubles = doublesOf();
  const links = new ConversationLinks(doubles.dependencies);
  await links.setReleased(person, {
    conversationId: "c1",
    domain: " Foo.Example ",
    isReleased: true,
  });
  expect(doubles.domains.add).toHaveBeenCalledWith("c1", {
    domain: "foo.example",
    addedBy: "u1",
    createdAt: NOW.toISOString(),
  });
  await links.setReleased(person, {
    conversationId: "c1",
    domain: "foo.example",
    isReleased: false,
  });
  expect(doubles.domains.remove).toHaveBeenCalledWith("c1", "foo.example");
  expect(doubles.publish).toHaveBeenCalledTimes(2);
});

it("refuses bad releases", async () => {
  const doubles = doublesOf();
  const links = new ConversationLinks(doubles.dependencies);
  await expect(
    links.setReleased(person, {
      conversationId: "c1",
      domain: 5,
      isReleased: true,
    }),
  ).rejects.toMatchObject({ code: "invalid" });
  await expect(
    links.setReleased(person, {
      conversationId: 5,
      domain: "a.example",
      isReleased: true,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    links.setReleased(person, {
      conversationId: "bad id!",
      domain: "a.example",
      isReleased: true,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
  doubles.findForMember.mockResolvedValue(null);
  await expect(
    links.setReleased(person, {
      conversationId: "c1",
      domain: "a.example",
      isReleased: true,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("releases and withdraws domains globally", async () => {
  const doubles = doublesOf();
  const links = new ConversationLinks(doubles.dependencies);
  await links.setGloballyReleased(person, {
    domain: "a.example",
    isReleased: true,
  });
  expect(doubles.domains.addGlobal).toHaveBeenCalledWith({
    domain: "a.example",
    addedBy: "u1",
    createdAt: NOW.toISOString(),
  });
  await links.setGloballyReleased(person, {
    domain: "a.example",
    isReleased: false,
  });
  expect(doubles.domains.removeGlobal).toHaveBeenCalledWith("a.example");
  await expect(
    links.setGloballyReleased(person, { domain: "", isReleased: true }),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("opens stored preview images", async () => {
  const doubles = doublesOf();
  const url = "https://a.example/";
  const links = new ConversationLinks(doubles.dependencies);
  await expect(links.openImage(5)).rejects.toMatchObject({ code: "not_found" });
  await expect(links.openImage("x".repeat(2001))).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(links.openImage(url)).rejects.toMatchObject({
    code: "not_found",
  });
  doubles.previews.find.mockResolvedValue(new Map([[url, previewOf(url)]]));
  await expect(links.openImage(url)).rejects.toMatchObject({
    code: "not_found",
  });
  doubles.previews.find.mockResolvedValue(
    new Map([
      [
        url,
        previewOf(url, { image: { storageName: "s", mimeType: "image/png" } }),
      ],
    ]),
  );
  expect(await links.openImage(url)).toEqual({ mimeType: "image/png", stream });
  expect(doubles.files.open).toHaveBeenCalledWith("s");
});

it("sweeps old previews and images", async () => {
  const doubles = doublesOf();
  await new ConversationLinks(doubles.dependencies).sweep();
  expect(doubles.previews.removeBefore).toHaveBeenCalledWith(
    "2026-05-09T12:00:00.000Z",
  );
  expect(doubles.files.remove).toHaveBeenCalledWith(["old"]);
  expect(doubles.files.sweep).toHaveBeenCalledWith(["keep"], 86_400_000);
});

it("refreshes a url without an answer", async () => {
  const doubles = doublesOf();
  await new ConversationLinks(doubles.dependencies).refresh(
    "https://a.example/",
  );
  expect(doubles.previews.save).toHaveBeenCalledWith({
    url: "https://a.example/",
    title: "",
    description: "",
    image: null,
    fetchedAt: NOW.toISOString(),
  });
  expect(doubles.files.remove).not.toHaveBeenCalled();
});

it("refreshes a url with page data and image", async () => {
  const doubles = doublesOf();
  doubles.fetcher.fetch.mockResolvedValue({
    title: "Title",
    description: "Desc",
    imageUrl: "https://a.example/i.png",
  });
  doubles.fetcher.fetchImage.mockResolvedValue({
    bytes: new Uint8Array([1, 2]),
    mimeType: "image/png",
  });
  doubles.previews.save.mockResolvedValue("replaced");
  await new ConversationLinks(doubles.dependencies).refresh(
    "https://a.example/",
  );
  expect(doubles.previews.save).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Title",
      image: { storageName: "stored", mimeType: "image/png" },
    }),
  );
  expect(doubles.files.remove).toHaveBeenCalledWith(["replaced"]);
});

it("stores no image when the file store gives none or the page has none", async () => {
  const doubles = doublesOf();
  const links = new ConversationLinks(doubles.dependencies);
  doubles.fetcher.fetch.mockResolvedValue({
    title: "T",
    description: "",
    imageUrl: null,
  });
  await links.refresh("https://a.example/");
  expect(doubles.fetcher.fetchImage).not.toHaveBeenCalled();
  doubles.fetcher.fetch.mockResolvedValue({
    title: "T",
    description: "",
    imageUrl: "https://a.example/i",
  });
  doubles.fetcher.fetchImage.mockResolvedValue(null);
  await links.refresh("https://a.example/");
  doubles.fetcher.fetchImage.mockResolvedValue({
    bytes: new Uint8Array([1]),
    mimeType: "image/png",
  });
  doubles.files.write.mockResolvedValue(null);
  doubles.fetcher.fetchImage.mockResolvedValue({
    bytes: new Uint8Array([1, 2]),
    mimeType: "image/png",
  });
  await links.refresh("https://a.example/");
  expect(doubles.previews.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ image: null }),
  );
});

it("uses the real clock without an injected one", async () => {
  const doubles = doublesOf(undefined, false);
  const links = new ConversationLinks(doubles.dependencies);
  await links.refresh("https://a.example/");
  const saved = doubles.previews.save.mock.calls[0]?.[0] as {
    fetchedAt: string;
  };
  expect(Date.parse(saved.fetchedAt)).toBeGreaterThan(NOW.getTime());
});
