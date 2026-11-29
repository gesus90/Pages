import { describe, expect, it } from "vitest";

import {
  BackgroundSaveCoordinator,
  SupersededBackgroundSaveError,
  backgroundSaveCoordinator,
} from "./BackgroundSaveCoordinator";

const ORDER = { actorId: "a", objectId: "o", streamId: "s" };

describe("BackgroundSaveCoordinator", () => {
  it("runs a newer sequence and refuses a consumed one", async () => {
    const coordinator = new BackgroundSaveCoordinator();

    await expect(
      coordinator.run({ ...ORDER, sequence: 2 }, () => Promise.resolve("ok")),
    ).resolves.toBe("ok");
    await expect(
      coordinator.run({ ...ORDER, sequence: 2 }, () => Promise.resolve("x")),
    ).rejects.toBeInstanceOf(SupersededBackgroundSaveError);
    await expect(
      coordinator.run({ ...ORDER, sequence: 3 }, () => Promise.resolve("y")),
    ).resolves.toBe("y");
  });

  it("keeps separate streams independent", async () => {
    const coordinator = new BackgroundSaveCoordinator();

    await coordinator.run({ ...ORDER, sequence: 5 }, () => Promise.resolve());
    await expect(
      coordinator.run({ ...ORDER, streamId: "other", sequence: 1 }, () =>
        Promise.resolve("fresh"),
      ),
    ).resolves.toBe("fresh");
  });

  it("exports a shared instance", () => {
    expect(backgroundSaveCoordinator).toBeInstanceOf(BackgroundSaveCoordinator);
  });
});
