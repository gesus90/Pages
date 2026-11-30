import { describe, expect, it } from "vitest";

import { AgentOperationRegistry } from "./AgentOperationRegistry";

describe("AgentOperationRegistry", () => {
  it("refuses a second operation until the first one is released", () => {
    const registry = new AgentOperationRegistry();
    const release = registry.acquire("model", "check");
    expect(() => registry.acquire("model", "write")).toThrow(
      expect.objectContaining({ code: "check_in_progress" }),
    );
    release();
    expect(() => registry.acquire("model", "write")).not.toThrow();
  });

  it("reports a running login", () => {
    const registry = new AgentOperationRegistry();
    registry.acquire("model", "login");
    expect(() => registry.acquire("model", "check")).toThrow(
      expect.objectContaining({ code: "login_in_progress" }),
    );
    expect(() => registry.acquireExecution("model")).toThrow(
      expect.objectContaining({ code: "login_in_progress" }),
    );
  });

  it("refuses an operation while executions run, and counts them", () => {
    const registry = new AgentOperationRegistry();
    const first = registry.acquireExecution("model");
    const second = registry.acquireExecution("model");
    expect(() => registry.acquire("model", "write")).toThrow(
      expect.objectContaining({ code: "check_in_progress" }),
    );
    first();
    first();
    expect(() => registry.acquire("model", "write")).toThrow();
    second();
    expect(() => registry.acquire("model", "write")).not.toThrow();
  });

  it("refuses an execution while a non-login operation runs", () => {
    const registry = new AgentOperationRegistry();
    registry.acquire("model", "write");
    expect(() => registry.acquireExecution("model")).toThrow(
      expect.objectContaining({ code: "check_in_progress" }),
    );
  });

  it("releases the lock after success and after failure", async () => {
    const registry = new AgentOperationRegistry();
    await expect(registry.run("model", "check", async () => 7)).resolves.toBe(
      7,
    );
    await expect(
      registry.run("model", "check", async () => {
        throw new Error("failed");
      }),
    ).rejects.toThrow("failed");
    expect(() => registry.acquire("model", "check")).not.toThrow();
  });
});
