import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { OfflineRunnerGitHubClient } from "./OfflineRunnerGitHubClient";

import type { RunnerDeployKeyRepository } from "@/backend/database/repositories/runner/RunnerDeployKeyRepository";
import type { RunnerGitHubContext } from "./RunnerGitHubContext";

interface StoredKey {
  readonly id: string;
  readonly key: string;
  readonly title: string;
}

function createClient(): {
  readonly client: OfflineRunnerGitHubClient;
  readonly keys: {
    readonly create: Mock<
      (input: { key: string; title: string }) => Promise<StoredKey>
    >;
    readonly list: Mock<() => Promise<StoredKey[]>>;
  };
} {
  const keys = {
    create: vi.fn((input: { key: string; title: string }) =>
      Promise.resolve({ id: "k1", key: input.key, title: input.title }),
    ),
    list: vi.fn(() =>
      Promise.resolve([{ id: "k1", key: "ssh-ed25519 A", title: "T" }]),
    ),
  };
  const context = { repository: vi.fn(() => Promise.resolve("owner/repo")) };
  const client = new OfflineRunnerGitHubClient(
    keys as unknown as RunnerDeployKeyRepository,
    context as unknown as RunnerGitHubContext,
  );
  return { client, keys };
}

describe("OfflineRunnerGitHubClient", () => {
  it("registers a key in Pages state only", async () => {
    const { client, keys } = createClient();

    const result = await client.createKey({
      projectId: "p1",
      key: "ssh-ed25519 A",
      title: "T",
    });

    expect(keys.create).toHaveBeenCalledOnce();
    expect(result).toEqual({
      mode: "offline",
      accessible: null,
      repository: "owner/repo",
      key: { id: "k1", key: "ssh-ed25519 A", title: "T" },
    });
  });

  it("finds a recorded key or reports null", async () => {
    const { client } = createClient();

    expect((await client.checkKey("p1", "k1")).key?.id).toBe("k1");
    expect((await client.checkKey("p1", "other")).key).toBeNull();
  });

  it("returns repository metadata with unknown access", async () => {
    const { client } = createClient();

    expect(await client.checkAccess("p1")).toEqual({
      mode: "offline",
      accessible: null,
      key: null,
      repository: "owner/repo",
    });
  });
});
