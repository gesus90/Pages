import { describe, expect, it, vi } from "vitest";

import { AgentBusyError } from "@/backend/error/AgentBusyError";

import { AgentOperationRegistry } from "./AgentOperationRegistry";

describe("AgentOperationRegistry", () => {
  it("refuses a second mutation until the first one is released", () => {
    const registry = new AgentOperationRegistry();
    const release = registry.acquire("model", "write");
    expect(() => registry.acquire("model", "login")).toThrow(
      expect.objectContaining({ code: "check_in_progress", reason: "write" }),
    );
    release();
    expect(() => registry.acquire("model", "write")).not.toThrow();
  });

  it("reports a running login", async () => {
    const registry = new AgentOperationRegistry();
    registry.acquire("model", "login");
    expect(() => registry.acquire("model", "write")).toThrow(
      expect.objectContaining({ code: "login_in_progress", reason: "login" }),
    );
    expect(() => registry.acquireExecution("model")).toThrow(
      expect.objectContaining({ code: "login_in_progress" }),
    );
    await expect(
      registry.read("model", "catalog", async () => "models"),
    ).rejects.toMatchObject({ code: "login_in_progress", reason: "login" });
  });

  it("refuses a mutation while executions run, and counts them", () => {
    const registry = new AgentOperationRegistry();
    const first = registry.acquireExecution("model");
    const second = registry.acquireExecution("model");
    expect(registry.activeExecutions("model")).toBe(2);
    expect(() => registry.acquire("model", "write")).toThrow(
      expect.objectContaining({
        code: "check_in_progress",
        reason: "executions",
        executions: 2,
      }),
    );
    first();
    first();
    expect(() => registry.acquire("model", "write")).toThrow(
      expect.objectContaining({ reason: "executions", executions: 1 }),
    );
    second();
    expect(registry.activeExecutions("model")).toBe(0);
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
    await expect(registry.run("model", "write", async () => 7)).resolves.toBe(
      7,
    );
    await expect(
      registry.run("model", "write", async () => {
        throw new Error("failed");
      }),
    ).rejects.toThrow("failed");
    expect(() => registry.acquire("model", "write")).not.toThrow();
  });
});

describe("AgentOperationRegistry reads", () => {
  it("runs a read beside executions and refuses neither", async () => {
    const registry = new AgentOperationRegistry();
    const release = registry.acquireExecution("model");
    const reading = registry.read("model", "catalog", async () => "models");
    expect(() => registry.acquireExecution("model")()).not.toThrow();
    await expect(reading).resolves.toBe("models");
    expect(registry.activeExecutions("model")).toBe(1);
    release();
  });

  it("shares one operation between requests of the same kind", async () => {
    const registry = new AgentOperationRegistry();
    const operation = vi.fn(async () => "models");
    const first = registry.read("model", "catalog", operation);
    const second = registry.read("model", "catalog", operation);
    expect(second).toBe(first);
    await expect(first).resolves.toBe("models");
    expect(operation).toHaveBeenCalledTimes(1);
    await registry.read("model", "catalog", operation);
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("runs reads of different kinds side by side", async () => {
    const registry = new AgentOperationRegistry();
    const check = vi.fn(async () => "check");
    const results = await Promise.all([
      registry.read("model", "catalog", async () => "catalog"),
      registry.read("model", "check:auth", check),
      registry.read("model", "check:model", check),
    ]);
    expect(results).toEqual(["catalog", "check", "check"]);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("refuses a mutation while a read runs", async () => {
    const registry = new AgentOperationRegistry();
    const reading = registry.read("model", "check:auth", async () => "ok");
    expect(() => registry.acquire("model", "login")).toThrow(AgentBusyError);
    expect(() => registry.acquire("model", "login")).toThrow(
      expect.objectContaining({ code: "check_in_progress", reason: "read" }),
    );
    expect(() => registry.acquire("other", "login")).not.toThrow();
    await reading;
    expect(() => registry.acquire("model", "login")).not.toThrow();
  });

  it("refuses a read while a mutation runs", async () => {
    const registry = new AgentOperationRegistry();
    const operation = vi.fn(async () => "models");
    registry.acquire("model", "write");
    await expect(
      registry.read("model", "catalog", operation),
    ).rejects.toMatchObject({ code: "check_in_progress", reason: "write" });
    expect(operation).not.toHaveBeenCalled();
  });

  it("shares a failure and releases the read lock after it", async () => {
    const registry = new AgentOperationRegistry();
    const failure = new Error("failed");
    const first = registry.read("model", "catalog", async () => {
      throw failure;
    });
    const second = registry.read("model", "catalog", async () => "models");
    await expect(first).rejects.toBe(failure);
    await expect(second).rejects.toBe(failure);
    expect(() => registry.acquire("model", "write")).not.toThrow();
  });

  it("releases the read lock when the operation throws at once", async () => {
    const registry = new AgentOperationRegistry();
    const failure = new Error("failed");
    const reading = registry.read("model", "catalog", () => {
      throw failure;
    });
    expect(() => registry.acquire("model", "write")).toThrow(AgentBusyError);
    await expect(reading).rejects.toBe(failure);
    expect(() => registry.acquire("model", "write")).not.toThrow();
  });
});
