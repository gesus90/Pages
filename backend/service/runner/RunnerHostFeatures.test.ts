import { describe, expect, it } from "vitest";

import { RunnerHostFeatures } from "./RunnerHostFeatures";

import type { RunnerMessage } from "@/definition/RunnerProtocol";

type ReconcileMessage = Extract<RunnerMessage, { type: "reconcile" }>;

function reconcile(overrides: Record<string, unknown>): ReconcileMessage {
  return { type: "reconcile", ...overrides } as unknown as ReconcileMessage;
}

describe("RunnerHostFeatures", () => {
  it("reports no capability for an unknown connection", () => {
    const features = new RunnerHostFeatures();

    expect(features.supportsAccounts("c1")).toBe(false);
    expect(features.supportsBrowser("c1")).toBe(false);
    expect(features.supportsProgress("c1")).toBe(false);
  });

  it("remembers every announced capability", () => {
    const features = new RunnerHostFeatures();

    features.remember(
      "c1",
      reconcile({
        agentAccountsVersion: 1,
        browserVersion: 1,
        progressVersion: 1,
      }),
    );

    expect(features.supportsAccounts("c1")).toBe(true);
    expect(features.supportsBrowser("c1")).toBe(true);
    expect(features.supportsProgress("c1")).toBe(true);
  });

  it("replaces capabilities with an explicit downgrade", () => {
    const features = new RunnerHostFeatures();
    features.remember("c1", reconcile({ browserVersion: 1 }));

    features.remember("c1", reconcile({}));

    expect(features.supportsBrowser("c1")).toBe(false);
  });

  it("forgets a connection", () => {
    const features = new RunnerHostFeatures();
    features.remember("c1", reconcile({ progressVersion: 1 }));

    features.forget("c1");

    expect(features.supportsProgress("c1")).toBe(false);
  });
});
