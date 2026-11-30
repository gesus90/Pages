import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanReadDenied } from "@/backend/error/AgentPlanReadDenied";
import { logCaughtError } from "@/backend/logging/Logger";

import { readPlanContext, readPlanPage } from "./AgentPlanPage";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/ReadScope", () => ({
  withReadScope: <T>(work: () => Promise<T>): Promise<T> => work(),
}));

function serviceOf(selected: object | null = null): Record<string, never> {
  return stubOf({
    summaries: vi.fn().mockResolvedValue([{ id: "plan-1" }]),
    workspaces: vi.fn().mockResolvedValue([{ id: "ws-1" }]),
    detailedView: vi.fn().mockResolvedValue(selected),
    team: vi
      .fn()
      .mockResolvedValue({ isAdministrator: true, departmentId: "dep" }),
    sources: vi.fn().mockResolvedValue({ agents: [1], tasks: [] }),
    directory: vi.fn().mockResolvedValue({ users: [] }),
    control: vi.fn().mockResolvedValue({ state: "idle" }),
    run: vi.fn(),
  });
}

const none = { planId: null, workspaceId: null };

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

describe("readPlanContext", () => {
  it("builds the context without selection", async () => {
    const service = serviceOf();
    const context = await readPlanContext(
      { service: service as never, runs: stubOf({}) },
      "user",
      none,
    );
    expect(context).toMatchObject({
      userId: "user",
      isAdministrator: true,
      teamDepartmentId: "dep",
      remoteWorkspaces: [],
      selected: null,
      sources: { agents: [], tasks: [] },
    });
  });

  it("reads the selected plan, remote choices and sources", async () => {
    const service = serviceOf({ id: "plan-1", workspaceId: "ws-1" });
    const choices = vi.fn().mockResolvedValue([{ id: "r" }]);
    const context = await readPlanContext(
      {
        service: service as never,
        runs: stubOf({}),
        remoteTargets: stubOf({ choices }),
      },
      "user",
      { planId: "plan-1", workspaceId: null },
    );
    expect(context.remoteWorkspaces).toEqual([{ id: "r" }]);
    expect(context.sources).toEqual({ agents: [1], tasks: [] });
  });

  it("treats a non-true administrator flag as false", async () => {
    const service = serviceOf();
    (service.team as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      departmentId: null,
    });
    const context = await readPlanContext(
      { service: service as never, runs: stubOf({}) },
      "user",
      none,
    );
    expect(context.isAdministrator).toBe(false);
  });

  it("denies a workspace that is unavailable", async () => {
    await expect(
      readPlanContext(
        { service: serviceOf() as never, runs: stubOf({}) },
        "user",
        { planId: null, workspaceId: "missing" },
      ),
    ).rejects.toBeInstanceOf(AgentPlanReadDenied);
  });

  it("repairs a plan whose workspace registration is gone", async () => {
    const service = serviceOf({
      id: "plan-1",
      workspaceId: "gone",
      isWorkspaceMissing: true,
    });
    const context = await readPlanContext(
      { service: service as never, runs: stubOf({}) },
      "user",
      { planId: "plan-1", workspaceId: null },
    );
    expect(context.sources).toEqual({ agents: [], tasks: [] });
  });
});

describe("readPlanPage", () => {
  it("returns an empty history without a selection", async () => {
    const page = await readPlanPage(
      { service: serviceOf() as never, runs: stubOf({}) },
      "user",
      none,
    );
    expect(page.runs).toEqual([]);
    expect(page.control).toBeUndefined();
  });

  it("reads the newest readable run and the control state", async () => {
    const service = serviceOf({ id: "plan-1", workspaceId: "ws-1" });
    (service.run as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new AgentError("plan_access_denied"))
      .mockResolvedValueOnce({ id: "run-2" });
    const entries = vi
      .fn()
      .mockResolvedValue([{ id: "run-1" }, { id: "run-2" }]);
    const page = await readPlanPage(
      { service: service as never, runs: stubOf({ entries }) },
      "user",
      { planId: "plan-1", workspaceId: null },
    );
    expect(page.runs).toEqual([{ id: "run-2" }]);
    expect(page.control).toEqual({ state: "idle" });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("returns no history when no entry is readable", async () => {
    const service = serviceOf({ id: "plan-1", workspaceId: "ws-1" });
    const entries = vi.fn().mockResolvedValue([]);
    const page = await readPlanPage(
      { service: service as never, runs: stubOf({ entries }) },
      "user",
      { planId: "plan-1", workspaceId: null },
    );
    expect(page.runs).toEqual([]);
  });

  it("rethrows unexpected read errors", async () => {
    const service = serviceOf({ id: "plan-1", workspaceId: "ws-1" });
    (service.run as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("boom"),
    );
    const entries = vi.fn().mockResolvedValue([{ id: "run-1" }]);
    await expect(
      readPlanPage(
        { service: service as never, runs: stubOf({ entries }) },
        "user",
        { planId: "plan-1", workspaceId: null },
      ),
    ).rejects.toThrow("boom");
  });
});
