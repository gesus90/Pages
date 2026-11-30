import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanTemplateService } from "./AgentPlanTemplateService";

const allPlanSteps = vi.hoisted(() => vi.fn());
const mapPlanSteps = vi.hoisted(() => vi.fn());
const isPlanTemplateNode = vi.hoisted(() => vi.fn());
const requireCredentialFreeText = vi.hoisted(() => vi.fn());

vi.mock("node:crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("@/backend/agents/AgentPlanTemplateInput", () => ({
  readPlanTemplateName: (name: string) => name.trim(),
}));
vi.mock("@/backend/security/AgentTextSafety", () => ({
  requireCredentialFreeText,
}));
vi.mock("@/definition/AgentPlanConfiguration", () => ({
  copyPlanConfiguration: (agent: { id: string }) => ({ copyOf: agent.id }),
}));
vi.mock("@/definition/AgentPlanGroup", () => ({
  allPlanSteps,
  mapPlanSteps,
}));
vi.mock("@/definition/AgentPlanNodeTemplate", () => ({
  instantiatePlanTemplate: (node: object) => ({ ...node, copied: true }),
  isPlanTemplateNode,
  planTemplateNode: (node: object) => node,
}));

const node = { id: "n", type: "agent", agentId: "a1" };
const context = { planId: "plan", workspaceId: "ws" };

interface Fixture {
  readonly service: AgentPlanTemplateService;
  readonly templates: Record<string, ReturnType<typeof vi.fn>>;
  readonly plans: Record<string, ReturnType<typeof vi.fn>>;
}

function build(): Fixture {
  const templates = {
    list: vi.fn(() => Promise.resolve(["listed"])),
    create: vi.fn((input: object) => Promise.resolve(input)),
    find: vi.fn<() => Promise<object | null>>(() => Promise.resolve({ node })),
    update: vi.fn(() => Promise.resolve("updated")),
    remove: vi.fn(() => Promise.resolve()),
  };
  const plans = {
    team: vi.fn(() =>
      Promise.resolve({
        projectId: "project",
        departmentId: "department",
        departmentIds: ["department"],
      }),
    ),
    view: vi.fn(() => Promise.resolve({ canEdit: true })),
    agents: vi.fn(() => Promise.resolve([{ id: "a1" }])),
    checkNodes: vi.fn(() => Promise.resolve()),
  };
  return {
    service: new AgentPlanTemplateService({
      templates: templates as never,
      plans: plans as never,
    }),
    templates,
    plans,
  };
}

beforeEach(() => {
  allPlanSteps.mockReset().mockReturnValue([{ agentId: "a1" }]);
  mapPlanSteps
    .mockReset()
    .mockImplementation(
      (plan: { nodes: object[] }, map: (step: object) => object) => ({
        nodes: [map(plan.nodes[0])],
      }),
    );
  isPlanTemplateNode.mockReset().mockReturnValue(true);
  requireCredentialFreeText.mockReset();
});

describe("AgentPlanTemplateService list", () => {
  it("lists the templates of the scope, also without a workspace", async () => {
    const { service, templates, plans } = build();
    await expect(service.list("u")).resolves.toEqual(["listed"]);
    expect(plans.team).toHaveBeenCalledWith("u", null);
    expect(templates.list).toHaveBeenCalledWith({
      ownerId: "u",
      projectId: "project",
      departmentIds: ["department"],
    });
    await service.list("u", "ws");
    expect(plans.team).toHaveBeenLastCalledWith("u", "ws");
  });
});

describe("AgentPlanTemplateService save", () => {
  it("stores a shared template with the pinned configuration", async () => {
    const { service, templates, plans } = build();
    const journal = vi.fn();
    const stored = (await service.save(
      "u",
      context,
      { name: " Name ", node: node as never },
      journal,
    )) as unknown as { name: string; node: object; team: object };
    expect(stored.name).toBe("Name");
    expect(stored.node).toMatchObject({ configuration: { copyOf: "a1" } });
    expect(stored.team).toEqual({
      projectId: "project",
      departmentId: "department",
    });
    expect(templates.create.mock.calls[0][1]).toBe(journal);
    expect(plans.checkNodes).toHaveBeenCalled();
    expect(requireCredentialFreeText).toHaveBeenCalled();
  });

  it.each([
    [{ projectId: null, departmentId: "d" }],
    [{ projectId: "p", departmentId: null }],
  ])("stores a personal template for the team %j", async (team) => {
    const { service, plans } = build();
    const solo: object = { ...team, departmentIds: [] };
    plans.team.mockResolvedValue(solo);
    const stored = (await service.save(
      "u",
      { planId: null, workspaceId: "ws" },
      { name: "n", node: node as never },
    )) as unknown as { team: unknown };
    expect(stored.team).toBeNull();
    expect(plans.view).not.toHaveBeenCalled();
  });

  it("refuses without the right to edit", async () => {
    const { service, plans } = build();
    plans.view.mockResolvedValue({ canEdit: false });
    await expect(
      service.save("u", context, { name: "n", node: node as never }),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });

  it("keeps an own configuration and refuses a missing agent", async () => {
    const { service, plans } = build();
    allPlanSteps.mockReturnValue([{ configuration: {}, agentId: "zzz" }]);
    mapPlanSteps.mockImplementation(
      (plan: { nodes: object[] }, map: (step: object) => object) => ({
        nodes: [map({ ...plan.nodes[0], configuration: { own: true } })],
      }),
    );
    const stored = (await service.save("u", context, {
      name: "n",
      node: node as never,
    })) as unknown as { node: { configuration: object } };
    expect(stored.node.configuration).toEqual({ own: true });
    allPlanSteps.mockReturnValue([{ agentId: "zzz" }]);
    await expect(
      service.save("u", context, { name: "n", node: node as never }),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
    expect(plans.agents).toHaveBeenCalled();
  });

  it("keeps a node whose agent is no longer listed", async () => {
    const { service, plans } = build();
    plans.agents.mockResolvedValue([] as never);
    allPlanSteps.mockReturnValue([{ configuration: {} }]);
    mapPlanSteps.mockImplementation(
      (plan: { nodes: object[] }, map: (step: object) => object) => ({
        nodes: [map(plan.nodes[0])],
      }),
    );
    const stored = (await service.save("u", context, {
      name: "n",
      node: node as never,
    })) as unknown as { node: object };
    expect(stored.node).not.toHaveProperty("configuration");
  });

  it("refuses a pinned node that is no template node", async () => {
    const { service } = build();
    isPlanTemplateNode.mockReturnValue(false);
    await expect(
      service.save("u", context, { name: "n", node: node as never }),
    ).rejects.toMatchObject({ code: "template_invalid" });
    isPlanTemplateNode.mockReturnValue(true);
    mapPlanSteps.mockReturnValue({ nodes: [{ type: "other" }] });
    await expect(
      service.save("u", context, { name: "n", node: node as never }),
    ).rejects.toMatchObject({ code: "template_invalid" });
    mapPlanSteps.mockReturnValue({ nodes: [] });
    await expect(
      service.save("u", context, { name: "n", node: node as never }),
    ).rejects.toMatchObject({ code: "template_invalid" });
  });
});

describe("AgentPlanTemplateService insert", () => {
  it("returns an independent copy after the checks", async () => {
    const { service, plans } = build();
    await expect(service.insert("u", context, "t")).resolves.toMatchObject({
      copied: true,
    });
    expect(plans.checkNodes).toHaveBeenCalled();
  });

  it("refuses a missing template, a read-only plan and a missing agent", async () => {
    const { service, templates, plans } = build();
    templates.find.mockResolvedValueOnce(null);
    await expect(service.insert("u", context, "t")).rejects.toMatchObject({
      code: "template_not_found",
    });
    plans.view.mockResolvedValueOnce({ canEdit: false });
    await expect(service.insert("u", context, "t")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    allPlanSteps.mockReturnValue([{ agentId: "missing" }]);
    await expect(service.insert("u", context, "t")).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });
});

describe("AgentPlanTemplateService update", () => {
  it("renames and replaces the node", async () => {
    const { service, templates } = build();
    const journal = vi.fn();
    await expect(
      service.update(
        "u",
        { workspaceId: "ws", templateId: "t" },
        { name: " New ", source: { context, node: node as never } },
        journal as never,
      ),
    ).resolves.toBe("updated");
    expect(templates.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t", ownerId: "u", name: "New" }),
      journal,
    );
  });

  it("keeps name and node when none is given", async () => {
    const { service, templates } = build();
    await service.update(
      "u",
      { workspaceId: "ws", templateId: "t" },
      { name: null, source: null },
    );
    expect(templates.update).toHaveBeenCalledWith(
      { id: "t", ownerId: "u", name: null, node: null },
      undefined,
    );
  });

  it("refuses a template the person does not see", async () => {
    const { service, templates } = build();
    templates.find.mockResolvedValue(null);
    await expect(
      service.update(
        "u",
        { workspaceId: "ws", templateId: "t" },
        { name: null, source: null },
      ),
    ).rejects.toMatchObject({ code: "template_not_found" });
  });
});

describe("AgentPlanTemplateService remove", () => {
  it("deletes a visible template and refuses an invisible one", async () => {
    const { service, templates } = build();
    const journal = vi.fn();
    await service.remove(
      "u",
      { workspaceId: "ws", templateId: "t" },
      journal as never,
    );
    expect(templates.remove).toHaveBeenCalledWith(
      { id: "t", ownerId: "u" },
      journal,
    );
    templates.find.mockResolvedValue(null);
    await expect(
      service.remove("u", { workspaceId: "ws", templateId: "t" }),
    ).rejects.toMatchObject({ code: "template_not_found" });
  });
});
