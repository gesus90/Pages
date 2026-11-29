import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { RUNNER_RELEASE } from "@/definition/RunnerMaintenance";

import { runnerUpdatePackage, setupScript } from "./RunnerArtifact";

afterEach(() => {
  vi.doUnmock("@/scripts/runner/transport.mjs?raw");
  vi.resetModules();
});

describe("runnerUpdatePackage", () => {
  it("describes the shipped modules with a matching digest", () => {
    const update = runnerUpdatePackage();
    const bytes = Buffer.from(update.payload, "base64");

    expect(update.version).toBe(RUNNER_RELEASE);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      update.sha256,
    );
    expect(Object.keys(JSON.parse(bytes.toString("utf8")).files)).toContain(
      "transport.mjs",
    );
  });

  it("rejects a package above the wire budget", async () => {
    vi.resetModules();
    vi.doMock("@/scripts/runner/transport.mjs?raw", () => ({
      default: "x".repeat(2 * 1024 * 1024),
    }));
    const artifact = await import("./RunnerArtifact");

    expect(() => artifact.runnerUpdatePackage()).toThrow(
      "Runner package exceeds wire budget",
    );
  });
});

describe("setupScript", () => {
  it("embeds every runner module in place of its placeholder", () => {
    expect(setupScript).not.toMatch(/__PAGES_RUNNER_[A-Z_]+__/u);
    expect(setupScript).not.toContain("__PAGES_SERVICE_MANAGER__");
  });
});
