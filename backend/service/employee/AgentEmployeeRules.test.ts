import { expect, it, vi } from "vitest";

import {
  requireAgentAccount,
  requireDepartments,
  requireIdle,
  requireRole,
  sameDepartments,
} from "./AgentEmployeeRules";

import type { AuthorizationSnapshot } from "@/backend/database/repositories/AuthorizationRepository";
import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";

const snapshot = {
  accounts: [{ userId: "agent", isAgent: true }, { userId: "human" }],
  roles: [{ id: "r1" }],
  departments: [{ id: "d1" }, { id: "d2" }],
} as unknown as AuthorizationSnapshot;

it("resolves agent accounts only", () => {
  expect(requireAgentAccount(snapshot, "agent")).toMatchObject({
    userId: "agent",
  });
  expect(() => requireAgentAccount(snapshot, "human")).toThrow("notFound");
  expect(() => requireAgentAccount(snapshot, "ghost")).toThrow("notFound");
});

it("resolves known roles only", () => {
  expect(requireRole(snapshot, "r1")).toEqual({ id: "r1" });
  expect(() => requireRole(snapshot, "x")).toThrow("invalidInput");
});

it("refuses unknown departments", () => {
  expect(() => requireDepartments(snapshot, ["d1", "d2"])).not.toThrow();
  expect(() => requireDepartments(snapshot, [])).not.toThrow();
  expect(() => requireDepartments(snapshot, ["d1", "x"])).toThrow(
    "invalidInput",
  );
});

it("compares departments regardless of order", () => {
  expect(sameDepartments(["a", "b"], ["b", "a"])).toBe(true);
  expect(sameDepartments(["a"], ["a", "b"])).toBe(false);
  expect(sameDepartments(["a", "c"], ["a", "b"])).toBe(false);
});

it("refuses a change while the agent runs", async () => {
  const store = (running: boolean): EmployeeStore =>
    ({
      removals: () => ({ isRunning: vi.fn().mockResolvedValue(running) }),
    }) as unknown as EmployeeStore;

  await expect(requireIdle(store(false), "a")).resolves.toBeUndefined();
  await expect(requireIdle(store(true), "a")).rejects.toMatchObject({
    code: "busy",
  });
});
