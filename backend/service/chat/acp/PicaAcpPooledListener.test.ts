import { expect, it, vi } from "vitest";

import { PicaAcpPooledListener } from "./PicaAcpPooledListener";

import type { AcpSessionListener } from "@/backend/agents/acp/AcpChat";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function listenerOf(extras: Record<string, unknown> = {}): {
  base: {
    update: ReturnType<typeof vi.fn>;
    prompted: ReturnType<typeof vi.fn>;
    closed: ReturnType<typeof vi.fn>;
    initialized: ReturnType<typeof vi.fn>;
    announced: ReturnType<typeof vi.fn>;
    drained: ReturnType<typeof vi.fn>;
  };
  listener: AcpSessionListener;
} {
  const base = {
    update: vi.fn(),
    prompted: vi.fn(),
    closed: vi.fn(),
    initialized: vi.fn(),
    announced: vi.fn(),
    drained: vi.fn(async () => undefined),
    ...extras,
  };
  return { base, listener: doubleOf<AcpSessionListener>(base) };
}

it("has no helper or Codex hooks when the first listener has none", () => {
  const pooled = new PicaAcpPooledListener(listenerOf().listener);

  expect(pooled.picaCodex).toBeUndefined();
  expect(pooled.picaHelper).toBeUndefined();
});

it("passes updates to the current job and drops them between jobs", () => {
  const { base, listener } = listenerOf();
  const pooled = new PicaAcpPooledListener(listener);

  pooled.update(doubleOf({ kind: "u" }));
  pooled.prompted(null, true);
  pooled.closed();
  pooled.detach();
  pooled.update(doubleOf({ kind: "u" }));
  pooled.prompted(null);
  pooled.closed();
  pooled.initialized(true, undefined);
  pooled.announced(undefined);

  expect(base.update).toHaveBeenCalledTimes(1);
  expect(base.prompted).toHaveBeenCalledWith(null, true);
  expect(base.closed).toHaveBeenCalledTimes(1);
});

it("repeats the negotiated contract to the next job", () => {
  const first = listenerOf();
  const second = listenerOf();
  const pooled = new PicaAcpPooledListener(first.listener);

  pooled.initialized(true, { image: true });
  pooled.announced({ loadSession: true });
  pooled.detach();
  pooled.attach(second.listener);

  expect(first.base.initialized).toHaveBeenCalledWith(true, { image: true });
  expect(first.base.announced).toHaveBeenCalledWith({ loadSession: true });
  expect(second.base.initialized).toHaveBeenCalledWith(true, { image: true });
  expect(second.base.announced).toHaveBeenCalledWith({ loadSession: true });
});

it("attaches a listener without a negotiated contract and optional hooks", () => {
  const pooled = new PicaAcpPooledListener(listenerOf().listener);
  const bare = doubleOf<AcpSessionListener>({});

  pooled.attach(bare);
  pooled.initialized(false, null);
  pooled.announced(null);

  expect(() => pooled.attach(bare)).not.toThrow();
});

it("waits for the drain of the current job", async () => {
  const { base, listener } = listenerOf();
  const pooled = new PicaAcpPooledListener(listener);

  await pooled.drained();
  pooled.detach();
  await pooled.drained();

  expect(base.drained).toHaveBeenCalledTimes(1);
});

it("forwards the Codex catalog and capture to the current job", async () => {
  const catalog = vi.fn(async () => "catalog");
  const capture = vi.fn(async () => "capture");
  const { listener } = listenerOf({ picaCodex: { catalog, capture } });
  const pooled = new PicaAcpPooledListener(listener);

  await expect(pooled.picaCodex?.catalog()).resolves.toBe("catalog");
  await expect(pooled.picaCodex?.capture()).resolves.toBe("capture");

  pooled.detach();
  expect(() => pooled.picaCodex?.catalog()).toThrow(
    expect.objectContaining({ code: "general" }),
  );
});

it("forwards the helper path or reports none between jobs", () => {
  const { listener } = listenerOf({ picaHelper: () => "/helper" });
  const pooled = new PicaAcpPooledListener(listener);

  expect(pooled.picaHelper?.()).toBe("/helper");

  pooled.attach(doubleOf<AcpSessionListener>({}));
  expect(pooled.picaHelper?.()).toBeNull();

  pooled.detach();
  expect(pooled.picaHelper?.()).toBeNull();
});
