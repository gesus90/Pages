import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  isDirectLocalRunnerPeer,
  LOCAL_RUNNER_CONNECTION_ID,
  provisionLocalRunner,
} from "./LocalRunnerIdentity";
import { digest } from "./RunnerServiceSupport";

import type { Mock } from "vitest";
import type * as FileSystem from "node:fs/promises";
import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RunnerStore } from "./RunnerServiceSupport";

const lstatControl = vi.hoisted(() => ({
  failure: undefined as { readonly error: unknown } | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystem>();
  return {
    ...actual,
    lstat: (...parameters: Parameters<typeof actual.lstat>) =>
      lstatControl.failure
        ? Promise.reject(lstatControl.failure.error)
        : actual.lstat(...parameters),
  };
});

const TOKEN = "A".repeat(43);
const RUNNER_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ENDPOINT = `ws://127.0.0.1:3000/runner/v1/channel/${LOCAL_RUNNER_CONNECTION_ID}`;

let directory = "";

function configuration(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    endpoint: ENDPOINT,
    token: TOKEN,
    runnerId: RUNNER_ID,
    sessionId: SESSION_ID,
    ...overrides,
  });
}

async function writeConfiguration(
  content: string,
  mode = 0o600,
): Promise<string> {
  const file = path.join(directory, "runner.json");
  await writeFile(file, content, { mode });
  process.env.PAGES_LOCAL_RUNNER_CONFIG = file;
  return file;
}

interface StoreDouble {
  readonly find: Mock<() => Promise<RunnerRecord | null>>;
  readonly create: Mock<() => Promise<void>>;
}

function createStore(existing: RunnerRecord | null = null): StoreDouble {
  return {
    find: vi.fn(() => Promise.resolve(existing)),
    create: vi.fn(() => Promise.resolve()),
  };
}

function asStore(store: StoreDouble): RunnerStore {
  return store as unknown as RunnerStore;
}

beforeEach(async () => {
  const root = pagesTempDirectory("local-runner-identity-test");
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "case-"));
  lstatControl.failure = undefined;
});

afterEach(async () => {
  delete process.env.PAGES_LOCAL_RUNNER_CONFIG;
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe("provisionLocalRunner configuration", () => {
  it("does nothing without a configured file", async () => {
    const store = createStore();

    expect(await provisionLocalRunner(asStore(store))).toBeNull();
    expect(store.find).not.toHaveBeenCalled();
  });

  it("does nothing when the file does not exist", async () => {
    process.env.PAGES_LOCAL_RUNNER_CONFIG = path.join(
      directory,
      "missing.json",
    );

    expect(await provisionLocalRunner(asStore(createStore()))).toBeNull();
  });

  it.each([
    ["a non-ENOENT error code", { code: "EACCES" }],
    ["an error without a code", {}],
    ["a null rejection", null],
    ["a primitive rejection", "boom"],
  ])("rethrows %s", async (label, error) => {
    process.env.PAGES_LOCAL_RUNNER_CONFIG = path.join(directory, "x.json");
    lstatControl.failure = { error };

    await expect(provisionLocalRunner(asStore(createStore()))).rejects.toBe(
      error,
    );
  });

  it("rejects a file that is not private", async () => {
    await writeConfiguration(configuration(), 0o644);

    await expect(provisionLocalRunner(asStore(createStore()))).rejects.toThrow(
      "Local runner configuration must be owned and private",
    );
  });

  it("rejects a symbolic link and a directory", async () => {
    const target = await writeConfiguration(configuration());
    const link = path.join(directory, "link.json");
    await symlink(target, link);
    process.env.PAGES_LOCAL_RUNNER_CONFIG = link;

    await expect(provisionLocalRunner(asStore(createStore()))).rejects.toThrow(
      "owned and private",
    );

    process.env.PAGES_LOCAL_RUNNER_CONFIG = directory;

    await expect(provisionLocalRunner(asStore(createStore()))).rejects.toThrow(
      "owned and private",
    );
  });

  it("rejects ownership by another user, including a platform without user ids", async () => {
    await writeConfiguration(configuration());
    const getuid = vi.spyOn(process, "getuid").mockReturnValue(-1);

    await expect(provisionLocalRunner(asStore(createStore()))).rejects.toThrow(
      "owned and private",
    );

    getuid.mockRestore();
    const original = process.getuid;
    Object.defineProperty(process, "getuid", {
      value: undefined,
      configurable: true,
    });
    try {
      await expect(
        provisionLocalRunner(asStore(createStore())),
      ).rejects.toThrow("owned and private");
    } finally {
      Object.defineProperty(process, "getuid", {
        value: original,
        configurable: true,
      });
    }
  });

  it("rejects malformed configuration content", async () => {
    await writeConfiguration(configuration({ token: "short" }));

    await expect(
      provisionLocalRunner(asStore(createStore())),
    ).rejects.toThrow();
  });
});

describe("provisionLocalRunner endpoint", () => {
  it.each([
    ["scheme", ENDPOINT.replace("ws:", "wss:")],
    ["host", ENDPOINT.replace("127.0.0.1", "localhost")],
    ["path", "ws://127.0.0.1:3000/runner/v1/channel/other"],
    ["user name", ENDPOINT.replace("ws://", "ws://user@")],
    ["password", ENDPOINT.replace("ws://", "ws://:secret@")],
    ["query", `${ENDPOINT}?x=1`],
    ["fragment", `${ENDPOINT}#x`],
  ])("rejects a different %s", async (label, endpoint) => {
    await writeConfiguration(configuration({ endpoint }));
    const store = createStore();

    await expect(provisionLocalRunner(asStore(store))).rejects.toThrow(
      "Local runner requires a direct IPv4 loopback endpoint",
    );
    expect(store.create).not.toHaveBeenCalled();
  });
});

describe("provisionLocalRunner registration", () => {
  it("creates the record of a new machine identity", async () => {
    await writeConfiguration(configuration());
    const store = createStore();

    const record = await provisionLocalRunner(asStore(store));

    expect(record).toEqual({
      connectionId: LOCAL_RUNNER_CONNECTION_ID,
      runnerId: RUNNER_ID,
      tokenHash: digest(TOKEN),
      connectionRevision: 1,
      state: {
        version: 1,
        sessionId: SESSION_ID,
        sequence: 0,
        lastEventId: null,
        jobs: [],
      },
    });
    expect(store.create).toHaveBeenCalledWith(record);
  });

  it("returns an existing matching record untouched", async () => {
    await writeConfiguration(configuration());
    const existing: RunnerRecord = {
      connectionId: LOCAL_RUNNER_CONNECTION_ID,
      runnerId: RUNNER_ID,
      tokenHash: digest(TOKEN),
      connectionRevision: 4,
      state: {
        version: 1,
        sessionId: SESSION_ID,
        sequence: 9,
        lastEventId: null,
        jobs: [],
      },
    };
    const store = createStore(existing);

    expect(await provisionLocalRunner(asStore(store))).toBe(existing);
    expect(store.create).not.toHaveBeenCalled();
  });

  it.each([
    ["another runner", { runnerId: SESSION_ID, tokenHash: digest(TOKEN) }],
    [
      "another token",
      { runnerId: RUNNER_ID, tokenHash: digest("B".repeat(43)) },
    ],
  ])("refuses an existing record of %s", async (label, changed) => {
    await writeConfiguration(configuration());
    const store = createStore({
      connectionId: LOCAL_RUNNER_CONNECTION_ID,
      connectionRevision: 1,
      state: {
        version: 1,
        sessionId: SESSION_ID,
        sequence: 0,
        lastEventId: null,
        jobs: [],
      },
      ...changed,
    });

    await expect(provisionLocalRunner(asStore(store))).rejects.toThrow(
      "Local runner identity changed; restore the original configuration",
    );
  });
});

describe("isDirectLocalRunnerPeer", () => {
  it.each(["127.0.0.1", "::ffff:127.0.0.1"])("accepts %s", (address) => {
    expect(isDirectLocalRunnerPeer(address, { host: "x" })).toBe(true);
  });

  it.each([
    [undefined, {}],
    ["10.0.0.1", {}],
    ["127.0.0.1", { forwarded: "for=1.1.1.1" }],
    ["127.0.0.1", { "x-forwarded-for": "1.1.1.1" }],
  ])("rejects %s with headers %j", (address, headers) => {
    expect(isDirectLocalRunnerPeer(address, headers)).toBe(false);
  });
});
