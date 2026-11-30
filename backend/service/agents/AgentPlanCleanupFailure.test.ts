import { expect, it } from "vitest";

import { cleanupScanFailure } from "./AgentPlanCleanupFailure";

function withCode(code: string): Error {
  return Object.assign(new Error("scan"), { code });
}

it.each(["EACCES", "EPERM"])("reports %s as denied access", (code) => {
  expect(cleanupScanFailure("step", "local_script", withCode(code))).toEqual({
    stepId: "step",
    kind: "local_script",
    reason: "scan_access_denied",
  });
});

it.each([
  ["another code", withCode("ENOENT")],
  ["an error without a code", new Error("scan")],
  ["a value that is no error", "EACCES"],
])("reports %s as unavailable", (name, error) => {
  expect(cleanupScanFailure("step", "local_script", error).reason).toBe(
    "scan_unavailable",
  );
});
