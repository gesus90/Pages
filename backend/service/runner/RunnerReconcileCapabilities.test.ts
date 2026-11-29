import { describe, expect, it, vi } from "vitest";

import {
  rememberReconcileCapabilities,
  type RunnerCapabilitySets,
} from "./RunnerReconcileCapabilities";

import type { RunnerMessage } from "@/definition/RunnerProtocol";

type Reconcile = Extract<RunnerMessage, { type: "reconcile" }>;

function sets(): RunnerCapabilitySets {
  return {
    hostFeatures: { remember: vi.fn() },
    communicationExecutors: new Set(),
    liveExecutors: new Set(),
    pagesExecutors: new Map(),
    githubProbes: new Set(),
    cliExecutors: new Set(),
    openCodeExecutors: new Set(),
    exactPayloadExecutors: new Set(),
    continuationExecutors: new Set(),
    interpreters: new Map(),
    tools: new Map(),
  } as unknown as RunnerCapabilitySets;
}

function message(fields: Record<string, unknown>): Reconcile {
  return { type: "reconcile", ...fields } as unknown as Reconcile;
}

describe("rememberReconcileCapabilities", () => {
  it("records every advertised capability", () => {
    const target = sets();
    const full = message({
      communicationVersion: 1,
      liveHistoryVersion: 1,
      pagesAccessVersion: 3,
      githubAccessVersion: 1,
      cliExecutorVersion: 1,
      openCodeExecutorVersion: 1,
      resultPayloadVersion: 1,
      continuationVersion: 1,
      executorVersion: 1,
      interpreters: [{ id: "node" }],
      tools: [{ id: "tool" }],
    });
    rememberReconcileCapabilities(target, "c", full);
    expect(target.hostFeatures.remember).toHaveBeenCalledWith("c", full);
    for (const set of [
      target.communicationExecutors,
      target.liveExecutors,
      target.githubProbes,
      target.cliExecutors,
      target.openCodeExecutors,
      target.exactPayloadExecutors,
      target.continuationExecutors,
    ])
      expect(set.has("c")).toBe(true);
    expect(target.pagesExecutors.get("c")).toBe(3);
    expect(target.interpreters.get("c")).toEqual([{ id: "node" }]);
    expect(target.tools.get("c")).toEqual([{ id: "tool" }]);
  });

  it("removes capabilities a later reconcile no longer advertises", () => {
    const target = sets();
    rememberReconcileCapabilities(
      target,
      "c",
      message({
        communicationVersion: 1,
        pagesAccessVersion: 1,
        tools: [{ id: "tool" }],
      }),
    );
    rememberReconcileCapabilities(target, "c", message({ executorVersion: 1 }));
    expect(target.communicationExecutors.has("c")).toBe(false);
    expect(target.pagesExecutors.has("c")).toBe(false);
    expect(target.tools.has("c")).toBe(false);
    expect(target.interpreters.has("c")).toBe(false);
  });
});
