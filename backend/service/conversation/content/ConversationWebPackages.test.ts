import { Readable } from "node:stream";

import { beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { ConversationWebPackages } from "./ConversationWebPackages";
import { WebPackageError } from "./ConversationWebPackageFiles";

import type { ConversationWebPackagesDependencies } from "./ConversationWebPackages";
import type { InspectedWebPackage } from "./ConversationWebPackageFiles";
import type { StoredConversationAttachment } from "@/backend/database/repositories/conversation/ConversationAttachmentRepository";
import type { User } from "@/definition/User";

const system = vi.hoisted(() => ({
  createReadStream: vi.fn(),
  stat: vi.fn(),
}));

vi.mock("node:fs", () => ({ createReadStream: system.createReadStream }));
vi.mock("node:fs/promises", () => ({ stat: system.stat }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const NOW = new Date("2026-05-10T12:00:00.000Z");
const person = doubleOf<User>({ id: "u1" });
const HASH = "a".repeat(64);
const MIME = "application/vnd.pages.web-package+json";
const TOKEN = "A".repeat(43);

const manifest = {
  format: "pages-web-package",
  version: 1,
  engine: { name: "godot", version: "4.3" },
  renderer: "compatibility",
  threads: false,
  executable: "game",
  files: [
    { path: "game.js", sizeBytes: 3, sha256: HASH },
    { path: "game.wasm", sizeBytes: 4, sha256: HASH },
    { path: "game.pck", sizeBytes: 5, sha256: HASH },
  ],
};

const storedFiles = manifest.files.map((file) => ({
  ...file,
  storageName: `s-${file.path}`,
  mimeType: "text/plain",
}));

function attachmentOf(
  overrides: Partial<StoredConversationAttachment> = {},
): StoredConversationAttachment {
  return {
    id: "att1",
    conversationId: "c1",
    messageId: "m1",
    uploaderId: "u1",
    name: "n",
    mimeType: MIME,
    sizeBytes: 1,
    storageName: "manifest-store",
    position: 0,
    thumbnail: null,
    createdAt: "2026-05-01T00:00:00.000Z",
    ...overrides,
  };
}

function inspectedOf(
  overrides: Partial<InspectedWebPackage["manifest"]> = {},
  directoryName = "dir",
): InspectedWebPackage {
  return {
    manifest: doubleOf<InspectedWebPackage["manifest"]>({
      ...manifest,
      ...overrides,
    }),
    manifestBytes: Buffer.from("{}"),
    directoryName,
    files: [
      ...manifest.files.map((file) => ({
        path: file.path,
        sourcePath: `/src/${file.path}`,
        mimeType: "text/plain",
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
      })),
      {
        path: "poster.png",
        sourcePath: "/src/poster.png",
        mimeType: "image/png",
        sizeBytes: 1,
        sha256: HASH,
      },
    ],
  };
}

interface Built {
  readonly service: ConversationWebPackages;
  readonly packages: Record<string, Mock>;
  readonly attachments: Record<string, Mock>;
  readonly staging: Record<string, Mock>;
  readonly conversations: Record<string, Mock>;
  readonly files: Record<string, Mock>;
}

function build(
  options: Partial<ConversationWebPackagesDependencies> = {},
): Built {
  const packages = {
    insertFiles: vi.fn(async () => undefined),
    insertGrant: vi.fn(async () => undefined),
    findGrant: vi.fn(async () => ({
      attachmentId: "att1",
      userId: "u1",
      expiresAt: "2026-05-10T12:10:00.000Z",
      revokedAt: null,
    })),
    revokeGrant: vi.fn(async () => undefined),
    files: vi.fn(async () => storedFiles),
  };
  const attachments = { find: vi.fn(async () => attachmentOf()) };
  const staging = {
    stage: vi.fn(async () => attachmentOf({ id: "staged" })),
    release: vi.fn(async () => undefined),
  };
  const conversations = { findForMember: vi.fn(async () => ({ id: "c1" })) };
  const sizes = [3, 4, 5, 1];
  const files = {
    write: vi.fn(
      async (source: unknown, limits: { readonly limitFor: () => number }) => {
        limits.limitFor();
        const size = sizes[(files.write.mock.calls.length - 1) % 4] ?? 0;
        return { storageName: "stored", size, checksum: HASH };
      },
    ),
    open: vi.fn(() => Readable.from([Buffer.from(JSON.stringify(manifest))])),
    remove: vi.fn(async () => undefined),
  };
  const dependencies = doubleOf<ConversationWebPackagesDependencies>({
    packages,
    attachments,
    staging,
    conversations,
    files,
    now: () => NOW,
    ...options,
  });
  return {
    service: new ConversationWebPackages(dependencies),
    packages,
    attachments,
    staging,
    conversations,
    files,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  system.createReadStream.mockImplementation(() => Readable.from([]));
  system.stat.mockResolvedValue({ size: 10 });
});

it("knows where the players run", () => {
  const same = build({
    playerOrigin: "https://a.example",
    publicUrl: "https://a.example/x",
  }).service;
  expect(same.isOwnOrigin).toBe(false);
  expect(same.playerFrameOrigin).toBeNull();
  expect(same.servesHost("https://other.example/")).toBe(true);
  expect(build({ playerOrigin: "https://a.example" }).service.isOwnOrigin).toBe(
    false,
  );
  expect(build({ publicUrl: "https://a.example" }).service.isOwnOrigin).toBe(
    false,
  );
  const own = build({
    playerOrigin: "https://play.example",
    publicUrl: "https://a.example",
  }).service;
  expect(own.isOwnOrigin).toBe(true);
  expect(own.playerFrameOrigin).toBe("https://play.example");
  expect(own.servesHost("https://play.example/x")).toBe(true);
  expect(own.servesHost("https://a.example/x")).toBe(false);
});

it("stages a package with a small poster", async () => {
  const { service, staging, packages, files } = build();
  const result = await service.stage(
    { conversationId: "c1", senderId: "u1" },
    inspectedOf({ poster: "poster.png", title: "My/Game" }),
  );
  expect(result.id).toBe("staged");
  expect(files.write).toHaveBeenCalledTimes(4);
  expect(packages.insertFiles).toHaveBeenCalledWith(
    "staged",
    expect.any(Array),
  );
  const staged = staging.stage.mock.calls[0]?.[1] as {
    name: string;
    thumbnail?: unknown;
    source: AsyncIterable<Uint8Array>;
  };
  expect(staged.name).toBe("My Game.pages-web-export.json");
  expect(staged.thumbnail).toBeDefined();
  const chunks: Uint8Array[] = [];
  for await (const chunk of staged.source) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("{}");
});

it("names the attachment after the directory or the plain name", async () => {
  const { service, staging } = build();
  const target = { conversationId: "c1", senderId: "u1" };
  const nameOf = (): string =>
    (staging.stage.mock.calls.at(-1)?.[1] as { name: string }).name;
  await service.stage(target, inspectedOf({}, "folder"));
  expect(nameOf()).toBe("folder.pages-web-export.json");
  await service.stage(target, inspectedOf({}, "///"));
  expect(nameOf()).toBe("pages-web-export.json");
});

it("leaves the poster out when it is large or not listed", async () => {
  const { service, staging } = build();
  const target = { conversationId: "c1", senderId: "u1" };
  system.stat.mockResolvedValue({ size: 2 * 1024 * 1024 });
  await service.stage(target, inspectedOf({ poster: "poster.png" }));
  expect(staging.stage.mock.calls[0]?.[1]).not.toHaveProperty("thumbnail");
  await service.stage(target, inspectedOf());
  expect(staging.stage.mock.calls[1]?.[1]).not.toHaveProperty("thumbnail");
});

it("refuses files that changed and removes what was stored", async () => {
  const { service, files } = build();
  files.write.mockResolvedValue({ storageName: "x", size: 99, checksum: HASH });
  await expect(
    service.stage({ conversationId: "c1", senderId: "u1" }, inspectedOf()),
  ).rejects.toMatchObject({ refusal: "checksum" });
  expect(files.remove).toHaveBeenCalledWith(["x"]);
  files.write.mockResolvedValue({
    storageName: "x",
    size: 3,
    checksum: "b".repeat(64),
  });
  await expect(
    service.stage({ conversationId: "c1", senderId: "u1" }, inspectedOf()),
  ).rejects.toMatchObject({ refusal: "checksum" });
});

it("reports a file that could not be stored", async () => {
  const { service, files } = build();
  files.write.mockRejectedValue(new Error("disk"));
  await expect(
    service.stage({ conversationId: "c1", senderId: "u1" }, inspectedOf()),
  ).rejects.toMatchObject({ refusal: "storeFailed" });
  expect(logCaughtError).toHaveBeenCalled();
});

it("releases the attachment when the files cannot be recorded", async () => {
  const { service, staging, packages, files } = build();
  packages.insertFiles.mockRejectedValue(new Error("db"));
  await expect(
    service.stage({ conversationId: "c1", senderId: "u1" }, inspectedOf()),
  ).rejects.toMatchObject({ refusal: "storeFailed" });
  expect(staging.release).toHaveBeenCalledWith("u1", ["staged"]);
  expect(files.remove).toHaveBeenCalled();
});

it("keeps a package error raised while staging", async () => {
  const { service, staging } = build();
  staging.stage.mockRejectedValue(new WebPackageError("files"));
  await expect(
    service.stage({ conversationId: "c1", senderId: "u1" }, inspectedOf()),
  ).rejects.toMatchObject({ refusal: "files" });
  expect(staging.release).not.toHaveBeenCalled();
});

it("starts a player on the origin of Pages", async () => {
  const { service, packages } = build();
  const session = await service.grant(person, "att1");
  expect(session.url).toMatch(
    /^\/chat-player\/[A-Za-z0-9_-]{43}\/index\.html$/u,
  );
  expect(session).toMatchObject({
    isOwnOrigin: false,
    expiresAt: "2026-05-10T12:30:00.000Z",
  });
  expect(packages.insertGrant).toHaveBeenCalledWith(
    expect.objectContaining({
      attachmentId: "att1",
      userId: "u1",
      staleBefore: "2026-05-09T12:00:00.000Z",
    }),
  );
});

it("starts a player on an own origin and with the real clock", async () => {
  const { service } = build({
    playerOrigin: "https://play.example",
    publicUrl: "https://a.example",
  });
  expect((await service.grant(person, "att1")).url).toMatch(
    /^\/chat\/player-frame\//u,
  );
  const clock = build({ now: undefined as never });
  expect((await clock.service.grant(person, "att1")).expiresAt).toBeTruthy();
});

it("refuses a player for packages that are not visible", async () => {
  const { service, attachments, conversations } = build();
  const refuse = async (id: unknown): Promise<unknown> =>
    service.grant(person, id).catch((error: unknown) => error);
  expect(await refuse(5)).toMatchObject({ code: "not_found" });
  expect(await refuse("bad id!")).toMatchObject({ code: "not_found" });
  attachments.find.mockResolvedValue(null);
  expect(await refuse("att1")).toMatchObject({ code: "not_found" });
  for (const overrides of [
    { messageId: null },
    { mimeType: "text/plain" },
    { expiredAt: "2026-05-02T00:00:00.000Z" },
  ]) {
    attachments.find.mockResolvedValue(attachmentOf(overrides));
    expect(await refuse("att1")).toMatchObject({ code: "not_found" });
  }
  attachments.find.mockResolvedValue(attachmentOf());
  conversations.findForMember.mockResolvedValue(null);
  expect(await refuse("att1")).toMatchObject({ code: "not_found" });
});

it("refuses a player for manifests that are broken or incomplete", async () => {
  const { service, files, packages } = build();
  const refuse = async (): Promise<unknown> =>
    service.grant(person, "att1").catch((error: unknown) => error);
  files.open.mockImplementation(() => {
    throw new Error("gone");
  });
  expect(await refuse()).toMatchObject({ code: "not_found" });
  files.open.mockImplementation(() => Readable.from(["x".repeat(70_000)]));
  expect(await refuse()).toMatchObject({ code: "not_found" });
  files.open.mockImplementation(() => Readable.from(["{nope"]));
  expect(await refuse()).toMatchObject({ code: "not_found" });
  files.open.mockImplementation(() => Readable.from(["{}"]));
  expect(await refuse()).toMatchObject({ code: "not_found" });
  files.open.mockImplementation(() =>
    Readable.from([Buffer.from(JSON.stringify(manifest))]),
  );
  packages.files.mockResolvedValue(storedFiles.slice(1));
  expect(await refuse()).toMatchObject({ code: "not_found" });
  packages.files.mockResolvedValue(
    storedFiles.map((file, index) =>
      index === 2 ? { ...file, sha256: "b".repeat(64) } : file,
    ),
  );
  expect(await refuse()).toMatchObject({ code: "not_found" });
  packages.files.mockResolvedValue(
    storedFiles.map((file, index) =>
      index === 2 ? { ...file, sizeBytes: 9 } : file,
    ),
  );
  expect(await refuse()).toMatchObject({ code: "not_found" });
  packages.files.mockResolvedValue(
    storedFiles.concat(
      storedFiles.slice(0, 1).map((file) => ({ ...file, path: "extra" })),
    ),
  );
  expect(await refuse()).toMatchObject({ code: "not_found" });
});

it("gives the frame address of a start on an own origin", async () => {
  const { service, packages } = build({
    playerOrigin: "https://play.example",
    publicUrl: "https://a.example",
  });
  expect(await service.playerFrameAddress(person, TOKEN)).toBe(
    `https://play.example/chat-player/${TOKEN}/index.html`,
  );
  await expect(
    service.playerFrameAddress(doubleOf<User>({ id: "u2" }), TOKEN),
  ).rejects.toMatchObject({ code: "not_found" });
  packages.findGrant.mockResolvedValue(null);
  await expect(service.playerFrameAddress(person, TOKEN)).rejects.toMatchObject(
    {
      code: "not_found",
    },
  );
  await expect(
    build().service.playerFrameAddress(person, TOKEN),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("refuses starts that are unknown, stopped or ended", async () => {
  const { service, packages } = build();
  const open = async (token: unknown): Promise<unknown> =>
    service
      .openPlayerFile(token, "index.html")
      .catch((error: unknown) => error);
  expect(await open(5)).toMatchObject({ code: "not_found" });
  expect(await open("short")).toMatchObject({ code: "not_found" });
  packages.findGrant.mockResolvedValue({
    attachmentId: "att1",
    userId: "u1",
    expiresAt: "2026-05-10T12:10:00.000Z",
    revokedAt: "2026-05-10T12:01:00.000Z",
  });
  expect(await open(TOKEN)).toMatchObject({ code: "not_found" });
  packages.findGrant.mockResolvedValue({
    attachmentId: "att1",
    userId: "u1",
    expiresAt: "2026-05-10T11:00:00.000Z",
    revokedAt: null,
  });
  expect(await open(TOKEN)).toMatchObject({ code: "not_found" });
  packages.findGrant.mockResolvedValue(null);
  expect(await open(TOKEN)).toMatchObject({ code: "not_found" });
});

it("revokes a start of the account", async () => {
  const { service, packages } = build();
  await service.revoke(person, 5);
  await service.revoke(person, "short");
  expect(packages.revokeGrant).not.toHaveBeenCalled();
  await service.revoke(person, TOKEN);
  expect(packages.revokeGrant).toHaveBeenCalledWith(
    expect.stringMatching(/^[0-9a-f]{64}$/u),
    "u1",
    NOW.toISOString(),
  );
});

it("serves the entry page, the start script and the files of a package", async () => {
  const { service, files } = build();
  const entry = await service.openPlayerFile(TOKEN, "index.html");
  expect(entry).toMatchObject({ mimeType: "text/html; charset=utf-8" });
  expect(entry.policy).toContain("frame-ancestors 'self'");
  expect(typeof entry.body).toBe("string");
  const boot = await service.openPlayerFile(TOKEN, "pages-player.js");
  expect(boot.mimeType).toBe("text/javascript; charset=utf-8");
  files.open.mockClear();
  files.open.mockImplementation(() =>
    Readable.from([Buffer.from(JSON.stringify(manifest))]),
  );
  const file = await service.openPlayerFile(TOKEN, "game.wasm");
  expect(file).toMatchObject({ mimeType: "text/plain", sizeBytes: 4 });
  expect(files.open).toHaveBeenLastCalledWith("s-game.wasm");
  await expect(service.openPlayerFile(TOKEN, "nope.bin")).rejects.toMatchObject(
    {
      code: "not_found",
    },
  );
  await expect(service.openPlayerFile(TOKEN, 5)).rejects.toMatchObject({
    code: "not_found",
  });
});

it("lets only Pages frame a player of an own origin", async () => {
  const { service } = build({
    playerOrigin: "https://play.example",
    publicUrl: "https://a.example/path",
  });
  const entry = await service.openPlayerFile(TOKEN, "index.html");
  expect(entry.policy).toContain("frame-ancestors https://a.example");
});
