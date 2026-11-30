import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAttachmentReturnService } from "./AgentAttachmentReturnService";

import type { TaskDatabase } from "@/backend/database/repositories/task/TaskDatabase";
import type { DatabaseTransaction } from "@/backend/database/Database";
import type { UploadedFile } from "@/backend/service/WikiService";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentAsset } from "@/definition/PagesAgentWrites";
import type { AuthorizedAssetReturn } from "./AgentAttachmentReturnService";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  findCredential: vi.fn(),
  findKey: vi.fn(),
  insertKey: vi.fn(),
  isReplaced: vi.fn(),
  insertRevision: vi.fn(),
  authorize: vi.fn(),
  find: vi.fn(),
  upload: vi.fn(),
  digest: vi.fn(),
  remove: vi.fn(),
  representation: vi.fn(),
  readOrigin: vi.fn(),
  settingsGet: vi.fn(),
  openWikiAttachment: vi.fn(),
  targetInput: vi.fn(),
  scope: vi.fn<(scope: TaskDatabase) => void>(),
}));

vi.mock("@/backend/auth/PermissionService", () => ({
  PermissionService: class {},
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {},
}));
vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public readonly findById = mocks.findUser;
    public constructor(scope: TaskDatabase) {
      mocks.scope(scope);
    }
  },
}));
vi.mock(
  "@/backend/database/repositories/mcp/AgentRunCredentialRepository",
  () => ({
    AgentRunCredentialRepository: class {
      public readonly findValid = mocks.findCredential;
    },
  }),
);
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public readonly find = mocks.findKey;
      public readonly insert = mocks.insertKey;
    },
  }),
);
vi.mock("@/backend/database/repositories/agents/AgentAssetRepository", () => ({
  AgentAssetRepository: class {},
}));
vi.mock(
  "@/backend/database/repositories/agents/AgentAssetRevisionRepository",
  () => ({
    AgentAssetRevisionRepository: class {
      public readonly isReplaced = mocks.isReplaced;
      public readonly insert = mocks.insertRevision;
    },
  }),
);
vi.mock("@/backend/service/wiki/WikiAttachmentService", () => ({
  WikiAttachmentService: class {
    public readonly open = mocks.openWikiAttachment;
  },
}));
vi.mock("@/backend/service/wiki/WikiSettingsService", () => ({
  WikiSettingsService: class {
    public readonly get = mocks.settingsGet;
  },
}));
vi.mock("@/backend/storage/WikiFileStore", () => ({
  WikiFileStore: class {},
}));
vi.mock("./AgentAssetService", () => ({ AgentAssetService: class {} }));
vi.mock("./AgentWikiAccess", () => ({ createAgentWikiAccess: () => ({}) }));
vi.mock("./AgentTicketAssetService", () => ({ MAX_TICKET_ASSET_BYTES: 8 }));
vi.mock("./AgentAssetRepresentations", () => ({
  assetRepresentation: mocks.representation,
}));
vi.mock("./AgentAssetReaders", () => ({
  createAgentAssetReaders: (input: {
    readonly wiki: {
      readonly getSettings: () => Promise<unknown>;
      readonly openAttachment: (actor: string, id: string) => Promise<unknown>;
    };
  }) => ({
    read: async (actor: string, reference: string) => {
      await input.wiki.getSettings();
      await input.wiki.openAttachment(actor, "wiki-id");
      return mocks.readOrigin(actor, reference);
    },
  }),
}));
vi.mock("./AgentAttachmentReturnTarget", () => ({
  attachmentReturnTarget: (input: {
    readonly limits: { readonly getSettings: () => Promise<unknown> };
  }) => {
    mocks.targetInput(input);
    void input.limits.getSettings();
    return {
      authorize: mocks.authorize,
      find: mocks.find,
      upload: mocks.upload,
      digest: mocks.digest,
      remove: mocks.remove,
      requireFile: async () => {},
    };
  },
}));

const BYTES = Buffer.from("abc");
const BYTES_DIGEST =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const SOURCE_DIGEST = "source-digest";

const identity: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: ["write"],
  run: {
    runId: "r1",
    stepId: "s1",
    operations: [],
    tickets: [],
    reach: "full",
  },
};

const request: AuthorizedAssetReturn = {
  operationId: "op1",
  credentialHash: "hash",
};

const attachment: AgentAsset = {
  assetId: "new",
  link: "/aufgaben/attachments/new",
  fileName: "out.txt",
  contentType: "text/plain",
  size: 3,
  expiresAt: null,
};

function identityWith(
  scope: Partial<NonNullable<AgentIdentity["run"]>>,
): AgentIdentity {
  return {
    ...identity,
    run: {
      runId: "r1",
      stepId: "s1",
      operations: [],
      tickets: [],
      reach: "full",
      ...scope,
    },
  };
}

interface Run {
  readonly onRollback: ReturnType<typeof vi.fn>;
  readonly result: Promise<AgentAsset>;
}

function bodyOf(...chunks: Uint8Array[]): AsyncIterable<Uint8Array> {
  return (async function* () {
    for (const chunk of chunks) yield chunk;
  })();
}

function run(
  options: {
    readonly target?: Parameters<AgentAttachmentReturnService["upload"]>[2];
    readonly request?: AuthorizedAssetReturn;
    readonly identity?: AgentIdentity;
    readonly body?: AsyncIterable<Uint8Array>;
    readonly withRollback?: boolean;
  } = {},
): Run {
  const onRollback = vi.fn();
  const transaction: DatabaseTransaction = {
    query: async () => [],
    execute: async () => {},
    ...(options.withRollback === false ? {} : { onRollback }),
  };
  const service = new AgentAttachmentReturnService({
    database: { transaction: async (work) => work(transaction) },
    directory: "/data",
    limits: {
      getSettings: async () => ({ mediaLimitBytes: 1, fileLimitBytes: 1 }),
    },
  });
  const file: UploadedFile = {
    fileName: "out.txt",
    contentLength: null,
    body: options.body ?? bodyOf(BYTES),
  };
  const result = service.upload(
    file,
    async () => options.identity ?? identity,
    options.target ?? "ticket-1",
    options.request ?? request,
  );
  return { onRollback, result };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findUser.mockResolvedValue({
    id: "u1",
    isActive: true,
    mustChangePassword: false,
  });
  mocks.findCredential.mockResolvedValue({
    userId: "u1",
    scope: { reach: "full", runId: "r1", stepId: "s1" },
  });
  mocks.findKey.mockResolvedValue(null);
  mocks.find.mockResolvedValue(null);
  mocks.upload.mockImplementation(async (file: UploadedFile) => {
    for await (const chunk of file.body) expect(chunk).toEqual(BYTES);
    return attachment;
  });
  mocks.representation.mockResolvedValue({ mimeType: "text/plain" });
});

describe("input checks", () => {
  it("rejects output beyond the size limit", async () => {
    await expect(
      run({ body: bodyOf(new Uint8Array(5), new Uint8Array(5)) }).result,
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("rejects empty output", async () => {
    await expect(run({ body: bodyOf() }).result).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it("rejects output that has no representation", async () => {
    mocks.representation.mockRejectedValueOnce(new Error("unreadable"));
    await expect(run().result).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it.each([
    [identityWith({ reach: "tickets" })],
    [{ ...identity, permissions: [] }],
  ])("refuses an identity that may not write", async (refused) => {
    await expect(run({ identity: refused }).result).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("lets an administrator without a write capability publish", async () => {
    const admin: AgentIdentity = {
      ...identity,
      isAdmin: true,
      permissions: [],
    };
    await expect(run({ identity: admin }).result).resolves.toMatchObject({
      assetId: "new",
    });
  });
});

describe("account and credential", () => {
  it.each([
    [null],
    [{ id: "u1", isActive: false, mustChangePassword: false }],
    [{ id: "u1", isActive: true, mustChangePassword: true }],
  ])("refuses an account that may not act", async (account) => {
    mocks.findUser.mockResolvedValue(account);
    await expect(run().result).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses an identity that has no run", async () => {
    const withoutRun: AgentIdentity = {
      userId: "u1",
      isAdmin: false,
      permissions: ["write"],
    };
    await expect(run({ identity: withoutRun }).result).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it.each([
    [null],
    [{ userId: "other", scope: { reach: "full", runId: "r1", stepId: "s1" } }],
    [{ userId: "u1", scope: { reach: "tickets", runId: "r1", stepId: "s1" } }],
    [{ userId: "u1", scope: { reach: "full", runId: "x", stepId: "s1" } }],
    [{ userId: "u1", scope: { reach: "full", runId: "r1", stepId: "x" } }],
  ])("refuses a credential that does not match the run", async (credential) => {
    mocks.findCredential.mockResolvedValue(credential);
    await expect(run().result).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("publishing", () => {
  it("publishes a new ticket attachment and records the result", async () => {
    mocks.find.mockResolvedValue({ storageName: "stored" });
    const { result, onRollback } = run();
    await expect(result).resolves.toMatchObject({
      assetId: "new",
      digest: BYTES_DIGEST,
      replaces: false,
    });
    expect(mocks.targetInput).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: { type: "ticket", id: "ticket-1" },
      }),
    );
    expect(mocks.insertKey).toHaveBeenCalledTimes(1);
    expect(mocks.insertRevision).not.toHaveBeenCalled();
    await onRollback.mock.calls[0][0]();
    expect(mocks.remove).toHaveBeenCalledWith(["stored"]);
  });

  it("lets repositories open nested transactions in the same scope", async () => {
    await run().result;
    const scope: TaskDatabase = mocks.scope.mock.calls[0][0];
    const inner = await scope.transaction(async (transaction) => transaction);
    expect(
      await scope.readTransaction(async (transaction) => transaction),
    ).toBe(inner);
  });

  it("publishes to a wiki destination", async () => {
    await run({ target: { type: "wiki", id: "page" } }).result;
    expect(mocks.targetInput).toHaveBeenCalledWith(
      expect.objectContaining({ destination: { type: "wiki", id: "page" } }),
    );
  });

  it("registers no cleanup without an unknown stored file or rollback hook", async () => {
    const first = run();
    await first.result;
    expect(first.onRollback).not.toHaveBeenCalled();
    mocks.find.mockResolvedValue({ storageName: "stored" });
    await expect(run({ withRollback: false }).result).resolves.toBeDefined();
  });

  it("replaces a current source attachment", async () => {
    mocks.find.mockImplementation(async (id: string) =>
      id === "src"
        ? { ownerId: "ticket-1", checksum: SOURCE_DIGEST, storageName: "old" }
        : { storageName: "new-file" },
    );
    mocks.isReplaced.mockResolvedValue(false);
    mocks.digest.mockResolvedValue(SOURCE_DIGEST);
    const result = await run({
      request: {
        ...request,
        sourceAttachmentId: "src",
        expectedDigest: SOURCE_DIGEST,
        replace: true,
      },
    }).result;
    expect(mocks.insertRevision).toHaveBeenCalledWith(
      "src",
      "new",
      SOURCE_DIGEST,
      "ticket",
    );
    expect(result).toMatchObject({
      replaces: true,
      sourceType: "ticket",
      sourceLink: "/aufgaben/attachments/src",
    });
  });

  it("keeps a replace request without a source a plain upload", async () => {
    await run({ request: { ...request, replace: true } }).result;
    expect(mocks.insertRevision).not.toHaveBeenCalled();
  });
});

const REPLACE: AuthorizedAssetReturn = {
  ...request,
  sourceAttachmentId: "src",
  expectedDigest: SOURCE_DIGEST,
  replace: true,
};
const OWN_SOURCE = {
  ownerId: "ticket-1",
  checksum: SOURCE_DIGEST,
  storageName: "old",
};

describe("replacement sources", () => {
  beforeEach(() => {
    mocks.find.mockResolvedValue(OWN_SOURCE);
    mocks.isReplaced.mockResolvedValue(false);
    mocks.digest.mockResolvedValue(SOURCE_DIGEST);
  });

  it("refuses a replacement of a source that is not here", async () => {
    mocks.find.mockResolvedValue(null);
    await expect(run({ request: REPLACE }).result).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    mocks.find.mockResolvedValue({ ...OWN_SOURCE, ownerId: "other" });
    await expect(run({ request: REPLACE }).result).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses a source that was replaced already", async () => {
    mocks.isReplaced.mockResolvedValue(true);
    await expect(run({ request: REPLACE }).result).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses a source whose stored checksum differs", async () => {
    mocks.find.mockResolvedValue({ ...OWN_SOURCE, checksum: "changed" });
    await expect(run({ request: REPLACE }).result).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses a source whose file differs from the expected digest", async () => {
    mocks.digest.mockResolvedValue("changed");
    await expect(run({ request: REPLACE }).result).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses output identical to its source", async () => {
    mocks.find.mockResolvedValue({ ...OWN_SOURCE, checksum: BYTES_DIGEST });
    mocks.digest.mockResolvedValue(BYTES_DIGEST);
    await expect(
      run({ request: { ...REPLACE, expectedDigest: BYTES_DIGEST } }).result,
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("derives a plain reference without replacing the source", async () => {
    const result = await run({ request: { ...REPLACE, replace: false } })
      .result;
    expect(mocks.isReplaced).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      sourceAttachmentId: "src",
      replaces: false,
    });
  });
});

describe("sources of another owner or kind", () => {
  const FOREIGN: AuthorizedAssetReturn = {
    ...request,
    sourceAttachmentId: "src",
    sourceType: "agent",
    expectedDigest: SOURCE_DIGEST,
  };

  beforeEach(() => {
    mocks.readOrigin.mockResolvedValue({
      original: { digest: SOURCE_DIGEST },
    });
  });

  it("reads the original of an asset of another kind", async () => {
    const result = await run({ request: FOREIGN }).result;
    expect(mocks.readOrigin).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
      { source: "agent", id: "src", link: "/agent-assets/src" },
    );
    expect(mocks.settingsGet).toHaveBeenCalledTimes(1);
    expect(mocks.openWikiAttachment).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sourceType: "agent" });
  });

  it("reads the original of an attachment of another owner", async () => {
    mocks.find.mockResolvedValue({ ...OWN_SOURCE, ownerId: "other" });
    const sameKind: AuthorizedAssetReturn = {
      ...request,
      sourceAttachmentId: "src",
      expectedDigest: SOURCE_DIGEST,
    };
    await expect(run({ request: sameKind }).result).resolves.toBeDefined();
  });

  it("reports an unreadable original as missing", async () => {
    mocks.readOrigin.mockRejectedValue(new Error("gone"));
    await expect(run({ request: FOREIGN }).result).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses an original whose digest differs", async () => {
    mocks.readOrigin.mockResolvedValue({ original: { digest: "changed" } });
    await expect(run({ request: FOREIGN }).result).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses output identical to the original", async () => {
    mocks.readOrigin.mockResolvedValue({ original: { digest: BYTES_DIGEST } });
    await expect(
      run({ request: { ...FOREIGN, expectedDigest: BYTES_DIGEST } }).result,
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it.each(["ticket", "wiki", "plan"] as const)(
    "names the reference of a %s source",
    async (sourceType) => {
      await run({ request: { ...FOREIGN, sourceType } }).result;
      expect(mocks.readOrigin).toHaveBeenCalledTimes(1);
    },
  );
});

function storedResult(extra: Record<string, unknown>): string {
  return JSON.stringify({
    assetId: "new",
    link: "/aufgaben/attachments/new",
    fileName: "out.txt",
    contentType: "text/plain",
    size: 3,
    ...extra,
  });
}

async function recordedOperation(): Promise<{
  readonly operation: string;
  readonly fingerprint: string;
  readonly resultJson: string;
}> {
  await run().result;
  return mocks.insertKey.mock.calls[0][2];
}

describe("replays", () => {
  it.each([[{ operation: "other" }], [{ fingerprint: "other" }]])(
    "refuses a key of another request",
    async (change) => {
      const recorded = await recordedOperation();
      mocks.findKey.mockResolvedValue({ ...recorded, ...change });
      await expect(run().result).rejects.toMatchObject({ code: "CONFLICT" });
    },
  );

  it("returns the recorded result without publishing again", async () => {
    const recorded = await recordedOperation();
    mocks.findKey.mockResolvedValue(recorded);
    mocks.find.mockResolvedValue({ storageName: "new-file" });
    mocks.digest.mockResolvedValue(BYTES_DIGEST);
    mocks.upload.mockClear();
    await expect(run().result).resolves.toMatchObject({ assetId: "new" });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("reports a recorded attachment that no longer exists", async () => {
    mocks.findKey.mockResolvedValue(await recordedOperation());
    await expect(run().result).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a recorded attachment whose bytes changed", async () => {
    mocks.findKey.mockResolvedValue(await recordedOperation());
    mocks.find.mockResolvedValue({ storageName: "new-file" });
    mocks.digest.mockResolvedValue("changed");
    await expect(run().result).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("reads every optional field of a recorded result", async () => {
    const recorded = await recordedOperation();
    mocks.findKey.mockResolvedValue({
      ...recorded,
      resultJson: storedResult({
        sourceAttachmentId: "src",
        replaces: true,
        sourceType: "wiki",
        sourceLink: "/wiki/attachments/src",
      }),
    });
    mocks.find.mockResolvedValue({ storageName: "new-file" });
    await expect(run().result).resolves.toMatchObject({
      sourceAttachmentId: "src",
      replaces: true,
      sourceType: "wiki",
      sourceLink: "/wiki/attachments/src",
    });
  });

  it("drops an unknown source type of a recorded result", async () => {
    const recorded = await recordedOperation();
    mocks.findKey.mockResolvedValue({
      ...recorded,
      resultJson: storedResult({ sourceType: "plan", digest: 4 }),
    });
    mocks.find.mockResolvedValue({ storageName: "new-file" });
    const result = await run().result;
    expect(result.sourceType).toBeUndefined();
    expect(result.digest).toBeUndefined();
  });

  it.each(["null", '"text"', "{}", storedResult({ size: "3" })])(
    "rejects a recorded result that is not an asset",
    async (resultJson) => {
      const recorded = await recordedOperation();
      mocks.findKey.mockResolvedValue({ ...recorded, resultJson });
      await expect(run().result).rejects.toThrow("Invalid stored asset result");
    },
  );
});
