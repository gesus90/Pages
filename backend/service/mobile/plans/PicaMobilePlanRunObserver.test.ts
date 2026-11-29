import { describe, expect, it, vi } from "vitest";

import { PicaMobilePlanRunObserver } from "./PicaMobilePlanRunObserver";

import type { AgentPlanRun } from "@/definition/AgentPlan";

const logged = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: logged }));
vi.mock("@/backend/service/agents/AgentPlanRunFingerprint", () => ({
  planRunVisibleState: (run: { marker: string }): string => run.marker,
}));

function view(marker: string, userId = "user"): AgentPlanRun {
  return { marker, userId } as unknown as AgentPlanRun;
}

describe("PicaMobilePlanRunObserver", () => {
  it("tells the listeners of the account when the visible state changes", () => {
    const observer = new PicaMobilePlanRunObserver();
    const listener = vi.fn();
    const other = vi.fn();

    observer.watch("user", listener);
    observer.watch("else", other);
    observer.runChanged(view("a"), view("b"));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it("tells nobody when nothing visible changed or nobody listens", () => {
    const observer = new PicaMobilePlanRunObserver();
    const listener = vi.fn();

    observer.watch("user", listener);
    observer.runChanged(view("a"), view("a"));
    observer.runChanged(view("a", "nobody"), view("b", "nobody"));

    expect(listener).not.toHaveBeenCalled();
  });

  it("logs a failing listener and still tells the others", () => {
    const observer = new PicaMobilePlanRunObserver();
    const next = vi.fn();

    observer.watch("user", () => {
      throw new Error("broken");
    });
    observer.watch("user", next);
    observer.runChanged(view("a"), view("b"));

    expect(logged).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("stops telling a removed listener and forgets an empty account", () => {
    const observer = new PicaMobilePlanRunObserver();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = observer.watch("user", first);
    const stopSecond = observer.watch("user", second);

    stopFirst();
    observer.runChanged(view("a"), view("b"));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    stopSecond();
    stopSecond();
    observer.runChanged(view("a"), view("c"));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("keeps a newer set of listeners when an old stop runs late", () => {
    const observer = new PicaMobilePlanRunObserver();
    const stop = observer.watch("user", vi.fn());

    stop();
    const replacement = vi.fn();
    observer.watch("user", replacement);
    stop();
    observer.runChanged(view("a"), view("b"));

    expect(replacement).toHaveBeenCalledTimes(1);
  });
});
