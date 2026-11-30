import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";

import {
  AgentWriteOperationService,
  type AgentWriteDependencies,
} from "./AgentWriteOperationService";

import type { Mock } from "vitest";
import type { AgentUploadTicketService } from "./AgentUploadTicketService";
import type { AgentIdentity } from "@/definition/McpAuthorization";

const TICKET = "11111111-1111-1111-1111-111111111111";
const PAGE = "22222222-2222-2222-2222-222222222222";

function identity(overrides: Partial<AgentIdentity> = {}): AgentIdentity {
  return {
    userId: "u1",
    isAdmin: false,
    permissions: ["write"],
    ...overrides,
  } as unknown as AgentIdentity;
}

type AsyncMock<Result> = Mock<(...args: unknown[]) => Promise<Result>>;

interface Fixture {
  service: AgentWriteOperationService;
  issue: Mock<AgentUploadTicketService["issue"]>;
  authorize: AsyncMock<void>;
  authorizeWiki: AsyncMock<void>;
  create: AsyncMock<{ pageId: string }>;
  getById: AsyncMock<{
    id: string;
    isActive: boolean;
    mustChangePassword: boolean;
  }>;
}

function fixture(withUploads = true): Fixture {
  const issue = vi.fn<AgentUploadTicketService["issue"]>(() => ({
    ticket: "t",
    expiresAt: 1,
  }));
  const authorize: AsyncMock<void> = vi.fn(async () => {});
  const authorizeWiki: AsyncMock<void> = vi.fn(async () => {});
  const create: AsyncMock<{ pageId: string }> = vi.fn(async () => ({
    pageId: "p",
  }));
  const getById: Fixture["getById"] = vi.fn(async () => ({
    id: "u1",
    isActive: true,
    mustChangePassword: false,
  }));
  const dependencies = {
    users: { getById },
    tickets: { issue },
    assets: { validateFileName: vi.fn((name: string) => `v-${name}`) },
    ticketUploads: withUploads ? { authorize, authorizeWiki } : undefined,
    create: { create },
    wiki: {
      getSettings: vi.fn(async () => ({
        mediaLimitBytes: 1,
        fileLimitBytes: 2,
      })),
    },
  } as unknown as AgentWriteDependencies;
  return {
    service: new AgentWriteOperationService(dependencies),
    issue,
    authorize,
    authorizeWiki,
    create,
    getById,
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe("AgentWriteOperationService.prepare", () => {
  it("rejects limited runs and missing write permission", async () => {
    const { service } = fixture();
    const limited = identity({
      run: { reach: "read" },
    } as unknown as Partial<AgentIdentity>);
    expect(await failure(service.prepare(limited, "k", {}))).toBeInstanceOf(
      AgentOperationError,
    );
    expect(
      await failure(
        service.prepare(identity({ permissions: [] }), "k", { fileName: "a" }),
      ),
    ).toBeInstanceOf(AgentOperationError);
  });

  it("issues a plain capability for an admin with a full run", async () => {
    const { service, issue } = fixture();
    const full = identity({
      isAdmin: true,
      permissions: [],
      run: { reach: "full" },
    } as unknown as Partial<AgentIdentity>);
    const response = await service.prepare(full, "tok", { fileName: "a.txt" });
    expect(issue).toHaveBeenCalledWith("tok", "u1", "v-a.txt", undefined);
    expect(response).toMatchObject({
      apiVersion: "1",
      result: {
        header: "X-Pages-Upload-Ticket",
        mediaLimitBytes: 1,
        fileLimitBytes: 2,
      },
    });
  });

  it("authorizes a ticket destination", async () => {
    const { service, issue, authorize, authorizeWiki } = fixture();
    await service.prepare(identity(), "tok", {
      fileName: "a",
      ticketId: TICKET,
    });
    expect(authorize).toHaveBeenCalledWith(expect.anything(), TICKET);
    expect(authorizeWiki).not.toHaveBeenCalled();
    expect(issue).toHaveBeenCalledWith("tok", "u1", "v-a", TICKET);
  });

  it("authorizes a page destination with a return request", async () => {
    const { service, issue, authorizeWiki } = fixture();
    await service.prepare(identity(), "tok", {
      fileName: "a",
      pageId: PAGE,
      operationId: "op",
    });
    expect(authorizeWiki).toHaveBeenCalledWith(expect.anything(), PAGE);
    expect(issue.mock.calls[0]?.[3]).toMatchObject({
      pageId: PAGE,
      request: { operationId: "op" },
    });
  });

  it("requires the upload service for a destination", async () => {
    const { service } = fixture(false);
    expect(
      await failure(
        service.prepare(identity(), "t", { fileName: "a", ticketId: TICKET }),
      ),
    ).toBeInstanceOf(AgentOperationError);
  });
});

describe("AgentWriteOperationService.create", () => {
  const input = {
    operationId: "op",
    projectId: "pr",
    parentId: null,
    title: "T",
    content: "C",
    icon: null,
    assetIds: [],
  };

  it("creates for an active account", async () => {
    const { service, create } = fixture();
    const response = await service.create(identity(), input);
    expect(create).toHaveBeenCalled();
    expect(response).toEqual({ apiVersion: "1", result: { pageId: "p" } });
  });

  it("rejects non-object input", async () => {
    const { service } = fixture();
    for (const bad of [null, [], "x"])
      expect(await failure(service.create(identity(), bad))).toBeInstanceOf(
        AgentOperationError,
      );
  });

  it("rejects missing, inactive and password-change accounts", async () => {
    for (const account of [
      null,
      { isActive: false, mustChangePassword: false },
      { isActive: true, mustChangePassword: true },
    ]) {
      const { service, getById } = fixture();
      getById.mockResolvedValueOnce(account as never);
      expect(await failure(service.create(identity(), input))).toBeInstanceOf(
        McpAuthorizationError,
      );
    }
  });
});
