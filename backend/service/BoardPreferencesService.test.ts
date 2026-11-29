import { describe, expect, it, vi, type Mock } from "vitest";

import { DEFAULT_BOARD_PREFERENCES } from "@/definition/BoardPreferences";

import { BoardPreferencesService } from "./BoardPreferencesService";

import type { UserBoardPreferencesRepository } from "@/backend/database/repositories/UserBoardPreferencesRepository";

function createRepository(stored: string | null): {
  findByUserId: Mock;
  upsert: Mock;
} {
  return {
    findByUserId: vi.fn().mockResolvedValue(stored),
    upsert: vi.fn().mockResolvedValue(undefined),
  };
}

describe("BoardPreferencesService", () => {
  it("returns the defaults when nothing is stored", async () => {
    const service = new BoardPreferencesService(
      createRepository(null) as unknown as UserBoardPreferencesRepository,
    );

    await expect(service.find("u1")).resolves.toEqual(
      DEFAULT_BOARD_PREFERENCES,
    );
  });

  it("falls back to defaults for an invalid stored value", async () => {
    const service = new BoardPreferencesService(
      createRepository("not json") as unknown as UserBoardPreferencesRepository,
    );

    await expect(service.find("u1")).resolves.toEqual(
      DEFAULT_BOARD_PREFERENCES,
    );
  });

  it("normalizes and stores preferences", async () => {
    const repository = createRepository(null);
    const service = new BoardPreferencesService(
      repository as unknown as UserBoardPreferencesRepository,
    );

    const saved = await service.save("u1", { view: "nonsense" });

    expect(saved).toEqual(DEFAULT_BOARD_PREFERENCES);
    expect(repository.upsert).toHaveBeenCalledWith("u1", expect.any(String));
  });
});
