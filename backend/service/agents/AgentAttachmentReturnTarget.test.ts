import { beforeEach, describe, expect, it, vi } from "vitest";

import { attachmentReturnTarget } from "./AgentAttachmentReturnTarget";

import type { TaskDatabase } from "@/backend/database/repositories/task/TaskDatabase";
import type { UploadedFile } from "@/backend/service/WikiService";
import type { User } from "@/definition/User";
import type { AttachmentReturnTarget } from "./AgentAttachmentReturnTarget";

const mocks = vi.hoisted(() => ({
  authorizeUpload: vi.fn(),
  taskUpload: vi.fn(),
  wikiUpload: vi.fn(),
  workItemFind: vi.fn(),
  wikiFind: vi.fn(),
  requireFile: vi.fn(),
  inspect: vi.fn(),
  ticketRemove: vi.fn(),
  wikiOpen: vi.fn(),
  wikiRemove: vi.fn(),
  resolveAccess: vi.fn(),
  requirePage: vi.fn(),
  ticketDirectory: vi.fn(),
  wikiDirectory: vi.fn(),
}));

vi.mock("@/backend/auth/PermissionService", () => ({
  PermissionService: class {},
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public readonly attachments = { find: mocks.wikiFind };
  },
}));
vi.mock(
  "@/backend/database/repositories/task/WorkItemAttachmentRepository",
  () => ({
    WorkItemAttachmentRepository: class {
      public readonly find = mocks.workItemFind;
    },
  }),
);
vi.mock("@/backend/service/task/TaskAttachmentService", () => ({
  TaskAttachmentService: class {
    public readonly authorizeUpload = mocks.authorizeUpload;
    public readonly upload = mocks.taskUpload;
  },
}));
vi.mock("@/backend/service/wiki/WikiAttachmentService", () => ({
  WikiAttachmentService: class {
    public readonly upload = mocks.wikiUpload;
  },
}));
vi.mock("@/backend/service/wiki/WikiSettingsService", () => ({
  WikiSettingsService: class {},
}));
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public readonly require = mocks.requirePage;
  },
}));
vi.mock("@/backend/storage/TicketFileStore", () => ({
  TicketFileStore: class {
    public readonly requireFile = mocks.requireFile;
    public readonly inspect = mocks.inspect;
    public readonly remove = mocks.ticketRemove;
    public constructor(directory: string) {
      mocks.ticketDirectory(directory);
    }
  },
}));
vi.mock("@/backend/storage/WikiFileStore", () => ({
  WikiFileStore: class {
    public readonly open = mocks.wikiOpen;
    public readonly remove = mocks.wikiRemove;
    public constructor(directory: string) {
      mocks.wikiDirectory(directory);
    }
  },
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: mocks.resolveAccess }),
}));
vi.mock("./AgentTaskAccess", () => ({
  createAgentTaskContext: () => ({ tasks: {} }),
}));

const noop = async (): Promise<void> => {};
const scope: TaskDatabase = {
  query: async () => [],
  execute: noop,
  transaction: async (work) => work({ query: async () => [], execute: noop }),
  readTransaction: async (work) =>
    work({ query: async () => [], execute: noop }),
};
const actor: User = {
  id: "u1",
  username: "user",
  displayName: "User",
  role: "employee",
  isActive: true,
  mustChangePassword: false,
};
const file: UploadedFile = {
  fileName: "a.txt",
  contentLength: 1,
  body: (async function* () {})(),
};
const uploaded = {
  id: "att1",
  fileName: "a.txt",
  contentType: "text/plain",
  size: 3,
};

function targetFor(type: "ticket" | "wiki"): AttachmentReturnTarget {
  return attachmentReturnTarget({
    scope,
    actor,
    directory: "/data",
    limits: {
      getSettings: async () => ({ mediaLimitBytes: 1, fileLimitBytes: 1 }),
    },
    destination: { type, id: "dest" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ticket target", () => {
  it("authorizes through the ticket service", async () => {
    const target = targetFor("ticket");
    await target.authorize();
    expect(mocks.authorizeUpload).toHaveBeenCalledWith(actor, "dest");
    expect(mocks.ticketDirectory).toHaveBeenCalledWith("/data");
  });

  it("finds an attachment with the ticket as owner", async () => {
    mocks.workItemFind.mockResolvedValueOnce({
      id: "a",
      workItemId: "t1",
      checksum: "c",
      storageName: "s",
    });
    const target = targetFor("ticket");
    await expect(target.find("a")).resolves.toMatchObject({ ownerId: "t1" });
    mocks.workItemFind.mockResolvedValueOnce(null);
    await expect(target.find("b")).resolves.toBeNull();
  });

  it("uploads and describes the new attachment", async () => {
    mocks.taskUpload.mockResolvedValueOnce(uploaded);
    await expect(targetFor("ticket").upload(file)).resolves.toEqual({
      assetId: "att1",
      link: "/aufgaben/attachments/att1",
      fileName: "a.txt",
      contentType: "text/plain",
      size: 3,
      expiresAt: null,
    });
    expect(mocks.taskUpload).toHaveBeenCalledWith(actor, "dest", file);
  });

  it("reads files from the ticket store", async () => {
    mocks.inspect.mockResolvedValueOnce({ checksum: "sum" });
    const target = targetFor("ticket");
    await target.requireFile("name");
    await expect(target.digest("name")).resolves.toBe("sum");
    await target.remove(["name"]);
    expect(mocks.requireFile).toHaveBeenCalledWith("name");
    expect(mocks.ticketRemove).toHaveBeenCalledWith(["name"]);
  });
});

describe("wiki target", () => {
  it("keeps attachments in their own directory", () => {
    targetFor("wiki");
    expect(mocks.wikiDirectory).toHaveBeenCalledWith("/data/wiki-attachments");
  });

  it("refuses a viewer who cannot write", async () => {
    mocks.resolveAccess.mockResolvedValueOnce({ canWrite: false });
    await expect(targetFor("wiki").authorize()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.requirePage).not.toHaveBeenCalled();
  });

  it("requires the page for a viewer who can write", async () => {
    mocks.resolveAccess.mockResolvedValueOnce({
      canWrite: true,
      scope: "visible",
    });
    await targetFor("wiki").authorize();
    expect(mocks.requirePage).toHaveBeenCalledWith("visible", "dest");
  });

  it("finds an attachment with the page as owner", async () => {
    mocks.wikiFind.mockResolvedValueOnce({ id: "a", pageId: "p1" });
    const target = targetFor("wiki");
    await expect(target.find("a")).resolves.toMatchObject({ ownerId: "p1" });
    mocks.wikiFind.mockResolvedValueOnce(null);
    await expect(target.find("b")).resolves.toBeNull();
  });

  it("uploads and describes the new attachment", async () => {
    mocks.wikiUpload.mockResolvedValueOnce(uploaded);
    await expect(targetFor("wiki").upload(file)).resolves.toMatchObject({
      link: "/wiki/attachments/att1",
      expiresAt: null,
    });
  });

  it("hashes the stored bytes for the digest and the file check", async () => {
    mocks.wikiOpen.mockImplementation(async function* () {
      yield Buffer.from("abc");
    });
    const target = targetFor("wiki");
    await expect(target.digest("n")).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    await expect(target.requireFile("n")).resolves.toBeUndefined();
    await target.remove(["n"]);
    expect(mocks.wikiRemove).toHaveBeenCalledWith(["n"]);
  });
});
