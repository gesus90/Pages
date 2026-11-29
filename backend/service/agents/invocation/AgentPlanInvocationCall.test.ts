import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { requireManagementScriptExecution } from "@/backend/service/management/ManagementPlanAccess";
import { planStartIssues } from "@/definition/AgentPlanStart";
import { planEntryContract } from "@/definition/AgentPlanJump";
import { canRunPlan } from "@/definition/AgentPlanTeam";

import { callIdentity, findOrCreateCall } from "./AgentPlanInvocationCall";
import { resolveNodeValues } from "./AgentPlanInvocationBindings";
import { applyEntryContract } from "./AgentPlanInvocationValues";

vi.mock("@/backend/service/management/ManagementPlanAccess", () => ({
  requireManagementScriptExecution: vi.fn(),
}));
vi.mock("@/definition/AgentPlanStart", () => ({ planStartIssues: vi.fn() }));
vi.mock("@/definition/AgentPlanTeam", () => ({ canRunPlan: vi.fn() }));
vi.mock("@/definition/AgentPlanJump", () => ({ planEntryContract: vi.fn() }));
vi.mock("./AgentPlanInvocationBindings", () => ({
  resolveNodeValues: vi.fn(),
}));
vi.mock("./AgentPlanInvocationValues", () => ({ applyEntryContract: vi.fn() }));

const active = stub<never>({
  view: {
    id: "run",
    planId: "src",
    userId: "u",
    steps: [{ id: "j", activation: 3 }],
  },
});

const node = (overrides: object = {}): never =>
  stub<never>({
    id: "j",
    target: { planId: "tp", entryNodeId: "e" },
    wait: "result",
    timeout: { kind: "none" },
    workspace: "shared",
    bindings: {},
    ...overrides,
  });

interface Setup {
  readonly invocations: Record<
    "create" | "findBySource" | "findByTargetRun",
    Mock
  >;
  readonly access: { readonly require: Mock };
}

function create(overrides: Record<string, unknown> = {}): Setup {
  const dependencies = {
    invocations: {
      create: vi.fn((record: object) =>
        Promise.resolve({ record: { created: record } }),
      ),
      findBySource: vi.fn().mockResolvedValue(null),
      findByTargetRun: vi.fn().mockResolvedValue(null),
    },
    access: {
      require: vi.fn().mockResolvedValue({
        id: "tp",
        revision: 7,
        rights: { canReadAllRuns: true },
      }),
    },
    ...overrides,
  };
  return stub<Setup>(dependencies);
}

const code = (value: string): unknown =>
  expect.objectContaining({ code: value });

describe("callIdentity", () => {
  it("is stable per activation", () => {
    const first = callIdentity(active, node());
    const again = callIdentity(active, node());

    expect(first).toEqual(again);
    expect(first.activation).toBe(3);
    expect(first.key).toBe("3");
    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    );
  });

  it("starts at the first activation of a node without a result", () => {
    expect(callIdentity(active, node({ id: "other" })).activation).toBe(1);
  });
});

describe("findOrCreateCall (1)", () => {
  beforeEach(() => {
    vi.mocked(canRunPlan).mockReset().mockReturnValue(true);
    vi.mocked(requireManagementScriptExecution).mockReset();
    vi.mocked(planEntryContract)
      .mockReset()
      .mockReturnValue(
        stub<never>({
          inputs: [],
          returns: [],
          hasReturnConflict: false,
        }),
      );
    vi.mocked(planStartIssues).mockReset().mockReturnValue([]);
    vi.mocked(resolveNodeValues).mockReset().mockReturnValue({});
    vi.mocked(applyEntryContract).mockReset().mockReturnValue({});
  });

  it("returns a call that is already stored", async () => {
    const dependencies = create();
    dependencies.invocations.findBySource.mockResolvedValue({ known: true });

    await expect(
      findOrCreateCall(active, node(), dependencies),
    ).resolves.toEqual({
      known: true,
    });
    expect(dependencies.invocations.create).not.toHaveBeenCalled();
  });

  it("stores a new call with a frozen revision", async () => {
    const dependencies = create();

    const result = (await findOrCreateCall(
      active,
      node(),
      dependencies,
    )) as unknown as {
      created: Record<string, unknown>;
    };

    expect(result.created).toMatchObject({
      sourcePlanId: "src",
      sourceRunId: "run",
      sourceNodeId: "j",
      activation: 3,
      iteration: null,
      targetPlanId: "tp",
      targetRevision: 7,
      entryNodeId: "e",
      signalName: null,
      deadlineAt: null,
    });
    expect(requireManagementScriptExecution).toHaveBeenCalledWith(
      true,
      expect.anything(),
    );
  });

  it("sets a deadline and a signal name", async () => {
    const dependencies = create();
    dependencies.access.require.mockResolvedValue({ id: "tp", revision: 1 });

    const waiting = (await findOrCreateCall(
      active,
      node({
        wait: "signal",
        signalName: "go",
        timeout: { kind: "minutes", minutes: 2 },
      }),
      dependencies,
    )) as unknown as { created: { deadlineAt: string; signalName: string } };
    const unnamed = (await findOrCreateCall(
      active,
      node({ wait: "signal", timeout: { kind: "minutes", minutes: 2 } }),
      dependencies,
    )) as unknown as { created: { signalName: string | null } };
    const continued = (await findOrCreateCall(
      active,
      node({ wait: "continue", timeout: { kind: "minutes", minutes: 2 } }),
      dependencies,
    )) as unknown as { created: { deadlineAt: string | null } };

    expect(waiting.created.signalName).toBe("go");
    expect(Date.parse(waiting.created.deadlineAt)).toBeGreaterThan(Date.now());
    expect(unnamed.created.signalName).toBeNull();
    expect(continued.created.deadlineAt).toBeNull();
    expect(requireManagementScriptExecution).toHaveBeenCalledWith(
      false,
      expect.anything(),
    );
  });
});

describe("findOrCreateCall (2)", () => {
  beforeEach(() => {
    vi.mocked(canRunPlan).mockReset().mockReturnValue(true);
    vi.mocked(requireManagementScriptExecution).mockReset();
    vi.mocked(planEntryContract)
      .mockReset()
      .mockReturnValue(
        stub<never>({
          inputs: [],
          returns: [],
          hasReturnConflict: false,
        }),
      );
    vi.mocked(planStartIssues).mockReset().mockReturnValue([]);
    vi.mocked(resolveNodeValues).mockReset().mockReturnValue({});
    vi.mocked(applyEntryContract).mockReset().mockReturnValue({});
  });

  it("needs a target", async () => {
    await expect(
      findOrCreateCall(active, node({ target: null }), create()),
    ).rejects.toThrowError(code("plan_jump_target_unavailable"));
  });

  it("hides why a target cannot be read, but not unexpected failures", async () => {
    const denied = create();
    denied.access.require.mockRejectedValue(
      new AgentError("plan_access_denied"),
    );
    const broken = create();
    broken.access.require.mockRejectedValue(new Error("db"));

    await expect(
      findOrCreateCall(active, node(), denied as never),
    ).rejects.toThrowError(code("plan_jump_target_unavailable"));
    await expect(
      findOrCreateCall(active, node(), broken as never),
    ).rejects.toThrow("db");
  });

  it("refuses a target the executor may not run", async () => {
    vi.mocked(canRunPlan).mockReturnValue(false);

    await expect(
      findOrCreateCall(active, node(), create()),
    ).rejects.toThrowError(code("plan_jump_target_unavailable"));
  });

  it.each([
    ["no contract", () => vi.mocked(planEntryContract).mockReturnValue(null)],
    [
      "a return conflict",
      () =>
        vi.mocked(planEntryContract).mockReturnValue(
          stub<never>({
            inputs: [],
            returns: [],
            hasReturnConflict: true,
          }),
        ),
    ],
    [
      "start issues",
      () => vi.mocked(planStartIssues).mockReturnValue([{}] as never),
    ],
  ])("refuses an entry with %s", async (label, arrange) => {
    arrange();

    await expect(
      findOrCreateCall(active, node(), create()),
    ).rejects.toThrowError(code("plan_jump_entry_unavailable"));
  });

  it("refuses a call inside its own chain", async () => {
    const dependencies = create();
    dependencies.invocations.findByTargetRun
      .mockResolvedValueOnce({ sourcePlanId: "tp", sourceRunId: "up" })
      .mockResolvedValue(null);

    await expect(
      findOrCreateCall(active, node(), dependencies),
    ).rejects.toThrowError(code("plan_jump_cycle"));
  });

  it("walks a chain up to its limit", async () => {
    const dependencies = create();
    dependencies.invocations.findByTargetRun.mockImplementation(() =>
      Promise.resolve({ sourcePlanId: "other", sourceRunId: "up" }),
    );

    await findOrCreateCall(active, node(), dependencies);

    expect(dependencies.invocations.findByTargetRun).toHaveBeenCalledTimes(64);
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
