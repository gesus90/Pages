import { ReadStream } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { WikiPageNotFoundError } from "@/backend/error/WikiErrors";
import { AgentAssetRepository } from "@/backend/database/repositories/agents/AgentAssetRepository";
import {
  FileTooLargeError,
  WikiFileStore,
} from "@/backend/storage/WikiFileStore";
import { ROLE } from "@/definition/Role";
import { WIKI_LIMITS, WIKI_SETTING_DEFAULTS } from "@/definition/Wiki";

import { AgentAssetService } from "./AgentAssetService";

import type { StoredAgentAsset } from "@/backend/database/repositories/agents/AgentAssetRepository";
import type {
  OpenedAttachment,
  UploadedFile,
  WikiService,
} from "@/backend/service/WikiService";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_HEAD = Buffer.from("plain text");
const SETTINGS = {
  ...WIKI_SETTING_DEFAULTS,
  mediaLimitBytes: 1000,
  fileLimitBytes: 100,
};

const writer: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: ["write"],
};

const actor: User = {
  id: "u1",
  username: "user",
  displayName: "User",
  role: ROLE.EMPLOYEE,
  isActive: true,
  mustChangePassword: false,
};

function upload(overrides: Partial<UploadedFile> = {}): UploadedFile {
  return {
    fileName: "a.txt",
    contentLength: null,
    body: (async function* () {})(),
    ...overrides,
  };
}

function storedAsset(
  overrides: Partial<StoredAgentAsset> = {},
): StoredAgentAsset {
  return {
    id: "asset",
    userId: "u1",
    status: "staged",
    fileName: "a.txt",
    contentType: "text/plain",
    kind: "file",
    size: 5,
    checksum: "sum",
    storageName: "stored",
    expiresAt: Date.now() + 60_000,
    pageId: null,
    attachmentId: null,
    createdAt: 1,
    ...overrides,
  };
}

async function openedAttachment(): Promise<OpenedAttachment> {
  return {
    attachment: {
      id: "att",
      pageId: "p",
      fileName: "b.png",
      contentType: "image/png",
      kind: "media",
      size: 9,
      uploadedBy: "u1",
      uploadedByName: "User",
      createdAt: "2026-01-01",
      isEmbeddable: true,
    },
    stream: fakeOf(ReadStream, {}),
  };
}

interface Fixture {
  readonly service: AgentAssetService;
  readonly insert: ReturnType<typeof vi.fn>;
  readonly find: ReturnType<typeof vi.fn>;
  readonly expired: ReturnType<typeof vi.fn>;
  readonly markExpired: ReturnType<typeof vi.fn>;
  readonly removeAsset: ReturnType<typeof vi.fn>;
  readonly write: ReturnType<typeof vi.fn>;
  readonly removeFiles: ReturnType<typeof vi.fn>;
  readonly sweep: ReturnType<typeof vi.fn>;
  readonly openFile: ReturnType<typeof vi.fn>;
  readonly openAttachment: ReturnType<typeof vi.fn>;
}

function fixture(
  referenced?: () => Promise<ReadonlySet<string>>,
  head: Buffer = TEXT_HEAD,
): Fixture {
  const insert = vi.fn(async () => {});
  const find = vi.fn(async (): Promise<StoredAgentAsset | null> => null);
  const expired = vi.fn(async (): Promise<StoredAgentAsset[]> => []);
  const markExpired = vi.fn(async () => {});
  const removeAsset = vi.fn(async () => {});
  const write = vi.fn(
    async (...[, options]: Parameters<WikiFileStore["write"]>) => {
      options.limitFor(head);
      return { storageName: "stored", size: 5, checksum: "sum" };
    },
  );
  const removeFiles = vi.fn(async () => {});
  const sweep = vi.fn(async () => 0);
  const openFile = vi.fn(() => fakeOf(ReadStream, {}));
  const openAttachment = vi.fn(openedAttachment);
  const service = new AgentAssetService({
    repository: fakeOf(AgentAssetRepository, {
      insert,
      find,
      expired,
      markExpired,
      remove: removeAsset,
      stagedStorageNames: async () => ["staged"],
    }),
    files: fakeOf(WikiFileStore, {
      write,
      remove: removeFiles,
      sweep,
      open: openFile,
    }),
    wiki: {
      getSettings: async () => SETTINGS,
      openAttachment,
    } satisfies Pick<WikiService, "getSettings" | "openAttachment">,
    ...(referenced ? { referencedTicketUploads: referenced } : {}),
  });
  return {
    service,
    insert,
    find,
    expired,
    markExpired,
    removeAsset,
    write,
    removeFiles,
    sweep,
    openFile,
    openAttachment,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("validateFileName", () => {
  it("returns the cleaned name", () => {
    expect(
      fixture().service.validateFileName("a:b.txt").length,
    ).toBeGreaterThan(0);
  });

  it("rejects a name beyond the character limit", () => {
    expect(() =>
      fixture().service.validateFileName(
        "x".repeat(WIKI_LIMITS.fileNameLength + 1),
      ),
    ).toThrow(AgentOperationError);
  });
});

describe("upload", () => {
  it("stores a plain file and returns its link", async () => {
    const { service, insert } = fixture();
    const result = await service.upload(upload(), async () => writer);
    expect(result.link).toBe(`/agent-assets/${result.assetId}`);
    expect(result.contentType).toBe("application/octet-stream");
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("uses the media limit for a media file and lets an admin write", async () => {
    const { service } = fixture(undefined, PNG_HEAD);
    const admin: AgentIdentity = {
      userId: "u1",
      isAdmin: true,
      permissions: [],
    };
    const result = await service.upload(
      upload({ contentLength: 10 }),
      async () => admin,
    );
    expect(result.contentType).toBe("image/png");
  });

  it("refuses a run that does not reach everything", async () => {
    const { service } = fixture();
    const identity: AgentIdentity = {
      ...writer,
      run: {
        runId: "r",
        stepId: "s",
        operations: [],
        tickets: [],
        reach: "tickets",
      },
    };
    await expect(
      service.upload(upload(), async () => identity),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses an identity without the write capability", async () => {
    const { service } = fixture();
    const identity: AgentIdentity = {
      userId: "u1",
      isAdmin: false,
      permissions: [],
    };
    await expect(
      service.upload(upload(), async () => identity),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("allows a run with full reach", async () => {
    const { service } = fixture();
    const identity: AgentIdentity = {
      ...writer,
      run: {
        runId: "r",
        stepId: "s",
        operations: [],
        tickets: [],
        reach: "full",
      },
    };
    await expect(
      service.upload(upload(), async () => identity),
    ).resolves.toBeDefined();
  });
});

describe("upload limits and failures", () => {
  it("rejects an announced size above the absolute limit", async () => {
    const { service, write } = fixture();
    await expect(
      service.upload(upload({ contentLength: 1001 }), async () => writer),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(write).not.toHaveBeenCalled();
  });

  it("maps a store limit failure to a payload error", async () => {
    const { service, write } = fixture();
    write.mockRejectedValueOnce(new FileTooLargeError());
    await expect(
      service.upload(upload(), async () => writer),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("passes other store failures through", async () => {
    const { service, write } = fixture();
    const failure = new Error("disk");
    write.mockRejectedValueOnce(failure);
    await expect(service.upload(upload(), async () => writer)).rejects.toBe(
      failure,
    );
  });

  it("removes an empty file and refuses it", async () => {
    const { service, write, removeFiles } = fixture();
    write.mockResolvedValueOnce({
      storageName: "empty",
      size: 0,
      checksum: "",
    });
    await expect(
      service.upload(upload(), async () => writer),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(removeFiles).toHaveBeenCalledWith(["empty"]);
  });

  it("refuses when the identity changes between the checks", async () => {
    const { service, removeFiles } = fixture();
    const identities = [writer, { ...writer, userId: "u2" }];
    await expect(
      service.upload(upload(), async () => identities.shift() ?? writer),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(removeFiles).toHaveBeenCalledWith(["stored"]);
  });
});

describe("open", () => {
  it("fails for an unknown asset", async () => {
    await expect(fixture().service.open(actor, "x")).rejects.toThrow(
      WikiPageNotFoundError,
    );
  });

  it("opens the attachment of a linked asset", async () => {
    const { service, find, openAttachment } = fixture();
    find.mockResolvedValue(
      storedAsset({ status: "linked", attachmentId: "att" }),
    );
    const opened = await service.open(actor, "asset");
    expect(openAttachment).toHaveBeenCalledWith(actor, "att");
    expect(opened.fileName).toBe("b.png");
  });

  it("opens an owned staged asset", async () => {
    const { service, find, openFile } = fixture();
    find.mockResolvedValue(storedAsset());
    const opened = await service.open(actor, "asset");
    expect(openFile).toHaveBeenCalledWith("stored");
    expect(opened.size).toBe(5);
  });

  it.each([
    storedAsset({ userId: "other" }),
    storedAsset({ status: "linked", attachmentId: null }),
    storedAsset({ expiresAt: 0 }),
  ])("hides an asset that is not openable", async (asset) => {
    const { service, find } = fixture();
    find.mockResolvedValue(asset);
    await expect(service.open(actor, "asset")).rejects.toThrow(
      WikiPageNotFoundError,
    );
  });
});

describe("runMaintenance", () => {
  it("removes expired assets and sweeps staged names", async () => {
    const { service, expired, markExpired, removeFiles, removeAsset, sweep } =
      fixture();
    expired.mockResolvedValue([storedAsset()]);
    await service.runMaintenance();
    expect(markExpired).toHaveBeenCalledWith("asset");
    expect(removeFiles).toHaveBeenCalledWith(["stored"]);
    expect(removeAsset).toHaveBeenCalledWith("asset");
    expect(sweep).toHaveBeenCalledWith(new Set(["staged"]), 3_600_000);
  });

  it("keeps referenced ticket uploads and protects their files", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { service, expired, markExpired, sweep } = fixture(
      async () => new Set(["asset"]),
    );
    expired.mockResolvedValue([storedAsset()]);
    await service.runMaintenance();
    expect(markExpired).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(sweep).toHaveBeenCalledWith(
      new Set(["staged", "stored"]),
      3_600_000,
    );
  });
});
