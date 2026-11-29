import { Readable } from "node:stream";

import { beforeEach, expect, it, vi } from "vitest";

import {
  WikiAccessDeniedError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import {
  WorkItemAccessDeniedError,
  WorkItemNotFoundError,
  WorkItemValidationError,
} from "@/backend/error/WorkItemErrors";

import { AgentHostFiles } from "./AgentHostFiles";

import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
  createReadStream: vi.fn(),
  containsSecret: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/security/AgentBrowserSecrets", () => ({
  containsAgentBrowserSecret: mocks.containsSecret,
}));
vi.mock("node:fs", () => ({ createReadStream: mocks.createReadStream }));
vi.mock("node:fs/promises", () => ({
  realpath: mocks.realpath,
  stat: mocks.stat,
}));

const agent = { id: "agent" } as unknown as User;
const attachment = {
  id: "a1",
  fileName: "report.txt",
  size: 12,
  contentType: "text/plain",
};

function setup(): {
  readonly files: AgentHostFiles;
  readonly ticketUpload: ReturnType<typeof vi.fn>;
  readonly wikiUpload: ReturnType<typeof vi.fn>;
  readonly getByKey: ReturnType<typeof vi.fn>;
} {
  const ticketUpload = vi.fn(() => Promise.resolve(attachment));
  const wikiUpload = vi.fn(() => Promise.resolve(attachment));
  const getByKey = vi.fn(() => Promise.resolve({ id: "ticket-id" }));
  const files = new AgentHostFiles({
    tickets: { upload: ticketUpload },
    ticketKeys: { getByKey },
    wiki: { uploadAttachment: wikiUpload },
  } as unknown as ConstructorParameters<typeof AgentHostFiles>[0]);
  return { files, ticketUpload, wikiUpload, getByKey };
}

const ticket = { kind: "ticket", ticketId: "t1" } as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.realpath.mockImplementation((value: string) => Promise.resolve(value));
  mocks.stat.mockResolvedValue({ isFile: () => true, size: 12 });
  mocks.containsSecret.mockReturnValue(false);
  mocks.createReadStream.mockImplementation(() =>
    Readable.from(["hello ", "world"], { objectMode: true }),
  );
});

it("attaches a file to a ticket named by ID", async () => {
  const { files, ticketUpload } = setup();

  const outcome = await files.attach(agent, {
    directory: "/work",
    file: "out/report.txt",
    target: ticket,
  });

  expect(outcome).toEqual({
    ok: true,
    attachmentId: "a1",
    fileName: "report.txt",
    size: 12,
    contentType: "text/plain",
  });
  expect(ticketUpload).toHaveBeenCalledWith(
    agent,
    "t1",
    expect.objectContaining({
      fileName: "report.txt",
      contentLength: 12,
    }),
  );
});

it("resolves a ticket key before the upload", async () => {
  const { files, ticketUpload, getByKey } = setup();

  await files.attach(agent, {
    directory: "/work",
    file: "report.txt",
    target: { kind: "ticket", ticketId: "PAGES-12" },
  });

  expect(getByKey).toHaveBeenCalledWith(agent, "PAGES-12");
  expect(ticketUpload).toHaveBeenCalledWith(
    agent,
    "ticket-id",
    expect.anything(),
  );
});

it("attaches a file to a wiki page", async () => {
  const { files, wikiUpload } = setup();

  const outcome = await files.attach(agent, {
    directory: "/work",
    file: "report.txt",
    target: { kind: "wikiPage", pageId: "p1" },
  });

  expect(outcome.ok).toBe(true);
  expect(wikiUpload).toHaveBeenCalledWith(agent, "p1", expect.anything());
});

it("refuses a path that leads outside the folder", async () => {
  const { files, ticketUpload } = setup();
  mocks.realpath.mockImplementation((value: string) =>
    Promise.resolve(value.endsWith("/work") ? "/work" : "/etc/passwd"),
  );

  const outcome = await files.attach(agent, {
    directory: "/work",
    file: "../etc/passwd",
    target: ticket,
  });

  expect(outcome).toEqual({
    ok: false,
    error: "INVALID_REQUEST",
    reason: "file_unusable",
  });
  expect(ticketUpload).not.toHaveBeenCalled();
});

it("refuses a path that names a credential file", async () => {
  const { files } = setup();
  mocks.containsSecret.mockReturnValueOnce(true);

  const outcome = await files.attach(agent, {
    directory: "/work",
    file: "secret.txt",
    target: ticket,
  });

  expect(outcome).toMatchObject({ ok: false, reason: "file_unusable" });
});

it("refuses a folder and a missing file", async () => {
  const { files } = setup();
  mocks.stat.mockResolvedValueOnce({ isFile: () => false, size: 0 });

  const folder = await files.attach(agent, {
    directory: "/work",
    file: "folder",
    target: ticket,
  });
  mocks.realpath.mockRejectedValueOnce(new Error("ENOENT"));
  const missing = await files.attach(agent, {
    directory: "/work",
    file: "gone",
    target: ticket,
  });

  expect(folder).toMatchObject({ ok: false, reason: "file_unusable" });
  expect(missing).toMatchObject({ ok: false, reason: "file_unusable" });
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("refuses a file with a credential in its content", async () => {
  const { files } = setup();
  mocks.containsSecret.mockImplementation((text: string) =>
    text.includes("hello world"),
  );

  const outcome = await files.attach(agent, {
    directory: "/work",
    file: "notes.txt",
    target: ticket,
  });

  expect(outcome).toEqual({
    ok: false,
    error: "INVALID_REQUEST",
    reason: "file_credentials",
  });
});

it("rejects a stream that does not yield text", async () => {
  const { files } = setup();
  mocks.createReadStream.mockImplementation(() =>
    Readable.from([Buffer.from("x")], { objectMode: true }),
  );

  await expect(
    files.attach(agent, {
      directory: "/work",
      file: "notes.txt",
      target: ticket,
    }),
  ).rejects.toThrow("Expected a text stream");
});

it("translates a missing target", async () => {
  const { files, ticketUpload, wikiUpload } = setup();
  ticketUpload.mockRejectedValueOnce(new WorkItemNotFoundError());
  wikiUpload.mockRejectedValueOnce(new WikiPageNotFoundError());

  const first = await files.attach(agent, {
    directory: "/work",
    file: "a.txt",
    target: ticket,
  });
  const second = await files.attach(agent, {
    directory: "/work",
    file: "a.txt",
    target: { kind: "wikiPage", pageId: "p" },
  });

  const expected = { ok: false, error: "NOT_FOUND", reason: "target_missing" };
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
});

it("translates a denied target", async () => {
  const { files, ticketUpload, wikiUpload } = setup();
  ticketUpload.mockRejectedValueOnce(new WorkItemAccessDeniedError());
  wikiUpload.mockRejectedValueOnce(new WikiAccessDeniedError());

  const first = await files.attach(agent, {
    directory: "/work",
    file: "a.txt",
    target: ticket,
  });
  const second = await files.attach(agent, {
    directory: "/work",
    file: "a.txt",
    target: { kind: "wikiPage", pageId: "p" },
  });

  const expected = {
    ok: false,
    error: "FORBIDDEN",
    reason: "target_forbidden",
  };
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
});

it("passes on the message of a validation error", async () => {
  const { files, ticketUpload, wikiUpload } = setup();
  ticketUpload.mockRejectedValueOnce(
    new WorkItemValidationError("titleLength"),
  );
  wikiUpload.mockRejectedValueOnce(new WikiValidationError("titleRequired"));

  const first = await files.attach(agent, {
    directory: "/work",
    file: "a.txt",
    target: ticket,
  });
  const second = await files.attach(agent, {
    directory: "/work",
    file: "a.txt",
    target: { kind: "wikiPage", pageId: "p" },
  });

  expect(first).toEqual({
    ok: false,
    error: "INVALID_REQUEST",
    reason: "Title must be between 1 and 200 characters.",
  });
  expect(second).toMatchObject({
    error: "INVALID_REQUEST",
    reason: "A page needs a title.",
  });
});

it("rethrows an unknown error", async () => {
  const { files, ticketUpload } = setup();
  ticketUpload.mockRejectedValueOnce(new Error("boom"));

  await expect(
    files.attach(agent, {
      directory: "/work",
      file: "a.txt",
      target: ticket,
    }),
  ).rejects.toThrow("boom");
  expect(mocks.logged).toHaveBeenCalled();
});
