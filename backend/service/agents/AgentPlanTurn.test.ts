import { describe, expect, it } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { waitForTurn } from "./AgentPlanTurn";

describe("waitForTurn", () => {
  it("resolves when the earlier turns are ready", async () => {
    const controller = new AbortController();
    await expect(
      waitForTurn(Promise.resolve(), controller.signal),
    ).resolves.toBeUndefined();
  });

  it("cancels at once when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      waitForTurn(new Promise<void>(() => undefined), controller.signal),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  });

  it("cancels when a stop arrives while waiting", async () => {
    const controller = new AbortController();
    const waiting = waitForTurn(
      new Promise<void>(() => undefined),
      controller.signal,
    );
    controller.abort();
    await expect(waiting).rejects.toBeInstanceOf(AgentPlanCancelledError);
  });
});
