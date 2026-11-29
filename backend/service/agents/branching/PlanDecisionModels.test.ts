import { beforeEach, describe, expect, it, vi } from "vitest";

import { PlanDecisionModels } from "./PlanDecisionModels";

import type { PlanDecisionModelsDependencies } from "./PlanDecisionModels";

const listed = vi.hoisted(() => ({ models: [] as unknown[] }));

vi.mock("../../chat/ChatDecisionModels", () => ({
  listDecisionModels: vi.fn(async () => listed.models),
  findDecisionModel: vi.fn(
    (
      models: { connectionId: string; model: string }[],
      selection: { connectionId: string; model: string },
    ) =>
      models.find(
        (entry) =>
          entry.connectionId === selection.connectionId &&
          entry.model === selection.model,
      ) ?? null,
  ),
}));

interface Fixture {
  readonly models: PlanDecisionModels;
  readonly resolveDefault: ReturnType<typeof vi.fn>;
}

function fixture(options: {
  readonly defaultModel?: { connectionId: string; model: string } | null;
  readonly isActive?: boolean;
  readonly known?: boolean;
}): Fixture {
  const resolveDefault = vi.fn(async () => options.defaultModel ?? null);
  const accounts =
    options.known === false
      ? []
      : [{ userId: "u1", isActive: options.isActive ?? true }];
  const dependencies = {
    connections: {},
    authorization: { snapshot: vi.fn(async () => ({ accounts })) },
    groups: { findIdsByMember: vi.fn(async () => ["g1"]) },
    settings: { resolve: resolveDefault },
    isSimulation: false,
  } as unknown as PlanDecisionModelsDependencies;
  return { models: new PlanDecisionModels(dependencies), resolveDefault };
}

const own = { connectionId: "c1", model: "m1" };

beforeEach(() => {
  listed.models = [{ ...own, modelName: "Model One" }];
});

describe("PlanDecisionModels.list", () => {
  it("lists the models for an active person", async () => {
    await expect(fixture({}).models.list("u1")).resolves.toEqual(listed.models);
  });

  it("lists nothing for an inactive or unknown account", async () => {
    await expect(
      fixture({ isActive: false }).models.list("u1"),
    ).resolves.toEqual([]);
    await expect(fixture({ known: false }).models.list("u1")).resolves.toEqual(
      [],
    );
  });
});

describe("PlanDecisionModels.defaultName", () => {
  it("is null without an instance model", async () => {
    await expect(fixture({}).models.defaultName()).resolves.toBeNull();
  });

  it("is null when the instance model is no longer listed", async () => {
    const { models } = fixture({
      defaultModel: { connectionId: "gone", model: "x" },
    });

    await expect(models.defaultName()).resolves.toBeNull();
  });

  it("names the model, preferring its model name", async () => {
    const { models } = fixture({ defaultModel: own });
    await expect(models.defaultName()).resolves.toBe("Model One");

    listed.models = [{ ...own }];
    await expect(models.defaultName()).resolves.toBe("m1");
  });
});

describe("PlanDecisionModels.hasDefault", () => {
  it("reports whether the instance has a model", async () => {
    await expect(fixture({}).models.hasDefault()).resolves.toBe(false);
    await expect(
      fixture({ defaultModel: own }).models.hasDefault(),
    ).resolves.toBe(true);
  });
});

describe("PlanDecisionModels.resolve", () => {
  it("falls back to the instance model for a decision without one", async () => {
    await expect(
      fixture({ defaultModel: own }).models.resolve("u1", {}),
    ).resolves.toEqual({ ...own, isDefault: true });
  });

  it("is null when the instance has no model either", async () => {
    await expect(fixture({}).models.resolve("u1", {})).resolves.toBeNull();
  });

  it("returns the own model when the person may use it", async () => {
    await expect(
      fixture({}).models.resolve("u1", { model: own }),
    ).resolves.toEqual({ ...own, isDefault: false });
  });

  it("is null for an own model that is not listed", async () => {
    await expect(
      fixture({ defaultModel: own }).models.resolve("u1", {
        model: { connectionId: "c9", model: "m9" },
      }),
    ).resolves.toBeNull();
  });

  it("is null for an own model of an inactive account", async () => {
    await expect(
      fixture({ isActive: false }).models.resolve("u1", { model: own }),
    ).resolves.toBeNull();
  });
});
