import { describe, expect, it, vi } from "vitest";

import { McpStorageService } from "./McpStorageService";
import { readMcpStorageInput } from "./McpStorageRequest";

import type { McpStorageCall } from "./McpStorageService";
import type { StorageAccountFiles } from "@/backend/service/google/StorageAccountFiles";
import type { StorageOperation } from "@/definition/GoogleDriveFiles";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const ok = { ok: true, value: { done: true } };

function call(
  fields: Record<string, unknown> = {},
  bytes: Uint8Array<ArrayBuffer> | null = null,
): McpStorageCall {
  const input = readMcpStorageInput(fields);
  if (input === null) throw new Error("fixture input is invalid");
  return { input, userId: "u1", bytes };
}

function fixture(overrides: {
  reader?: Record<string, unknown>;
  writer?: Record<string, unknown>;
  capabilities?: unknown;
}): McpStorageService {
  const reader = {
    quota: vi.fn(async () => ok),
    list: vi.fn(async () => ({
      ok: true,
      value: { items: [], nextPageToken: "n" },
    })),
    search: vi.fn(async () => ({
      ok: true,
      value: { items: [], nextPageToken: null },
    })),
    stat: vi.fn(async () => ok),
    resolvePath: vi.fn(async () => ok),
    read: vi.fn(async () => ok),
    download: vi.fn(async () => ok),
    ...overrides.reader,
  };
  const writer = {
    createFolder: vi.fn(async () => ok),
    copy: vi.fn(async () => ok),
    move: vi.fn(async () => ok),
    rename: vi.fn(async () => ok),
    trash: vi.fn(async () => ok),
    restore: vi.fn(async () => ok),
    deletePermanently: vi.fn(async () => ok),
    confirm: vi.fn(async () => ok),
    upload: vi.fn(async () => ok),
    update: vi.fn(async () => ok),
    ...overrides.writer,
  };
  return new McpStorageService(
    stub<StorageAccountFiles>({
      reader,
      writer,
      capabilities:
        overrides.capabilities === undefined
          ? async () => ({
              ok: true,
              value: { operations: ["list", "batch"] },
            })
          : async () => overrides.capabilities,
    }),
  );
}

const failure = { ok: false, error: { code: "not_found" } };

describe("McpStorageService reads", () => {
  it("removes batch from the capabilities and passes failures through", async () => {
    await expect(fixture({}).run("capabilities", call())).resolves.toEqual({
      ok: true,
      value: { operations: ["list"] },
    });
    await expect(
      fixture({ capabilities: failure }).run("capabilities", call()),
    ).resolves.toEqual(failure);
  });

  it("answers quota, stat, resolve_path and read", async () => {
    const service = fixture({});
    for (const operation of ["quota", "stat", "resolve_path", "read"] as const)
      await expect(service.run(operation, call())).resolves.toEqual(ok);
  });

  it("lists with a cursor, the root default and the trash flag", async () => {
    const list = vi.fn(async () => ({
      ok: true,
      value: { items: [], nextPageToken: "n" },
    }));
    const service = fixture({ reader: { list } });
    await expect(service.run("list", call({ trash: "1" }))).resolves.toEqual({
      ok: true,
      value: { items: [], nextPageToken: "n", nextCursor: "n" },
    });
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "root", isTrash: true }),
    );
    await service.run("list", call({ ref: "r", trash: "true" }));
    await service.run("list", call({ trash: true }));
    await service.run("list", call({ trash: "0" }));
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ isTrash: false }),
    );
  });

  it("passes list and search failures through", async () => {
    const service = fixture({
      reader: { list: async () => failure, search: async () => failure },
    });
    await expect(service.run("list", call())).resolves.toEqual(failure);
    await expect(service.run("search", call())).resolves.toEqual(failure);
  });

  it("searches with a cursor", async () => {
    await expect(
      fixture({}).run("search", call({ query: "q" })),
    ).resolves.toEqual({
      ok: true,
      value: { items: [], nextPageToken: null, nextCursor: null },
    });
  });

  it("opens a download", async () => {
    const input = call({ ref: "r" }).input;
    await expect(fixture({}).download(input)).resolves.toEqual(ok);
  });
});

describe("McpStorageService writes", () => {
  it("routes each write to the writer", async () => {
    const service = fixture({});
    const operations: StorageOperation[] = [
      "create_folder",
      "copy",
      "move",
      "rename",
      "delete",
      "restore",
      "delete_permanently",
    ];
    for (const operation of operations)
      await expect(service.run(operation, call({ ref: "r" }))).resolves.toEqual(
        ok,
      );
  });

  it("requires an action for a confirmation", async () => {
    const service = fixture({});
    await expect(service.run("confirm", call())).resolves.toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    await expect(
      service.run("confirm", call({ action: "delete" })),
    ).resolves.toEqual(ok);
  });

  it("uploads and updates only with bytes", async () => {
    const service = fixture({});
    const bytes = new Uint8Array(new ArrayBuffer(2));
    for (const operation of ["upload", "update"] as const) {
      await expect(service.run(operation, call())).resolves.toEqual({
        ok: false,
        error: { code: "invalid_request" },
      });
      await expect(service.run(operation, call({}, bytes))).resolves.toEqual(
        ok,
      );
    }
  });

  it("rejects an unsupported operation", async () => {
    await expect(fixture({}).run("batch", call())).resolves.toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
  });
});
