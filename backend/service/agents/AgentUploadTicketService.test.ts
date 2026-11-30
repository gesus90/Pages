import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentUploadTicketService } from "./AgentUploadTicketService";

import type { AgentAssetReturn } from "@/definition/AgentAssetTransfer";
import type { AgentIdentity } from "@/definition/McpAuthorization";

function identity(userId: string): AgentIdentity {
  return { userId } as unknown as AgentIdentity;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentUploadTicketService", () => {
  it("issues a five-minute ticket and consumes it once", async () => {
    const verify = vi.fn(async () => identity("u1"));
    const service = new AgentUploadTicketService(verify);
    const issued = service.issue("token", "u1", "a.txt", "t1");
    expect(issued.expiresAt).toBe(Date.now() + 300_000);
    const consumed = await service.consume(issued.ticket);
    expect(consumed).toMatchObject({
      fileName: "a.txt",
      ticketId: "t1",
      pageId: undefined,
      request: undefined,
    });
    await expect(consumed.revalidate()).resolves.toEqual(identity("u1"));
    expect(verify).toHaveBeenCalledTimes(2);
    await expect(service.consume(issued.ticket)).rejects.toMatchObject({
      code: "invalid_token",
    });
  });

  it("carries page, ticket and return request of an object destination", async () => {
    const service = new AgentUploadTicketService(async () => identity("u1"));
    const request = { assetId: "a" } as unknown as AgentAssetReturn;
    const issued = service.issue("token", "u1", "a.txt", {
      ticketId: "t1",
      pageId: "p1",
      request,
    });
    const consumed = await service.consume(issued.ticket);
    expect(consumed.ticketId).toBe("t1");
    expect(consumed.pageId).toBe("p1");
    expect(consumed.request).toMatchObject({ assetId: "a" });
    expect(consumed.request).toHaveProperty("credentialHash");
  });

  it("issues a ticket without destination", async () => {
    const service = new AgentUploadTicketService(async () => identity("u1"));
    const consumed = await service.consume(
      service.issue("token", "u1", "a.txt").ticket,
    );
    expect(consumed.ticketId).toBeUndefined();
  });

  it("rejects an unknown ticket", async () => {
    const service = new AgentUploadTicketService(async () => identity("u1"));
    await expect(service.consume("unknown")).rejects.toMatchObject({
      code: "invalid_token",
    });
  });

  it("rejects an expired ticket and drops it on the next issue", async () => {
    const service = new AgentUploadTicketService(async () => identity("u1"));
    const expired = service.issue("token", "u1", "a.txt");
    const second = service.issue("token", "u1", "b.txt");
    vi.advanceTimersByTime(300_000);
    await expect(service.consume(expired.ticket)).rejects.toMatchObject({
      code: "invalid_token",
    });
    const third = service.issue("token", "u1", "c.txt");
    await expect(service.consume(second.ticket)).rejects.toMatchObject({
      code: "invalid_token",
    });
    await expect(service.consume(third.ticket)).resolves.toMatchObject({
      fileName: "c.txt",
    });
  });

  it("rejects a credential that now belongs to another account", async () => {
    const service = new AgentUploadTicketService(async () => identity("u2"));
    const issued = service.issue("token", "u1", "a.txt");
    await expect(service.consume(issued.ticket)).rejects.toMatchObject({
      code: "invalid_token",
    });
  });
});
