import { describe, expect, it, vi } from "vitest";

import { HealthService } from "./HealthService";

import type { Database } from "@/backend/database/Database";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

describe("HealthService", () => {
  it("reports the worker state", () => {
    const database = {
      executorStatus: () => ({ worker: { state: "ready" } }),
    } as unknown as Database;

    expect(new HealthService(database).databaseState()).toBe("ready");
  });

  it("reports a database that answers", async () => {
    const database = { query: vi.fn().mockResolvedValue([]) };

    await expect(
      new HealthService(database as unknown as Database).canQueryDatabase(),
    ).resolves.toBe(true);
  });

  it("reports a database that fails", async () => {
    const database = { query: vi.fn().mockRejectedValue(new Error("down")) };

    await expect(
      new HealthService(database as unknown as Database).canQueryDatabase(),
    ).resolves.toBe(false);
  });
});
