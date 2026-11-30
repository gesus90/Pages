import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentQuotaCardOrderService } from "./AgentQuotaCardOrderService";

import type { AgentQuotaCardOrderRepository } from "@/backend/database/repositories/agent/AgentQuotaCardOrderRepository";
import type { User } from "@/definition/User";

const person = { id: "user-1" } as unknown as User;

interface Fixture {
  readonly service: AgentQuotaCardOrderService;
  readonly readJson: Mock;
  readonly writeJson: Mock;
}

function fixture(json: string | null): Fixture {
  const readJson = vi.fn(async () => json);
  const writeJson = vi.fn(async () => {});
  const service = new AgentQuotaCardOrderService(
    { readJson, writeJson } as unknown as AgentQuotaCardOrderRepository,
    () => new Date("2026-01-02T03:04:05.000Z"),
  );
  return { service, readJson, writeJson };
}

describe("AgentQuotaCardOrderService", () => {
  it("reads an empty order for a person who never sorted", async () => {
    const { service, readJson } = fixture(null);
    await expect(service.read(person)).resolves.toEqual({ order: [] });
    expect(readJson).toHaveBeenCalledWith("user-1");
  });

  it("reads a stored valid order", async () => {
    const { service } = fixture('["a","b"]');
    await expect(service.read(person)).resolves.toEqual({ order: ["a", "b"] });
  });

  it("falls back to the default order for invalid JSON or content", async () => {
    await expect(fixture("{").service.read(person)).resolves.toEqual({
      order: [],
    });
    await expect(fixture('["a","a"]').service.read(person)).resolves.toEqual({
      order: [],
    });
  });

  it("rethrows an unexpected parse failure", async () => {
    const { service } = fixture("[]");
    const failure = new Error("boom");
    vi.spyOn(JSON, "parse").mockImplementationOnce(() => {
      throw failure;
    });
    await expect(service.read(person)).rejects.toBe(failure);
    vi.restoreAllMocks();
  });

  it("stores the order with the clock time", async () => {
    const { service, writeJson } = fixture(null);
    await service.save(person, { order: ["x", "y"] });
    expect(writeJson).toHaveBeenCalledWith("user-1", {
      connectionIdsJson: '["x","y"]',
      updatedAt: "2026-01-02T03:04:05.000Z",
    });
  });

  it("uses the system clock by default", async () => {
    const writeJson = vi.fn(async () => {});
    const service = new AgentQuotaCardOrderService({
      writeJson,
    } as unknown as AgentQuotaCardOrderRepository);
    await service.save(person, { order: [] });
    expect(writeJson).toHaveBeenCalledTimes(1);
  });
});
