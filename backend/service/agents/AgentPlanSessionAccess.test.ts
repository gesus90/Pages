import { describe, expect, it, vi } from "vitest";

import { TOOL_ENTRIES } from "@/definition/AgentTools/ToolCatalog";

import {
  AgentPlanSessionAccess,
  planSessionReach,
  planSessionScope,
  planSessionTools,
  planStepTools,
} from "./AgentPlanSessionAccess";

import type { AgentPlanSessionGrant } from "./AgentPlanSessionAccess";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

const grantOf = (
  overrides: Partial<AgentPlanSessionGrant> = {},
): AgentPlanSessionGrant => ({
  userId: "user",
  runId: "run",
  stepId: "step",
  instanceId: "instance",
  tickets: [stubOf({ id: "t" })],
  lifetimeMs: 1000,
  reach: "tickets",
  ...overrides,
});

describe("planSessionReach", () => {
  it("reaches tickets for non-ACP runners", () => {
    expect(planSessionReach("openai", stubOf({}))).toBe("tickets");
  });

  it("reads or writes everywhere for ACP runners by access mode", () => {
    expect(planSessionReach("codex_cli", stubOf({ access: "yolo" }))).toBe(
      "full",
    );
    expect(planSessionReach("codex_cli", stubOf({ access: "read_only" }))).toBe(
      "read",
    );
  });
});

describe("planSessionScope", () => {
  it("allows ticket operations, optionally status changes and swarm", () => {
    const base = planSessionScope(grantOf());
    expect(base.operations).toContain("ticket.read");
    expect(base.operations).not.toContain("ticket.setStatus");
    const full = planSessionScope(
      grantOf({ canSetStatus: true, swarm: "main", swarmMemory: true }),
    );
    expect(full.operations).toContain("ticket.setStatus");
    expect(full.operations.length).toBeGreaterThan(base.operations.length);
    expect(full).toMatchObject({ runId: "run", stepId: "step" });
  });

  it("gives other reaches only the swarm operations", () => {
    expect(planSessionScope(grantOf({ reach: "read" })).operations).toEqual([]);
    expect(
      planSessionScope(grantOf({ reach: "full", swarm: "worker" })).operations
        .length,
    ).toBeGreaterThan(0);
  });
});

describe("planSessionTools", () => {
  it("leaves other reaches to the credential", () => {
    expect(planSessionTools({ reach: "full" })).toBeNull();
  });

  it("lists the tools of a ticket reach", () => {
    const plain = planSessionTools({ reach: "tickets" }) ?? [];
    expect(plain).toContain("read_ticket");
    expect(plain).not.toContain("set_ticket_status");
    expect(planSessionTools({ reach: "tickets", canSetStatus: false })).toEqual(
      plain,
    );
    const rich =
      planSessionTools({
        reach: "tickets",
        canSetStatus: true,
        swarm: "main",
        swarmMemory: true,
      }) ?? [];
    expect(rich).toContain("set_ticket_status");
    expect(rich).toContain("swarm_assign");
  });
});

describe("planStepTools", () => {
  it("marks only contract tools to load up front", () => {
    const tools = planStepTools([
      ...TOOL_ENTRIES.map((entry) => entry.operation),
      "nothing",
    ]);
    expect(tools.length).toBeGreaterThan(0);
    const marked = tools.filter(
      (tool) => tool._meta?.["antigravity/alwaysLoad"] === true,
    );
    expect(marked.map((tool) => tool.name)).toContain("read_ticket");
    expect(marked.length).toBeLessThan(tools.length);
  });
});

describe("AgentPlanSessionAccess", () => {
  function accessOf(): {
    access: AgentPlanSessionAccess;
    credentials: Record<string, ReturnType<typeof vi.fn>>;
    grants: Record<string, ReturnType<typeof vi.fn>>;
  } {
    const credentials = {
      issue: vi.fn().mockResolvedValue({ token: "tok", expiresAt: 99 }),
      revoke: vi.fn().mockResolvedValue(2),
    };
    const grants = {
      open: vi.fn().mockResolvedValue("bearer"),
      revoke: vi.fn().mockResolvedValue(undefined),
    };
    return {
      access: new AgentPlanSessionAccess(
        credentials as never,
        { url: "http://pages" },
        grants as never,
      ),
      credentials,
      grants,
    };
  }

  it("issues nothing for a ticket reach without tickets", async () => {
    const { access, credentials } = accessOf();
    expect(await access.grant(grantOf({ tickets: [] }))).toBeNull();
    expect(credentials.issue).not.toHaveBeenCalled();
  });

  it("replaces the grant of a step with a margin on the lifetime", async () => {
    const { access, credentials, grants } = accessOf();
    expect(await access.grant(grantOf())).toEqual({
      url: "http://pages",
      token: "bearer",
      tools: planSessionTools({ reach: "tickets" }),
    });
    expect(grants.revoke).toHaveBeenCalledWith("run", "step");
    expect(credentials.issue).toHaveBeenCalledWith(
      "user",
      expect.anything(),
      1000 + 5 * 60_000,
    );
    expect(grants.open).toHaveBeenCalledWith({
      runId: "run",
      stepId: "step",
      instanceId: "instance",
      token: "tok",
      expiresAt: 99,
    });
  });

  it("keeps an unlimited lifetime unlimited", async () => {
    const { access, credentials, grants } = accessOf();
    await access.grant(grantOf({ lifetimeMs: 0, reach: "full", tickets: [] }));
    expect(credentials.issue).toHaveBeenCalledWith(
      "user",
      expect.anything(),
      0,
    );
    expect(grants.open).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: 0 }),
    );
  });

  it("revokes bridge grants and credentials", async () => {
    const { access } = accessOf();
    expect(await access.revoke("run", null)).toBe(2);
  });
});
