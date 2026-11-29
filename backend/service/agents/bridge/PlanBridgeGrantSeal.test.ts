import { createDecipheriv } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  openPlanBridgeToken,
  planBridgeBearerHash,
  sealPlanBridgeToken,
} from "./PlanBridgeGrantSeal";

import type * as CryptoModule from "node:crypto";

vi.mock("node:crypto", async (importOriginal) => {
  const original = await importOriginal<typeof CryptoModule>();
  return { ...original, createDecipheriv: vi.fn(original.createDecipheriv) };
});

const binding = {
  runId: "run",
  stepId: "step",
  instanceId: "instance",
  expiresAt: 100,
};

describe("PlanBridgeGrantSeal", () => {
  it("hashes a bearer to a stable hex lookup key", () => {
    expect(planBridgeBearerHash("bearer")).toMatch(/^[0-9a-f]{64}$/u);
    expect(planBridgeBearerHash("bearer")).toBe(planBridgeBearerHash("bearer"));
  });

  it("opens a seal with its bearer and binding", () => {
    const sealed = sealPlanBridgeToken("bearer", "secret", binding);
    expect(openPlanBridgeToken("bearer", sealed, binding)).toBe("secret");
  });

  it("refuses another bearer or another binding", () => {
    const sealed = sealPlanBridgeToken("bearer", "secret", binding);
    expect(openPlanBridgeToken("other", sealed, binding)).toBeNull();
    expect(
      openPlanBridgeToken("bearer", sealed, { ...binding, stepId: "moved" }),
    ).toBeNull();
  });

  it("refuses a seal that is too short", () => {
    expect(openPlanBridgeToken("bearer", "AAAA", binding)).toBeNull();
  });

  it("rethrows a failure that is not an error object", () => {
    const sealed = sealPlanBridgeToken("bearer", "secret", binding);
    vi.mocked(createDecipheriv).mockImplementationOnce(
      () =>
        ({
          setAAD: vi.fn(),
          setAuthTag: vi.fn(),
          update: () => {
            throw "not an error";
          },
        }) as unknown as ReturnType<typeof createDecipheriv>,
    );
    expect(() => openPlanBridgeToken("bearer", sealed, binding)).toThrow();
  });
});
