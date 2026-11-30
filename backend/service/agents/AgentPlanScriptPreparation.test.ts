import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  planScriptIssues,
  planScriptParameters,
} from "@/definition/AgentPlanScript";
import { canRunPlan } from "@/definition/AgentPlanTeam";

import { planBindings } from "./AgentPlanBindings";
import { localPlanScripts } from "./AgentPlanScriptApproval";
import { AgentPlanScriptPreparation } from "./AgentPlanScriptPreparation";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("@/definition/AgentPlanScript", () => ({
  planScriptIssues: vi.fn(),
  planScriptParameters: vi.fn(),
}));
vi.mock("@/definition/AgentPlanTeam", () => ({ canRunPlan: vi.fn() }));
vi.mock("./AgentPlanBindings", () => ({ planBindings: vi.fn() }));
vi.mock("./AgentPlanScriptApproval", () => ({ localPlanScripts: vi.fn() }));

const plan = {
  id: "plan",
  projectId: "project",
  workspaceId: "workspace",
  nodes: [
    { id: "ticket", type: "task", taskId: "task-1" },
    { id: "other", type: "agent" },
  ],
};
const workspace = { path: "/w", directoryIdentity: "dir", revision: 1 };
const interpreter = { id: "shell", path: "/bin/sh" };

function script(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    interpreterProfileId: "shell",
    inputs: [],
    bindings: {},
    ...overrides,
  });
}

function fixture(overrides: Record<string, unknown> = {}): {
  readonly preparation: AgentPlanScriptPreparation;
  readonly d: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
} {
  const d = {
    scripts: {
      executable: vi.fn().mockResolvedValue(interpreter),
      isStartable: vi.fn().mockResolvedValue(false),
    },
    workspaces: { resolve: vi.fn().mockResolvedValue(workspace) },
    access: { require: vi.fn().mockResolvedValue(plan) },
    authorization: {
      snapshot: vi
        .fn()
        .mockResolvedValue({ accounts: [{ userId: "user", isActive: true }] }),
    },
    tasks: { snapshot: vi.fn().mockResolvedValue("task") },
    ...overrides,
  };
  return { preparation: new AgentPlanScriptPreparation(d), d };
}

const platform = Object.getOwnPropertyDescriptor(process, "platform");

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(localPlanScripts).mockReturnValue([script()]);
  vi.mocked(planScriptIssues).mockReturnValue([]);
  vi.mocked(planScriptParameters).mockReturnValue([] as never);
  vi.mocked(planBindings).mockReturnValue({});
  vi.mocked(canRunPlan).mockReturnValue(true);
});

afterEach(() => {
  if (platform) Object.defineProperty(process, "platform", platform);
});

function code(value: string): unknown {
  return expect.objectContaining({ code: value });
}

describe("validate", () => {
  it("accepts a plan without scripts", async () => {
    vi.mocked(localPlanScripts).mockReturnValue([]);
    const { preparation, d } = fixture();
    await preparation.validate("user", plan as never);
    expect(d.access.require).not.toHaveBeenCalled();
  });

  it("checks every executable script", async () => {
    const { preparation, d } = fixture();
    await preparation.validate("user", plan as never);
    expect(d.scripts.executable).toHaveBeenCalledWith("shell");
  });

  it("refuses a Git closeout of an earlier version", async () => {
    const legacy = { ...plan, nodes: [{ type: "git_closeout" }] };
    await expect(
      fixture().preparation.validate("user", legacy as never),
    ).rejects.toThrow(code("plan_git_closeout_unsupported"));
  });

  it("refuses an invalid script", async () => {
    vi.mocked(planScriptIssues).mockReturnValue([{}] as never);
    await expect(
      fixture().preparation.validate("user", plan as never),
    ).rejects.toThrow(code("plan_script_invalid"));
  });
});

describe("authorization", () => {
  it("refuses an inactive or unknown executor", async () => {
    for (const accounts of [
      [{ userId: "user", isActive: false }],
      [{ userId: "other", isActive: true }],
    ]) {
      const { preparation } = fixture({
        authorization: { snapshot: vi.fn().mockResolvedValue({ accounts }) },
      });
      await expect(preparation.validate("user", plan as never)).rejects.toThrow(
        code("plan_access_denied"),
      );
    }
  });

  it("refuses a plan the executor cannot run", async () => {
    vi.mocked(canRunPlan).mockReturnValue(false);
    await expect(
      fixture().preparation.validate("user", plan as never),
    ).rejects.toThrow(code("plan_access_denied"));
  });

  it("refuses a plan that moved", async () => {
    for (const current of [
      { ...plan, projectId: "other" },
      { ...plan, workspaceId: "other" },
    ]) {
      const { preparation } = fixture({
        access: { require: vi.fn().mockResolvedValue(current) },
      });
      await expect(preparation.validate("user", plan as never)).rejects.toThrow(
        code("plan_context_changed"),
      );
    }
  });

  it("refuses a platform without Linux process control", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await expect(
      fixture().preparation.validate("user", plan as never),
    ).rejects.toThrow(code("plan_script_platform_unsupported"));
  });

  it("refuses a process without user identity functions", async () => {
    const getuid = process.getuid;
    Object.defineProperty(process, "getuid", { value: undefined });
    try {
      await expect(
        fixture().preparation.validate("user", plan as never),
      ).rejects.toThrow(code("plan_script_platform_unsupported"));
    } finally {
      Object.defineProperty(process, "getuid", { value: getuid });
    }
  });
});

describe("prepare", () => {
  it("has no snapshots without scripts", async () => {
    vi.mocked(localPlanScripts).mockReturnValue([]);
    await expect(
      fixture().preparation.prepare("user", plan as never, []),
    ).resolves.toEqual([]);
  });

  it("refuses a Git closeout and an invalid script", async () => {
    const legacy = { ...plan, nodes: [{ type: "git_closeout" }] };
    await expect(
      fixture().preparation.prepare("user", legacy as never, []),
    ).rejects.toThrow(code("plan_git_closeout_unsupported"));
    vi.mocked(planScriptIssues).mockReturnValue([{}] as never);
    await expect(
      fixture().preparation.prepare("user", plan as never, []),
    ).rejects.toThrow(code("plan_script_invalid"));
  });

  it("freezes interpreter, workspace, inputs and tickets", async () => {
    const step = script({
      inputs: [
        { name: "text" },
        { name: "file" },
        { name: "missing" },
        { name: "unbound" },
        { name: "result" },
        { name: "previous" },
      ],
      bindings: {
        text: { kind: "source", nodeId: "ticket" },
        file: { kind: "source", nodeId: "other" },
        missing: { kind: "source", nodeId: "gone" },
        result: { kind: "result" },
        previous: { kind: "previous" },
      },
    });
    vi.mocked(localPlanScripts).mockReturnValue([step]);
    vi.mocked(planBindings).mockReturnValue(
      cast<never>({
        text: { type: "text", text: "hello" },
        file: { type: "file" },
        missing: undefined,
      }),
    );
    const snapshots = await fixture().preparation.prepare(
      "user",
      plan as never,
      [],
    );
    expect(snapshots).toEqual([
      {
        step,
        interpreter,
        workspace,
        inputs: { text: "hello", file: "", missing: "", unbound: "" },
        taskIds: ["task-1"],
      },
    ]);
  });
});

describe("readTask", () => {
  it("reads the ticket with the rights of the executor", async () => {
    const { preparation, d } = fixture();
    await expect(
      preparation.readTask("user", plan as never, "task-1"),
    ).resolves.toBe("task");
    expect(d.tasks.snapshot).toHaveBeenCalledWith("user", "project", "task-1");
  });
});

describe("reauthorize", () => {
  const frozen = cast<never>({
    step: script(),
    interpreter,
    workspace,
    taskIds: ["task-1"],
  });

  it("accepts an unchanged context and rereads the tickets", async () => {
    const { preparation, d } = fixture();
    await preparation.reauthorize("user", plan as never, frozen);
    expect(d.tasks.snapshot).toHaveBeenCalledWith("user", "project", "task-1");
    expect(d.scripts.isStartable).not.toHaveBeenCalled();
  });

  it("refuses a script of a remote target", async () => {
    const remote = cast<never>({
      ...(frozen as object),
      step: script({ executionTarget: { kind: "remote" } }),
    });
    await expect(
      fixture().preparation.reauthorize("user", plan as never, remote),
    ).rejects.toThrow(code("plan_remote_unavailable"));
  });

  it("keeps a run on its managed runtime generation", async () => {
    const switched = vi.fn().mockResolvedValue({ id: "shell", path: "/new" });
    const { preparation, d } = fixture({
      scripts: {
        executable: switched,
        isStartable: vi.fn().mockResolvedValue(true),
      },
    });
    await preparation.reauthorize("user", plan as never, frozen);
    expect(d.scripts.isStartable).toHaveBeenCalledWith(interpreter);
  });

  it("refuses a switched interpreter without a start check", async () => {
    const { preparation } = fixture({
      scripts: {
        executable: vi.fn().mockResolvedValue({ id: "shell", path: "/new" }),
      },
    });
    await expect(
      preparation.reauthorize("user", plan as never, frozen),
    ).rejects.toThrow(code("plan_context_changed"));
  });

  it("refuses a changed interpreter or directory", async () => {
    const switched = {
      scripts: {
        executable: vi.fn().mockResolvedValue({ id: "shell", path: "/new" }),
        isStartable: vi.fn().mockResolvedValue(false),
      },
    };
    await expect(
      fixture(switched).preparation.reauthorize("user", plan as never, frozen),
    ).rejects.toThrow(code("plan_context_changed"));
    for (const change of [
      { path: "/other" },
      { directoryIdentity: "other" },
      { revision: 2 },
    ])
      await expect(
        fixture({
          workspaces: {
            resolve: vi.fn().mockResolvedValue({ ...workspace, ...change }),
          },
        }).preparation.reauthorize("user", plan as never, frozen),
      ).rejects.toThrow(code("plan_context_changed"));
  });
});
