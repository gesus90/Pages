import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  operations: [] as string[],
  real: [] as string[],
  run: vi.fn(),
  readMcpStorageInput: vi.fn(),
  readUploadConflict: vi.fn(),
}));

vi.mock("@/definition/GoogleDriveFiles", async (original) => {
  const actual = await original<{ STORAGE_OPERATIONS: readonly string[] }>();
  mocks.real.push(...actual.STORAGE_OPERATIONS);
  return { ...actual, STORAGE_OPERATIONS: mocks.operations };
});
vi.mock("@/backend/service/mcp/storage/McpStorageRequest", () => ({
  UPLOAD_CONFLICT_MESSAGE: "conflict message",
  readMcpStorageInput: mocks.readMcpStorageInput,
  readUploadConflict: mocks.readUploadConflict,
}));
vi.mock("@/backend/service/mcp/storage/McpStorageService", () => ({
  McpStorageService: class {
    public readonly run = mocks.run;
  },
}));

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { RepositoryReadError } from "@/definition/RepositoryRead";

import {
  AgentFileOperationService,
  type AgentFileDependencies,
} from "./AgentFileOperationService";

import type { AgentIdentity } from "@/definition/McpAuthorization";

const identity = { userId: "user" } as unknown as AgentIdentity;

const repositoriesRun = vi.fn();
const claim = vi.fn();
const finish = vi.fn(async () => {});
const allows = vi.fn(async () => true);
const context = vi.fn(async () => ({}));

function service(): AgentFileOperationService {
  return new AgentFileOperationService({
    files: { forAccount: () => ({}) },
    access: { context, allows },
    repositories: { run: repositoriesRun },
    receipts: { claim, finish },
  } as unknown as AgentFileDependencies);
}

async function failure(work: Promise<unknown>): Promise<AgentOperationError> {
  try {
    await work;
  } catch (error: unknown) {
    if (error instanceof AgentOperationError) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

function fingerprintOf(input: Record<string, unknown>): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        Object.entries(input).sort(([left], [right]) =>
          left.localeCompare(right),
        ),
      ),
    )
    .digest("hex");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.operations.splice(0, mocks.operations.length, ...mocks.real);
  mocks.readUploadConflict.mockReturnValue(undefined);
  mocks.readMcpStorageInput.mockReturnValue({ parsed: true });
  mocks.run.mockResolvedValue({ ok: true, value: 1 });
  allows.mockResolvedValue(true);
  context.mockResolvedValue({});
  claim.mockResolvedValue(null);
});

describe("dispatch", () => {
  it("leaves other operation families alone", async () => {
    expect(await service().handle(identity, "tickets.read", {})).toBeNull();
    expect(await service().handle(identity, 5, {})).toBeNull();
  });

  it("requires an object as input", async () => {
    for (const input of [null, [], "text"]) {
      const error = await failure(
        service().handle(identity, "storage.list", input),
      );
      expect(error.code).toBe("INVALID_REQUEST");
    }
  });
});

describe("repository reads", () => {
  it("wraps the repository result", async () => {
    repositoriesRun.mockResolvedValue({ commits: [] });
    expect(
      await service().handle(identity, "repository.log", { projectId: "p" }),
    ).toEqual({ apiVersion: "1", result: { repository: { commits: [] } } });
    expect(repositoriesRun).toHaveBeenCalledWith("user", "repository_log", {
      projectId: "p",
    });
  });

  it("translates repository errors", async () => {
    const cases: [RepositoryReadError["code"], string][] = [
      ["FORBIDDEN", "FORBIDDEN"],
      ["TOO_LARGE", "PAYLOAD_TOO_LARGE"],
      ["NOT_CONNECTED", "INVALID_REQUEST"],
    ];
    for (const [code, expected] of cases) {
      repositoriesRun.mockRejectedValueOnce(new RepositoryReadError(code));
      const error = await failure(
        service().handle(identity, "repository.diff", {}),
      );
      expect(error.code).toBe(expected);
    }
    repositoriesRun.mockRejectedValueOnce(new Error("boom"));
    await expect(
      service().handle(identity, "repository.diff", {}),
    ).rejects.toThrow("boom");
  });
});

describe("storage reads", () => {
  it("wraps the storage result", async () => {
    expect(await service().handle(identity, "storage.list", {})).toEqual({
      apiVersion: "1",
      result: { storage: { ok: true, value: 1 } },
    });
  });

  it("maps a forbidden storage result", async () => {
    mocks.run.mockResolvedValue({ ok: false, error: { code: "forbidden" } });
    expect(
      (await failure(service().handle(identity, "storage.list", {}))).code,
    ).toBe("FORBIDDEN");
    mocks.run.mockResolvedValue({ ok: false, error: { code: "other" } });
    expect(await service().handle(identity, "storage.list", {})).toMatchObject({
      result: { storage: { ok: false } },
    });
  });

  it("refuses input the storage service cannot parse", async () => {
    mocks.readMcpStorageInput.mockReturnValue(null);
    expect(
      (await failure(service().handle(identity, "storage.list", {}))).code,
    ).toBe("INVALID_REQUEST");
  });

  it("refuses an operation the storage service does not know", async () => {
    mocks.operations.splice(0);
    expect(
      (await failure(service().handle(identity, "storage.list", {}))).code,
    ).toBe("INVALID_REQUEST");
  });

  it("decodes text and base64 content and refuses malformed content", async () => {
    await service().handle(identity, "storage.read", {
      content: "hi",
      encoding: "text",
    });
    expect(mocks.run.mock.calls.at(-1)?.[1]).toMatchObject({
      bytes: new TextEncoder().encode("hi"),
    });
    await service().handle(identity, "storage.read", {
      content: "aGk=",
      encoding: "base64",
    });
    expect(Array.from(mocks.run.mock.calls.at(-1)?.[1].bytes)).toEqual([
      104, 105,
    ]);
    await service().handle(identity, "storage.read", { content: 5 });
    expect(mocks.run.mock.calls.at(-1)?.[1].bytes).toBeNull();
    for (const parameters of [
      { content: "x", encoding: "latin1" },
      { content: "not base64!", encoding: "base64" },
    ])
      expect(
        (await failure(service().handle(identity, "storage.read", parameters)))
          .code,
      ).toBe("INVALID_REQUEST");
  });
});

describe("storage writes", () => {
  const parameters = { operationId: "op-1", name: "folder" };

  it("refuses an invalid upload conflict with the reason", async () => {
    mocks.readUploadConflict.mockReturnValue(null);
    const error = await failure(
      service().handle(identity, "storage.upload", parameters),
    );
    expect(error.code).toBe("INVALID_REQUEST");
  });

  it("passes a stated upload conflict on", async () => {
    mocks.readUploadConflict.mockReturnValue("rename");
    await service().handle(identity, "storage.upload", parameters);
    expect(mocks.readMcpStorageInput).toHaveBeenCalledWith({
      ...parameters,
      onConflict: "rename",
    });
  });

  it("requires a known account that the folder allows", async () => {
    context.mockResolvedValueOnce(null as never);
    expect(
      (
        await failure(
          service().handle(identity, "storage.create_folder", parameters),
        )
      ).code,
    ).toBe("FORBIDDEN");
    allows.mockResolvedValueOnce(false);
    expect(
      (
        await failure(
          service().handle(identity, "storage.create_folder", parameters),
        )
      ).code,
    ).toBe("FORBIDDEN");
  });

  it("requires an operation id", async () => {
    for (const operationId of [undefined, "bad id!", ""]) {
      expect(
        (
          await failure(
            service().handle(identity, "storage.create_folder", {
              operationId,
            }),
          )
        ).code,
      ).toBe("INVALID_REQUEST");
    }
  });

  it("performs the write once and records the receipt", async () => {
    expect(
      await service().handle(identity, "storage.create_folder", parameters),
    ).toMatchObject({ result: { storage: { ok: true } } });
    expect(finish).toHaveBeenCalledWith(
      "user",
      "op-1",
      JSON.stringify({ ok: true, value: 1 }),
    );
  });

  it("replays a stored result for the same request", async () => {
    claim.mockResolvedValue({
      fingerprint: fingerprintOf(parameters),
      operation: "storage.create_folder",
      resultJson: JSON.stringify({ ok: true, value: 9 }),
    });
    expect(
      await service().handle(identity, "storage.create_folder", parameters),
    ).toEqual({
      apiVersion: "1",
      result: { storage: { ok: true, value: 9 } },
    });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("refuses a replay of another request or an unfinished one", async () => {
    const same = {
      fingerprint: fingerprintOf(parameters),
      operation: "storage.create_folder",
      resultJson: "{}",
    };
    const conflicting = [
      { ...same, fingerprint: "other" },
      { ...same, operation: "storage.update" },
      { ...same, resultJson: "null" },
      { ...same, resultJson: "5" },
    ];
    for (const receipt of conflicting) {
      claim.mockResolvedValueOnce(receipt);
      expect(
        (
          await failure(
            service().handle(identity, "storage.create_folder", parameters),
          )
        ).code,
      ).toBe("CONFLICT");
    }
  });
});
