import { describe, expect, it } from "vitest";

import {
  decideContinuation,
  readContinuationCapabilities,
  reconstructedContext,
} from "./AgentSessionContinuation";

import type { ContinuationFacts } from "./AgentSessionContinuation";

const BASE: ContinuationFacts = {
  isAuthorized: true,
  isConfigurationCompatible: true,
  isProcessAlive: false,
  acpSessionId: "session",
  capabilities: { canLoad: false, canResume: false },
  canUseCapabilities: true,
  canReconstruct: false,
  hasPlanCheckpoint: false,
};

describe("readContinuationCapabilities", () => {
  it("reads nothing from a missing announcement", () => {
    const none = { canLoad: false, canResume: false };

    expect(readContinuationCapabilities(null)).toEqual(none);
    expect(readContinuationCapabilities(undefined)).toEqual(none);
    expect(readContinuationCapabilities({})).toEqual(none);
    expect(
      readContinuationCapabilities({ sessionCapabilities: { resume: null } }),
    ).toEqual(none);
  });

  it("reads load and resume when announced", () => {
    expect(
      readContinuationCapabilities({
        loadSession: true,
        sessionCapabilities: { resume: {} },
      }),
    ).toEqual({ canLoad: true, canResume: true });
  });
});

describe("decideContinuation", () => {
  it("denies access first", () => {
    expect(
      decideContinuation({
        ...BASE,
        isAuthorized: false,
        hasPlanCheckpoint: true,
      }),
    ).toEqual({
      mode: "unavailable",
      reason: "access_denied",
      hasPlanCheckpoint: true,
    });
  });

  it("rejects a changed configuration", () => {
    expect(
      decideContinuation({ ...BASE, isConfigurationCompatible: false }).reason,
    ).toBe("configuration_incompatible");
  });

  it("continues a live process", () => {
    expect(decideContinuation({ ...BASE, isProcessAlive: true })).toEqual({
      mode: "live",
      reason: null,
      hasPlanCheckpoint: false,
    });
  });

  it("prefers resume, then load", () => {
    expect(
      decideContinuation({
        ...BASE,
        capabilities: { canLoad: true, canResume: true },
      }).mode,
    ).toBe("resume");
    expect(
      decideContinuation({
        ...BASE,
        capabilities: { canLoad: true, canResume: false },
      }).mode,
    ).toBe("load");
  });

  it("does not continue natively without a session ID or a path", () => {
    const offered = { canLoad: true, canResume: true };

    expect(
      decideContinuation({ ...BASE, acpSessionId: null, capabilities: offered })
        .reason,
    ).toBe("native_session_ended");
    expect(
      decideContinuation({
        ...BASE,
        canUseCapabilities: false,
        capabilities: offered,
      }).reason,
    ).toBe("pages_resume_unavailable");
  });

  it("reconstructs and names why", () => {
    expect(
      decideContinuation({ ...BASE, canReconstruct: true, capabilities: null }),
    ).toMatchObject({ mode: "reconstructed", reason: "capabilities_unknown" });
    expect(decideContinuation({ ...BASE, canReconstruct: true })).toMatchObject(
      { mode: "reconstructed", reason: "native_session_ended" },
    );
  });

  it("is unavailable when nothing offers a continuation", () => {
    expect(decideContinuation({ ...BASE, capabilities: null }).reason).toBe(
      "native_session_ended",
    );
    expect(
      decideContinuation({
        ...BASE,
        canUseCapabilities: false,
        capabilities: { canLoad: true, canResume: false },
      }).reason,
    ).toBe("pages_resume_unavailable");
  });
});

describe("reconstructedContext", () => {
  it("keeps the whole history when it fits", () => {
    const text = reconstructedContext(["a", "b"], 1_000);

    expect(text.split("\n").slice(1)).toEqual(["a", "b"]);
    expect(text).toContain("Pages started a new session.");
  });

  it("keeps the newest lines and counts the omitted ones", () => {
    const header = reconstructedContext([], 1_000).length;
    const history = [
      "a".repeat(20),
      "b".repeat(20),
      "c".repeat(20),
      "d".repeat(20),
    ];

    const lines = reconstructedContext(history, header + 70)
      .split("\n")
      .slice(1);

    expect(lines).toEqual(["[3 earlier entries omitted]", "d".repeat(20)]);
  });

  it("states no omission for an empty history", () => {
    expect(reconstructedContext([], 1_000)).not.toContain("omitted");
  });
});
