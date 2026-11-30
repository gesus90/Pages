import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { hashAgentCredential } from "@/backend/security/AgentCredential";

import { AgentAssetDownloadService } from "./AgentAssetDownloadService";

import type { AgentTicketAssetService } from "./AgentTicketAssetService";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentTicketAssetContent } from "@/definition/AgentTicketParameter";
import type { User } from "@/definition/User";

const LINK = "/agent-assets/abc-1";
const identity: AgentIdentity = {
  userId: "user",
  isAdmin: false,
  permissions: [],
};
const actor: User = {
  id: "user",
  username: "user",
  displayName: "User",
  role: "employee",
  isActive: true,
  mustChangePassword: false,
};

interface FileResult {
  readonly fileName: string;
  readonly size: number;
  readonly original: { mimeType: string; size: number; digest: string };
  readonly content: AgentTicketAssetContent["content"];
}

function file(
  digest = "digest",
  content: FileResult["content"] = {
    type: "text",
    text: "x",
    representation: "text-extract",
  },
): FileResult {
  return {
    fileName: "a.txt",
    size: 1,
    original: { mimeType: "text/plain", size: 1, digest },
    content,
  };
}

interface Fixture {
  readonly service: AgentAssetDownloadService;
  readonly getById: ReturnType<typeof vi.fn>;
  readonly read: ReturnType<typeof vi.fn>;
  readonly verify: ReturnType<typeof vi.fn>;
}

function fixture(): Fixture {
  const getById = vi.fn(async (): Promise<User | null> => actor);
  const read = vi.fn(async () => file());
  const verify = vi.fn(async () => identity);
  const service = new AgentAssetDownloadService({
    users: { getById },
    assets: { read } as unknown as AgentTicketAssetService,
    verify,
  });
  return { service, getById, read, verify };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("prepare", () => {
  it.each([
    null,
    "link",
    [],
    { link: LINK, extra: 1 },
    {},
    { link: 5 },
    { link: "https://example.com/agent-assets/abc" },
    { link: "/other/path" },
    { link: `${LINK}?x=1` },
    { link: `/prefix${LINK}` },
  ])("rejects the request %j", async (input) => {
    await expect(
      fixture().service.prepare(identity, "token", input),
    ).rejects.toThrow(AgentOperationError);
  });

  it("issues a ticket for a text extract", async () => {
    const { service } = fixture();
    const download = await service.prepare(identity, "token", { link: LINK });
    expect(download).toMatchObject({
      header: "X-Pages-Download-Ticket",
      expiresAt: Date.now() + 300_000,
      asset: { source: "agent", id: "abc-1", link: LINK },
      fileName: "a.txt",
      contentType: "text/plain",
      digest: "digest",
      representation: "text-extract",
      modelContent: "available-through-file-tool; not-yet-viewed",
    });
  });

  it("names the reason for an unsupported file", async () => {
    const { service, read } = fixture();
    read.mockResolvedValue(file("d", { type: "file", reason: "binary" }));
    const download = await service.prepare(identity, "token", { link: LINK });
    expect(download.modelContent).toBe("binary");
  });

  it("refuses an inactive actor and hides read failures", async () => {
    const { service, getById, read } = fixture();
    getById.mockResolvedValue(null);
    await expect(
      service.prepare(identity, "token", { link: LINK }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    getById.mockResolvedValue({ ...actor, isActive: false });
    await expect(
      service.prepare(identity, "token", { link: LINK }),
    ).rejects.toThrow(AgentOperationError);
    getById.mockResolvedValue({ ...actor, mustChangePassword: true });
    await expect(
      service.prepare(identity, "token", { link: LINK }),
    ).rejects.toThrow(AgentOperationError);
    getById.mockResolvedValue(actor);
    read.mockRejectedValue(new Error("gone"));
    await expect(
      service.prepare(identity, "token", { link: LINK }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("consume", () => {
  async function issue(f: Fixture): Promise<string> {
    return (await f.service.prepare(identity, "token", { link: LINK })).ticket;
  }

  it("returns the file once and rechecks the credential", async () => {
    const f = fixture();
    const ticket = await issue(f);
    expect((await f.service.consume(ticket)).fileName).toBe("a.txt");
    expect(f.verify).toHaveBeenCalledWith(hashAgentCredential("token"));
    await expect(f.service.consume(ticket)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("rejects an unknown or expired ticket", async () => {
    const f = fixture();
    await expect(f.service.consume("unknown")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const ticket = await issue(f);
    vi.advanceTimersByTime(300_001);
    await expect(f.service.consume(ticket)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("rejects another owner and a changed original", async () => {
    const f = fixture();
    f.verify.mockResolvedValue({ ...identity, userId: "other" });
    await expect(f.service.consume(await issue(f))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    f.verify.mockResolvedValue(identity);
    const ticket = await issue(f);
    f.read.mockResolvedValue(file("changed"));
    await expect(f.service.consume(ticket)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("keeps live tickets when it issues another one", async () => {
    const f = fixture();
    const first = await issue(f);
    await issue(f);
    expect((await f.service.consume(first)).fileName).toBe("a.txt");
  });

  it("drops expired tickets when it issues a new one", async () => {
    const f = fixture();
    const old = await issue(f);
    vi.advanceTimersByTime(300_001);
    const fresh = await issue(f);
    await expect(f.service.consume(old)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await f.service.consume(fresh)).fileName).toBe("a.txt");
  });
});
