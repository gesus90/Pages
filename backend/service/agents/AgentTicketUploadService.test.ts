import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserRepository } from "@/backend/database/repositories/UserRepository";
import {
  WikiAccessDeniedError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import { WorkItemValidationError } from "@/backend/error/WorkItemErrors";
import { TaskAttachmentService } from "@/backend/service/task/TaskAttachmentService";

import { AgentAttachmentReturnService } from "./AgentAttachmentReturnService";
import { attachmentReturnTarget } from "./AgentAttachmentReturnTarget";
import { createAgentTaskContext } from "./AgentTaskAccess";
import { AgentTicketUploadService } from "./AgentTicketUploadService";

import type { Database } from "@/backend/database/Database";
import type { UploadedFile } from "@/backend/service/WikiService";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AuthorizedAssetReturn } from "./AgentAttachmentReturnService";

vi.mock("@/backend/database/repositories/UserRepository");
vi.mock("@/backend/database/repositories/task/WorkItemAttachmentRepository");
vi.mock("@/backend/service/task/TaskAttachmentService");
vi.mock("@/backend/storage/TicketFileStore");
vi.mock("./AgentAttachmentReturnService");
vi.mock("./AgentAttachmentReturnTarget");
vi.mock("./AgentTaskAccess", () => ({ createAgentTaskContext: vi.fn() }));

const authorizeUpload = vi.fn();
const upload = vi.fn();
const returnUpload = vi.fn();
const authorizeTarget = vi.fn();
const findUser = vi.fn();
const file = {} as unknown as UploadedFile;
const request = {} as unknown as AuthorizedAssetReturn;
const identity = {
  userId: "u1",
  isAdmin: false,
  permissions: ["write"],
} as unknown as AgentIdentity;
const service = new AgentTicketUploadService(
  {} as unknown as Database,
  "/dir",
  {} as unknown as never,
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(UserRepository).mockImplementation(function () {
    return { findById: findUser } as unknown as never;
  });
  vi.mocked(TaskAttachmentService).mockImplementation(function () {
    return { authorizeUpload, upload } as unknown as never;
  });
  vi.mocked(AgentAttachmentReturnService).mockImplementation(function () {
    return { upload: returnUpload } as unknown as never;
  });
  vi.mocked(attachmentReturnTarget).mockReturnValue({
    authorize: authorizeTarget,
  } as unknown as never);
  vi.mocked(createAgentTaskContext).mockReturnValue({
    tasks: {},
  } as unknown as never);
  findUser.mockResolvedValue({ id: "u1", isActive: true });
});

describe("AgentTicketUploadService authorize", () => {
  it("authorizes the destination", async () => {
    await service.authorize(identity, "t1");

    expect(authorizeUpload).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
      "t1",
    );
  });

  it("accepts an administrator without the write permission", async () => {
    await service.authorize(
      {
        ...identity,
        isAdmin: true,
        permissions: [],
      },
      "t1",
    );

    expect(authorizeUpload).toHaveBeenCalled();
  });

  it("forbids a restricted run", async () => {
    await expect(
      service.authorize(
        { ...identity, run: { reach: "read" } } as unknown as AgentIdentity,
        "t1",
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("accepts a full-reach run", async () => {
    await service.authorize(
      { ...identity, run: { reach: "full" } } as unknown as AgentIdentity,
      "t1",
    );

    expect(authorizeUpload).toHaveBeenCalled();
  });

  it("forbids a caller without write permission", async () => {
    await expect(
      service.authorize({ ...identity, permissions: [] }, "t1"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each([
    { name: "missing", user: null },
    { name: "inactive", user: { isActive: false } },
    {
      name: "password change",
      user: { isActive: true, mustChangePassword: true },
    },
  ])("rejects a $name account", async ({ user }) => {
    findUser.mockResolvedValue(user);

    await expect(service.authorize(identity, "t1")).rejects.toMatchObject({
      code: "invalid_token",
    });
  });
});

describe("AgentTicketUploadService upload", () => {
  it("delegates a return request", async () => {
    returnUpload.mockResolvedValue({ assetId: "r" });

    await expect(service.upload(file, vi.fn(), "t1", request)).resolves.toEqual(
      { assetId: "r" },
    );
  });

  it("stores a ticket attachment and revalidates", async () => {
    const revalidate = vi.fn(async () => identity);
    upload.mockImplementation(
      async (
        ...[, , , check]: [unknown, unknown, unknown, () => Promise<void>]
      ) => {
        await check();
        return {
          id: "a1",
          fileName: "f.txt",
          contentType: "text/plain",
          size: 3,
        };
      },
    );

    await expect(service.upload(file, revalidate, "t1")).resolves.toEqual({
      assetId: "a1",
      link: "/aufgaben/attachments/a1",
      fileName: "f.txt",
      contentType: "text/plain",
      size: 3,
      expiresAt: null,
    });
    expect(revalidate).toHaveBeenCalledTimes(2);
  });

  it("forbids a changed owner while storing", async () => {
    const revalidate = vi
      .fn<() => Promise<AgentIdentity>>()
      .mockResolvedValueOnce(identity)
      .mockResolvedValueOnce({ ...identity, userId: "u2" });
    upload.mockImplementation(
      async (
        ...[, , , check]: [unknown, unknown, unknown, () => Promise<void>]
      ) => check(),
    );

    await expect(service.upload(file, revalidate, "t1")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("AgentTicketUploadService wiki", () => {
  it("authorizes a wiki page", async () => {
    await service.authorizeWiki(identity, "w1");

    expect(authorizeTarget).toHaveBeenCalled();
  });

  it("translates a failed wiki authorization", async () => {
    authorizeTarget.mockRejectedValue(new WikiAccessDeniedError());

    await expect(service.authorizeWiki(identity, "w1")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("uploads to a wiki page", async () => {
    returnUpload.mockResolvedValue({ assetId: "w" });

    await expect(
      service.uploadWiki(file, vi.fn(), "w1", request),
    ).resolves.toEqual({ assetId: "w" });
  });

  it("translates a failed wiki upload", async () => {
    returnUpload.mockRejectedValue(new WikiPageNotFoundError());

    await expect(
      service.uploadWiki(file, vi.fn(), "w1", request),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("AgentTicketUploadService error translation", () => {
  it.each([
    [new WorkItemValidationError("attachmentTooLarge"), "PAYLOAD_TOO_LARGE"],
    [new WikiValidationError("fileTooLarge"), "PAYLOAD_TOO_LARGE"],
    [new WikiValidationError("other" as never), "INVALID_REQUEST"],
  ])("maps %s", async (error, code) => {
    authorizeUpload.mockRejectedValue(error);

    await expect(service.authorize(identity, "t1")).rejects.toMatchObject({
      code,
    });
  });

  it("leaves an unknown error unchanged", async () => {
    authorizeUpload.mockRejectedValue(new Error("boom"));

    await expect(service.authorize(identity, "t1")).rejects.toThrow("boom");
  });
});
