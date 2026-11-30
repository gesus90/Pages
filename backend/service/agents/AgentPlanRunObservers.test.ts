import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  AgentPlanRunObservers,
  sharedAgentPlanRunObservers,
} from "./AgentPlanRunObservers";

import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const previous = { id: "before" } as unknown as AgentPlanRun;
const next = { id: "after" } as unknown as AgentPlanRun;

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.pagesAgentPlanRunObservers = undefined;
});

describe("AgentPlanRunObservers", () => {
  it("notifies observers and stops after removal", () => {
    const observers = new AgentPlanRunObservers();
    const runChanged = vi.fn();
    const remove = observers.add({ runChanged });

    observers.notify(previous, next);
    remove();
    observers.notify(previous, next);

    expect(runChanged).toHaveBeenCalledTimes(1);
    expect(runChanged).toHaveBeenCalledWith(previous, next);
  });

  it("logs a failing observer and still informs the others", () => {
    const observers = new AgentPlanRunObservers();
    const error = new Error("boom");
    const second = vi.fn();
    observers.add({
      runChanged: () => {
        throw error;
      },
    });
    observers.add({ runChanged: second });

    observers.notify(previous, next);

    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanRunObservers", error);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("announces a started run to observers that listen", () => {
    const observers = new AgentPlanRunObservers();
    const runStarted = vi.fn();
    const error = new Error("start");
    observers.add({ runChanged: vi.fn() });
    observers.add({ runChanged: vi.fn(), runStarted });
    observers.add({
      runChanged: vi.fn(),
      runStarted: () => {
        throw error;
      },
    });

    observers.notifyStarted(next);

    expect(runStarted).toHaveBeenCalledWith(next);
    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanRunObservers", error);
  });

  it("shares one registry per process", () => {
    const shared = sharedAgentPlanRunObservers();

    expect(shared).toBeInstanceOf(AgentPlanRunObservers);
    expect(sharedAgentPlanRunObservers()).toBe(shared);
  });
});
