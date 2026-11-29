import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { AcpWaitDiagnostics } from "./AcpWaitDiagnostics";
import { waitingRequest } from "./AcpAdmissionGroupTestFixture";

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  withLogContext: (context: unknown, run: () => unknown) => run(),
}));

describe("AcpWaitDiagnostics", () => {
  beforeEach(() => {
    vi.mocked(logEvent).mockClear();
  });

  it("logs a reason once and again when it changes", () => {
    const diagnostics = new AcpWaitDiagnostics();
    const request = waitingRequest("one");
    diagnostics.report([request], () => "memory");
    diagnostics.report([request], () => "memory");
    expect(logEvent).toHaveBeenCalledTimes(1);
    diagnostics.report([request], () => "capacity");
    expect(logEvent).toHaveBeenCalledTimes(2);
  });

  it("logs requests without a run", () => {
    new AcpWaitDiagnostics().report(
      [waitingRequest("two", undefined, null)],
      () => "memory",
    );
    expect(logEvent).toHaveBeenCalledTimes(1);
  });
});
