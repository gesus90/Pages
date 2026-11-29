import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { shrinkAvatarImage } from "./PicaMobileAvatarImage";
import { PicaMobileAvatars } from "./PicaMobileAvatars";

import type {
  PicaMobileAvatarSource,
  PicaMobileMemberAvatarSource,
} from "./PicaMobileAvatars";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./PicaMobileAvatarImage", () => ({ shrinkAvatarImage: vi.fn() }));

function stub<T>(value: unknown): T {
  return value as T;
}

const imageUser = stub<User>({ id: "u1", avatarType: "image" });
const bytes = Buffer.from("stored image");
const digest = createHash("sha256").update(bytes).digest("hex");
const stored = { mimeType: "image/png", sha256: digest };
const shrunk = { mimeType: "image/png", data: Buffer.from("small") };

function source(
  overrides: Record<string, unknown> = {},
): PicaMobileAvatarSource & PicaMobileMemberAvatarSource {
  return {
    getAvatarDigest: vi.fn(async () => stored),
    getImageAvatarDigests: vi.fn(async () => new Map([["u1", stored]])),
    getAvatar: vi.fn(async () => ({ mimeType: "image/png", data: bytes })),
    ...overrides,
  } as unknown as PicaMobileAvatarSource & PicaMobileMemberAvatarSource;
}

beforeEach(() => {
  vi.mocked(shrinkAvatarImage).mockReset();
  vi.mocked(shrinkAvatarImage).mockResolvedValue(shrunk);
});

describe("PicaMobileAvatars.current", () => {
  it("has no avatar for an account without an image avatar", async () => {
    await expect(
      new PicaMobileAvatars().current(source(), stub<User>({ id: "u1" })),
    ).resolves.toBeNull();
  });

  it("has no avatar without a stored digest", async () => {
    await expect(
      new PicaMobileAvatars().current(
        source({ getAvatarDigest: async () => null }),
        imageUser,
      ),
    ).resolves.toBeNull();
  });

  it("delivers the shrunken image with a digest version and caches it", async () => {
    const avatars = new PicaMobileAvatars();
    const users = source();

    const first = await avatars.current(users, imageUser);
    const second = await avatars.current(users, imageUser);

    expect(first).toEqual({ ...shrunk, version: digest.slice(0, 32) });
    expect(second).toBe(first);
    expect(shrinkAvatarImage).toHaveBeenCalledTimes(1);
  });

  it("decodes one image once for concurrent requests", async () => {
    const avatars = new PicaMobileAvatars();
    const users = source();

    const results = await Promise.all([
      avatars.current(users, imageUser),
      avatars.current(users, imageUser),
    ]);

    expect(results[1]).toBe(results[0]);
    expect(shrinkAvatarImage).toHaveBeenCalledTimes(1);
  });

  it("has no avatar for an unsupported image type", async () => {
    await expect(
      new PicaMobileAvatars().current(
        source({
          getAvatarDigest: async () => ({ ...stored, mimeType: "image/gif" }),
        }),
        imageUser,
      ),
    ).resolves.toBeNull();
  });

  it("has no avatar when the image vanished", async () => {
    await expect(
      new PicaMobileAvatars().current(
        source({ getAvatar: async () => null }),
        imageUser,
      ),
    ).resolves.toBeNull();
  });

  it("logs a failing decoder without caching the failure", async () => {
    const avatars = new PicaMobileAvatars();
    const failure = new Error("no canvas");

    vi.mocked(shrinkAvatarImage).mockRejectedValueOnce(failure);

    await expect(avatars.current(source(), imageUser)).resolves.toBeNull();
    expect(logCaughtError).toHaveBeenCalledWith("PicaMobileAvatars", failure);
    await expect(avatars.current(source(), imageUser)).resolves.toMatchObject({
      data: shrunk.data,
    });
  });

  it("caches an undeliverable image as missing", async () => {
    const avatars = new PicaMobileAvatars();

    vi.mocked(shrinkAvatarImage).mockResolvedValue(null);

    await expect(avatars.current(source(), imageUser)).resolves.toBeNull();
    await expect(avatars.current(source(), imageUser)).resolves.toBeNull();
    expect(shrinkAvatarImage).toHaveBeenCalledTimes(1);
  });
});

describe("PicaMobileAvatars.ofAccount", () => {
  it("has no avatar for an unknown account", async () => {
    await expect(
      new PicaMobileAvatars().ofAccount(source(), "other"),
    ).resolves.toBeNull();
  });

  it("delivers the avatar of a member", async () => {
    await expect(
      new PicaMobileAvatars().ofAccount(source(), "u1"),
    ).resolves.toMatchObject({ version: digest.slice(0, 32) });
  });
});

describe("PicaMobileAvatars.versions", () => {
  it("lists versions of deliverable images only", async () => {
    const avatars = new PicaMobileAvatars();
    const other = { mimeType: "image/png", sha256: "b".repeat(64) };
    const users = source({
      getImageAvatarDigests: async () =>
        new Map([
          ["u1", stored],
          ["u2", { ...stored, mimeType: "image/gif" }],
          ["u3", other],
        ]),
    });

    vi.mocked(shrinkAvatarImage).mockResolvedValueOnce(null);
    await avatars.ofAccount(
      source({
        getAvatar: async () => ({ mimeType: "image/png", data: bytes }),
      }),
      "u1",
    );

    expect([...(await avatars.versions(users, ["u1", "u2", "u3"]))]).toEqual([
      ["u3", "b".repeat(32)],
    ]);
  });
});
