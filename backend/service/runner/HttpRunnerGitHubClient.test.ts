import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpRunnerGitHubClient } from "./HttpRunnerGitHubClient";

import type { RunnerGitHubContext } from "./RunnerGitHubContext";

const PUBLIC_KEY = "ssh-ed25519 AAAAC3Nza";

function keyPayload(
  id: number,
  key = `${PUBLIC_KEY} comment`,
): {
  readonly id: number;
  readonly key: string;
  readonly title: string;
  readonly read_only: boolean;
} {
  return { id, key, title: "Runner", read_only: true };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function createClient(): { readonly client: HttpRunnerGitHubClient } {
  const context = {
    repository: vi.fn(() => Promise.resolve("owner/repo")),
    token: vi.fn(() => Promise.resolve("secret-token")),
  };
  const client = new HttpRunnerGitHubClient(
    context as unknown as RunnerGitHubContext,
  );
  return { client };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HttpRunnerGitHubClient.createKey", () => {
  const input = { projectId: "p1", key: PUBLIC_KEY, title: "Runner" };

  it("reuses an exact existing key without posting", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse([keyPayload(7)]));
    const { client } = createClient();

    const result = await client.createKey(input);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      mode: "http",
      accessible: null,
      repository: "owner/repo",
      key: {
        id: "7",
        key: `${PUBLIC_KEY} comment`,
        title: "Runner",
        readOnly: true,
      },
    });
  });

  it("posts a read-only key when none exists", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse(keyPayload(9, PUBLIC_KEY)));
    const { client } = createClient();

    const result = await client.createKey(input);

    const [url, options] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe("https://api.github.com/repos/owner/repo/keys");
    expect(options?.method).toBe("POST");
    expect(options?.body).toBe(
      JSON.stringify({ key: PUBLIC_KEY, title: "Runner", read_only: true }),
    );
    expect(result.key?.id).toBe("9");
  });

  it("rejects a created key that differs from the requested one", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse(keyPayload(9, "ssh-ed25519 OTHER")));
    const { client } = createClient();

    await expect(client.createKey(input)).rejects.toThrow(
      "GitHub deploy key mismatch",
    );
  });
});

describe("HttpRunnerGitHubClient.checkKey", () => {
  it("rejects a non-numeric key id", async () => {
    const { client } = createClient();

    await expect(client.checkKey("p1", "abc")).rejects.toThrow(
      "Invalid deploy key ID",
    );
  });

  it("reports the key with its policy", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(keyPayload(5)),
    );
    const { client } = createClient();

    const result = await client.checkKey("p1", "5");

    expect(result.key?.id).toBe("5");
  });

  it("reports a missing key as null", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}, 404));
    const { client } = createClient();

    const result = await client.checkKey("p1", "5");

    expect(result.key).toBeNull();
  });

  it("fails on a non-ok response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}, 500));
    const { client } = createClient();

    await expect(client.checkKey("p1", "5")).rejects.toThrow(
      "GitHub operation failed (500)",
    );
  });
});

describe("HttpRunnerGitHubClient.checkAccess", () => {
  it("reports access without a key lookup when no public key is given", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ full_name: "Owner/Repo" }),
    );
    const { client } = createClient();

    const result = await client.checkAccess("p1");

    expect(result).toMatchObject({
      accessible: true,
      key: null,
      readAccess: null,
      writeAccess: null,
    });
  });

  it("reports inaccessible repositories and write access from the key policy", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse({}, 404));
    const { client } = createClient();

    const denied = await client.checkAccess("p1");

    expect(denied.accessible).toBe(false);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ full_name: "other/name" }))
      .mockResolvedValueOnce(jsonResponse([keyPayload(3)]));

    const withKey = await client.checkAccess("p1", PUBLIC_KEY);

    expect(withKey).toMatchObject({
      accessible: false,
      readAccess: true,
      writeAccess: false,
    });
  });

  it("walks pages until a short page and finds no key", async () => {
    const full = Array.from({ length: 100 }, (_, index) =>
      keyPayload(index + 1, `ssh-ed25519 K${index}`),
    );
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ full_name: "owner/repo" }))
      .mockResolvedValueOnce(jsonResponse(full))
      .mockResolvedValueOnce(jsonResponse([]));
    const { client } = createClient();

    const result = await client.checkAccess("p1", PUBLIC_KEY);

    expect(result.key).toBeNull();
  });

  it("fails after the pagination limit", async () => {
    const full = Array.from({ length: 100 }, (_, index) =>
      keyPayload(index + 1, `ssh-ed25519 K${index}`),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(jsonResponse(full)),
    );
    const { client } = createClient();

    await expect(
      client.createKey({
        projectId: "p1",
        key: PUBLIC_KEY,
        title: "Runner",
      }),
    ).rejects.toThrow("GitHub deploy key pagination limit exceeded");
  });
});
