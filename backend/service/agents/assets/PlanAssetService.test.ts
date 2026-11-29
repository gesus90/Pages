import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { assetRepresentation } from "../AgentAssetRepresentations";
import { FileTooLargeError } from "@/backend/storage/WikiFileStore";

import { PlanAssetService } from "./PlanAssetService";

import type { StoredPlanAsset } from "@/backend/database/repositories/agents/AgentPlanAssetRepository";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));
vi.mock("../AgentAssetRepresentations", () => ({
  assetRepresentation: vi.fn(),
}));

const stored: StoredPlanAsset = {
  id: "a1",
  projectId: "p1",
  ownerId: "u1",
  fileName: "f.txt",
  mediaType: "text/plain",
  kind: "document",
  size: 3,
  checksum: "sum",
  storageName: "blob",
  originRunId: null,
  originStepId: null,
  originAssetId: null,
  createdAt: "now",
};

type Write = (
  body: unknown,
  options: { limitFor: (head: Buffer) => number },
) => Promise<unknown>;

interface Setup {
  readonly service: PlanAssetService;
  readonly repository: { find: Mock; insert: Mock };
  readonly files: { write: Mock<Write>; remove: Mock; open: Mock };
  readonly authorization: { snapshot: Mock };
  readonly content: { canReadProject: Mock };
}

function setup(): Setup {
  const repository = {
    find: vi.fn().mockResolvedValue(stored),
    insert: vi.fn().mockImplementation((asset: object) => ({
      ...asset,
      createdAt: "now",
    })),
  };
  const files = {
    write: vi
      .fn<Write>()
      .mockImplementation(async (...[, options]: Parameters<Write>) => {
        options.limitFor(Buffer.from("hello"));
        return { size: 5, checksum: "c", storageName: "s" };
      }),
    remove: vi.fn().mockResolvedValue(undefined),
    open: vi.fn(),
  };
  const authorization = {
    snapshot: vi.fn().mockResolvedValue({
      accounts: [
        { userId: "u1", isActive: true },
        { userId: "off", isActive: false },
      ],
    }),
  };
  const content = { canReadProject: vi.fn().mockResolvedValue(true) };
  const dependencies = { repository, files, authorization, content };
  const service = new PlanAssetService(dependencies as never);
  return { service, repository, files, authorization, content };
}

/** A stream that announces readiness like an opened file. */
function fileStream(chunks: unknown[], failWith?: Error): Readable {
  const stream = new Readable({
    objectMode: true,
    read() {
      for (const chunk of chunks) this.push(chunk);
      if (failWith) this.destroy(failWith);
      else this.push(null);
    },
  });
  setImmediate(() => stream.emit("ready"));
  return stream;
}

function failingStream(): Readable {
  const stream = new Readable({ read() {} });
  setImmediate(() => stream.emit("error", new Error("gone")));
  return stream;
}

const upload = {
  projectId: "p1",
  fileName: "dir/report.txt",
  contentLength: 5,
  body: (async function* () {})(),
};

describe("PlanAssetService uploads", () => {
  beforeEach(() => {
    vi.mocked(assetRepresentation).mockReset();
  });

  it("stores an upload with the detected type", async () => {
    const { service, repository } = setup();

    const record = await service.upload("u1", upload);

    expect(record).toMatchObject({
      fileName: "report.txt",
      mediaType: "text/plain",
      kind: "document",
      size: 5,
      digest: "c",
      origin: null,
    });
    expect(repository.insert).toHaveBeenCalledOnce();
  });

  it("falls back to a generic type when no head was seen", async () => {
    const { service, files } = setup();
    files.write.mockResolvedValue({ size: 1, checksum: "c", storageName: "s" });

    await expect(
      service.upload("u1", { ...upload, contentLength: null }),
    ).resolves.toMatchObject({ mediaType: "application/octet-stream" });
  });

  it.each([
    ["inactive person", "off", "plan_asset_missing"],
    ["unknown person", "ghost", "plan_asset_missing"],
  ])("refuses an %s", async (name, userId, code) => {
    await expect(setup().service.upload(userId, upload)).rejects.toMatchObject({
      code,
    });
  });

  it("refuses a project the person may not read", async () => {
    const { service, content } = setup();
    content.canReadProject.mockResolvedValue(false);

    await expect(service.upload("u1", upload)).rejects.toMatchObject({
      code: "plan_asset_missing",
    });
  });

  it("refuses a too long name, an announced oversize and an empty file", async () => {
    const { service, files } = setup();

    await expect(
      service.upload("u1", { ...upload, fileName: "a".repeat(256) }),
    ).rejects.toMatchObject({ code: "plan_asset_invalid" });
    await expect(
      service.upload("u1", { ...upload, contentLength: 600 * 1024 * 1024 }),
    ).rejects.toMatchObject({ code: "plan_asset_too_large" });
    files.write.mockResolvedValue({ size: 0, checksum: "c", storageName: "s" });
    await expect(service.upload("u1", upload)).rejects.toMatchObject({
      code: "plan_asset_invalid",
    });
    expect(files.remove).toHaveBeenCalledWith(["s"]);
  });

  it("maps a streamed oversize and passes other write errors on", async () => {
    const { service, files } = setup();

    files.write.mockRejectedValueOnce(new FileTooLargeError());
    await expect(service.upload("u1", upload)).rejects.toMatchObject({
      code: "plan_asset_too_large",
    });
    const failure = new Error("disk");
    files.write.mockRejectedValueOnce(failure);
    await expect(service.upload("u1", upload)).rejects.toBe(failure);
  });

  it("removes the file when the row cannot be inserted", async () => {
    const { service, repository, files } = setup();
    const failure = new Error("sql");
    repository.insert.mockRejectedValue(failure);

    await expect(service.upload("u1", upload)).rejects.toBe(failure);
    expect(files.remove).toHaveBeenCalledWith(["s"]);
  });
});

describe("PlanAssetService results and reads", () => {
  beforeEach(() => {
    vi.mocked(assetRepresentation).mockReset();
  });

  it("stores a result with its origin", async () => {
    const { service, repository } = setup();

    const record = await service.storeResult("u1", {
      projectId: "p1",
      fileName: "out.md",
      bytes: Buffer.from("# hi"),
      origin: { runId: "r", stepId: "s", sourceAssetId: null },
    });

    expect(record.origin).toEqual({
      runId: "r",
      stepId: "s",
      sourceAssetId: null,
    });
    expect(repository.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        originRunId: "r",
        originStepId: "s",
        originAssetId: null,
        mediaType: "text/markdown",
      }),
    );
  });

  it("describes a readable file and hides an unknown one", async () => {
    const { service, repository } = setup();

    await expect(service.describe("u1", "a1")).resolves.toMatchObject({
      assetId: "a1",
      digest: "sum",
      origin: null,
    });
    repository.find.mockResolvedValue({
      ...stored,
      originRunId: "r",
      originStepId: "s",
      originAssetId: "src",
    });
    await expect(service.describe("u1", "a1")).resolves.toMatchObject({
      origin: { runId: "r", stepId: "s", sourceAssetId: "src" },
    });
    repository.find.mockResolvedValue(null);
    await expect(service.describe("u1", "x")).rejects.toMatchObject({
      code: "plan_asset_missing",
    });
  });

  it("opens a file and reports gone bytes", async () => {
    const { service, files } = setup();

    files.open.mockReturnValueOnce(fileStream([Buffer.from("abc")]));
    const opened = await service.open("u1", "a1");
    expect(opened.record.assetId).toBe("a1");
    opened.stream.destroy();

    files.open.mockReturnValueOnce(failingStream());
    await expect(service.open("u1", "a1")).rejects.toMatchObject({
      code: "plan_asset_unreadable",
    });
  });

  it("reads the whole file against its stored size", async () => {
    const { service, files, repository } = setup();

    files.open.mockReturnValueOnce(fileStream([Buffer.from("abc")]));
    await expect(service.read("u1", "a1")).resolves.toEqual(Buffer.from("abc"));

    files.open.mockReturnValueOnce(fileStream([Buffer.from("ab")]));
    await expect(service.read("u1", "a1")).rejects.toMatchObject({
      code: "plan_asset_unreadable",
    });

    // Non-buffer chunks (strings in object mode) are skipped, so the size differs.
    files.open.mockReturnValueOnce(fileStream(["abc"]));
    await expect(service.read("u1", "a1")).rejects.toMatchObject({
      code: "plan_asset_unreadable",
    });

    files.open.mockReturnValueOnce(
      fileStream([Buffer.from("a")], new Error("io")),
    );
    await expect(service.read("u1", "a1")).rejects.toMatchObject({
      code: "plan_asset_unreadable",
    });

    repository.find.mockResolvedValue({ ...stored, size: 65 * 1024 * 1024 });
    const big = fileStream([]);
    files.open.mockReturnValueOnce(big);
    await expect(service.read("u1", "a1")).rejects.toMatchObject({
      code: "plan_asset_too_large",
    });
    expect(big.destroyed).toBe(true);
  });
});

describe("PlanAssetService.isReadable", () => {
  beforeEach(() => {
    vi.mocked(assetRepresentation).mockReset();
  });

  it("accepts a plain file whose bytes are complete", async () => {
    const { service, files } = setup();
    files.open.mockReturnValueOnce(fileStream([Buffer.from("abc")]));

    await expect(service.isReadable("u1", "a1")).resolves.toBe(true);
    expect(assetRepresentation).not.toHaveBeenCalled();
  });

  it("checks images and pdfs for complete content", async () => {
    const { service, files, repository } = setup();
    repository.find.mockResolvedValue({ ...stored, kind: "image" });
    files.open.mockReturnValueOnce(fileStream([Buffer.from("abc")]));
    await expect(service.isReadable("u1", "a1")).resolves.toBe(true);

    repository.find.mockResolvedValue({
      ...stored,
      mediaType: "application/pdf",
    });
    files.open.mockReturnValueOnce(fileStream([Buffer.from("abc")]));
    vi.mocked(assetRepresentation).mockRejectedValueOnce(new Error("broken"));
    await expect(service.isReadable("u1", "a1")).resolves.toBe(false);
    expect(assetRepresentation).toHaveBeenCalledTimes(2);
  });

  it("only opens a file above the handover budget", async () => {
    const { service, files, repository } = setup();
    repository.find.mockResolvedValue({ ...stored, size: 11 * 1024 * 1024 });
    const stream = fileStream([]);
    files.open.mockReturnValueOnce(stream);

    await expect(service.isReadable("u1", "a1")).resolves.toBe(true);
    expect(stream.destroyed).toBe(true);
  });

  it("is false when the bytes are gone", async () => {
    const { service, files } = setup();
    files.open.mockReturnValueOnce(failingStream());

    await expect(service.isReadable("u1", "a1")).resolves.toBe(false);
  });
});
