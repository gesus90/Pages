import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { McpPlanNotationService } from "./McpPlanNotationService";
import type * as Module1 from "@/definition/AgentPlanAutoLayout";

const controls = vi.hoisted(() => ({
  overflow: undefined as { containerId: string | null } | undefined,
  layoutFault: false,
}));

vi.mock("@/definition/AgentPlanAutoLayout", async (importOriginal) => {
  const original = await importOriginal<typeof Module1>();
  return {
    ...original,
    layoutPlan: (...input: Parameters<typeof original.layoutPlan>) => {
      if (controls.layoutFault) throw new TypeError("layout fault");
      if (controls.overflow)
        throw new original.PlanLayoutOverflowError(
          controls.overflow.containerId,
        );
      return original.layoutPlan(...input);
    },
  };
});

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

const ACTOR = double({ id: "u1" });
const NOTATION = `digraph "Plan A" { workspace=Main; s [type=start]; e [type=end]; s -> e }`;

interface Stored {
  id: string;
  revision: number;
  canEdit: boolean;
  [key: string]: unknown;
}

const BASE_PLAN: Stored = {
  id: "p1",
  revision: 1,
  canEdit: true,
  name: "Old",
  workspaceId: "ws1",
  usage: "private",
  projectId: "pr1",
  globals: {},
  nodes: [],
  edges: [],
  projectName: "Project",
  github: null,
};

interface Fixture {
  service: McpPlanNotationService;
  save: ReturnType<typeof vi.fn>;
  view: ReturnType<typeof vi.fn>;
  sources: ReturnType<typeof vi.fn>;
  setStored(next: Partial<Stored> | null): void;
}

function fixture(
  options: {
    saveFailure?: unknown;
    viewFailure?: unknown;
    sourcesFailure?: unknown;
  } = {},
): Fixture {
  let stored: Stored | null = null;
  const view = vi.fn(async () => {
    if (options.viewFailure !== undefined) throw options.viewFailure;
    if (stored === null) throw new AgentError("plan_access_denied");
    return stored;
  });
  const save = vi.fn(async (user: string, id: string | null, plan: object) => {
    if (options.saveFailure !== undefined) throw options.saveFailure;
    stored = {
      ...stored,
      ...plan,
      id: id ?? "p1",
      revision: (stored?.revision ?? 0) + 1,
      canEdit: true,
      projectName: "Project",
      github: null,
    };
    return stored.id;
  });
  const sources = vi.fn(async () => {
    if (options.sourcesFailure !== undefined) throw options.sourcesFailure;
    return { agents: [], tasks: [] };
  });
  const service = new McpPlanNotationService({
    plans: double({
      view,
      save,
      sources,
      workspaces: async () => [
        { id: "ws1", name: "Main", kind: "local", projectId: "pr1" },
      ],
    }),
    wiki: double({ navigation: async () => ({ nodes: [] }) }),
  });
  return {
    service,
    save,
    view,
    sources,
    setStored(next) {
      stored = next === null ? null : { ...BASE_PLAN, ...next };
    },
  };
}

describe("create and read", () => {
  it("creates a plan from a notation and reads it back", async () => {
    const { service, save } = fixture();
    const created = await service.create(ACTOR, NOTATION);
    expect(created).toMatchObject({ planId: "p1", revision: 1 });
    expect(created.notation).toContain("Plan A");
    expect(save).toHaveBeenCalledWith("u1", null, expect.any(Object));
    await expect(service.read(ACTOR, "p1")).resolves.toEqual(created);
  });

  it("refuses a notation with findings", async () => {
    const { service, save } = fixture();
    await expect(service.create(ACTOR, "nonsense")).rejects.toMatchObject({
      code: "notation_invalid",
      detail: { issues: [{ code: "syntax" }] },
    });
    await expect(
      service.create(ACTOR, `digraph { workspace=Main; x [type=bogus] }`),
    ).rejects.toMatchObject({ code: "notation_invalid" });
    expect(save).not.toHaveBeenCalled();
  });

  it("answers a hidden plan like a missing one and passes faults on", async () => {
    await expect(fixture().service.read(ACTOR, "p1")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      fixture({ viewFailure: new TypeError("down") }).service.read(ACTOR, "p1"),
    ).rejects.toThrow("down");
  });
});

describe("check", () => {
  it("checks without a plan", async () => {
    const result = await fixture().service.check(ACTOR, { notation: NOTATION });
    expect(result).toMatchObject({ ok: true, issues: [], preview: null });
  });

  it("previews against a stored plan", async () => {
    const { service, setStored } = fixture();
    setStored({});
    const result = await service.check(ACTOR, {
      notation: NOTATION,
      planId: "p1",
    });
    expect(result.ok).toBe(true);
    expect(result.preview).not.toBeNull();
  });

  it("reports findings without a preview", async () => {
    const { service, setStored } = fixture();
    setStored({});
    const result = await service.check(ACTOR, {
      notation: "nonsense",
      planId: "p1",
    });
    expect(result).toMatchObject({ ok: false, preview: null });
    const unplaced = await service.check(ACTOR, { notation: "x" });
    expect(unplaced.ok).toBe(false);
  });

  it("keeps a plan with findings in the preview", async () => {
    const { service, setStored } = fixture();
    setStored({});
    const result = await service.check(ACTOR, {
      notation: `digraph { x [type=bogus]; s [type=start] }`,
      planId: "p1",
    });
    expect(result.ok).toBe(false);
    expect(result.preview).not.toBeNull();
  });
});

describe("replace", () => {
  it("saves at the expected revision and answers with the preview", async () => {
    const { service, setStored, save } = fixture();
    setStored({ sharing: { isGlobal: false, targets: [], operator: "or" } });
    const result = await service.replace(ACTOR, "p1", {
      notation: NOTATION,
      expectedRevision: 1,
    });
    expect(result).toMatchObject({ planId: "p1", revision: 2 });
    expect(result.preview).toBeDefined();
    expect(save).toHaveBeenCalledWith(
      "u1",
      "p1",
      expect.objectContaining({ revision: 1 }),
    );
  });

  it("refuses without the right to change and on a stale revision", async () => {
    const { service, setStored } = fixture();
    setStored({ canEdit: false });
    await expect(
      service.replace(ACTOR, "p1", { notation: NOTATION, expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    setStored({ revision: 5 });
    await expect(
      service.replace(ACTOR, "p1", { notation: NOTATION, expectedRevision: 1 }),
    ).rejects.toMatchObject({
      code: "conflict",
      detail: { currentRevision: 5 },
    });
  });

  it("refuses a notation with findings", async () => {
    const { service, setStored } = fixture();
    setStored({});
    await expect(
      service.replace(ACTOR, "p1", {
        notation: "nonsense",
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "notation_invalid" });
  });
});

describe("layout", () => {
  it("lays a plan out anew in both directions", async () => {
    const { service, setStored, save } = fixture();
    setStored({
      sharing: { isGlobal: false, targets: [], operator: "or" },
      executionTarget: { kind: "local" },
    });
    await expect(
      service.layout(ACTOR, "p1", { expectedRevision: 1, rankdir: "LR" }),
    ).resolves.toMatchObject({ planId: "p1" });
    expect(save).toHaveBeenCalledTimes(1);
    setStored({ revision: 2 });
    await expect(
      service.layout(ACTOR, "p1", { expectedRevision: 2 }),
    ).resolves.toMatchObject({ planId: "p1" });
  });

  it("answers an overflow as a finding", async () => {
    const { service, setStored } = fixture();
    setStored({});
    controls.overflow = { containerId: "g" };
    await expect(
      service.layout(ACTOR, "p1", { expectedRevision: 1 }),
    ).rejects.toMatchObject({
      code: "notation_invalid",
      detail: { issues: [{ code: "plan_invalid", nodeId: "g" }] },
    });
    controls.overflow = undefined;
    controls.layoutFault = true;
    await expect(
      service.layout(ACTOR, "p1", { expectedRevision: 1 }),
    ).rejects.toThrow("layout fault");
    controls.layoutFault = false;
  });

  it("refuses a workspace that can no longer be used", async () => {
    const denied = fixture({
      sourcesFailure: new AgentError("plan_access_denied"),
    });
    denied.setStored({});
    await expect(
      denied.service.layout(ACTOR, "p1", { expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const broken = fixture({ sourcesFailure: new TypeError("down") });
    broken.setStored({});
    await expect(
      broken.service.layout(ACTOR, "p1", { expectedRevision: 1 }),
    ).rejects.toThrow("down");
  });
});

describe("save failures", () => {
  async function failing(
    error: unknown,
    planId: string | null,
  ): Promise<unknown> {
    const { service, setStored } = fixture({ saveFailure: error });
    setStored({});
    try {
      if (planId === null) await service.create(ACTOR, NOTATION);
      else
        await service.replace(ACTOR, planId, {
          notation: NOTATION,
          expectedRevision: 1,
        });
    } catch (caught: unknown) {
      return caught;
    }
    return null;
  }

  it("turns the refusals of the plan service into interface codes", async () => {
    expect(await failing(new AgentError("plan_conflict"), "p1")).toMatchObject({
      code: "conflict",
      detail: { currentRevision: 1 },
    });
    expect(
      await failing(new AgentError("plan_access_denied"), "p1"),
    ).toMatchObject({
      code: "forbidden",
    });
    expect(
      await failing(new AgentError("plan_pause_required"), "p1"),
    ).toMatchObject({
      code: "plan_running",
    });
  });

  it("places validation issues at their nodes", async () => {
    const error = new AgentPlanValidationError([
      { nodeId: "s", port: null, reason: "name" },
      { nodeId: null, port: null, reason: "name" },
      { nodeId: "ghost", port: null, reason: "name" },
    ] as never);
    expect(await failing(error, null)).toMatchObject({
      code: "notation_invalid",
      detail: {
        issues: [
          { nodeId: "s", line: 1, column: 36 },
          { nodeId: null, line: 1, column: 1 },
          { nodeId: "ghost", line: 1, column: 1 },
        ],
      },
    });
  });

  it("answers other refusals as an invalid plan", async () => {
    for (const error of [
      new AgentError("plan_conflict"),
      new z.ZodError([]),
      new AgentOperationError("INVALID_REQUEST"),
      new AgentExecutionError("plan_invalid" as never),
    ])
      expect(await failing(error, null)).toMatchObject({
        code: "notation_invalid",
        detail: { issues: [{ code: "plan_invalid" }] },
      });
  });

  it("places the issues of a layout save at the plan", async () => {
    const { service, setStored } = fixture({
      saveFailure: new AgentPlanValidationError([
        { nodeId: "s", port: null, reason: "name" },
      ] as never),
    });
    setStored({});
    await expect(
      service.layout(ACTOR, "p1", { expectedRevision: 1 }),
    ).rejects.toMatchObject({
      detail: { issues: [{ nodeId: "s", line: 1, column: 1 }] },
    });
  });

  it("lets faults through", async () => {
    const fault = new TypeError("down");
    expect(await failing(fault, null)).toBe(fault);
  });
});
