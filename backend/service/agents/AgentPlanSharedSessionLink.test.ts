import { describe, expect, it, vi } from "vitest";

import { eventSessionLink } from "./branching/AgentPlanEventSession";
import { planSessionLink } from "./loop/AgentPlanLoopSession";
import { planSharedSessionLink } from "./AgentPlanSharedSessionLink";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("./branching/AgentPlanEventSession", () => ({
  eventSessionLink: vi.fn(() => ({ id: "event" })),
}));
vi.mock("./loop/AgentPlanLoopSession", () => ({
  planSessionLink: vi.fn(() => ({ loop: "loop" })),
}));

function prepared(provider: string): never {
  return double({ input: { agent: { connection: { provider } } } });
}

function setup(): {
  readonly groups: { readonly link: ReturnType<typeof vi.fn> };
  readonly input: { readonly groups: never; readonly key: string };
} {
  const groups = { link: vi.fn(() => "shared") };
  return { groups, input: { groups: groups as never, key: "k" } };
}

describe("planSharedSessionLink", () => {
  it("links nothing for a provider without ACP", () => {
    const { input } = setup();
    expect(planSharedSessionLink(double({}), prepared("api"), input)).toEqual(
      {},
    );
  });

  it("links an event session for an event node", () => {
    const { input } = setup();
    const node = double({ receivesEvents: true });
    expect(planSharedSessionLink(node, prepared("codex_cli"), input)).toEqual({
      event: { id: "event" },
    });
    expect(eventSessionLink).toHaveBeenCalledWith(input.groups, node, {
      key: "k",
      adapter: "codex_cli",
      resume: undefined,
    });
  });

  it("links a group session and delegates to the loop link", () => {
    const { groups, input } = setup();
    const node = double({
      receivesEvents: false,
      sessionGroup: "g",
      step: { step: { id: "s" } },
    });
    const resume = double({ sessionId: "x" });
    expect(
      planSharedSessionLink(node, prepared("codex_cli"), { ...input, resume }),
    ).toEqual({ loop: "loop" });
    expect(groups.link).toHaveBeenCalledWith(
      "k",
      { groupId: "g", stepId: "s", adapter: "codex_cli" },
      resume,
    );
    expect(planSessionLink).toHaveBeenCalledWith(node, "shared");
  });

  it("passes no group link without a session group", () => {
    const { groups, input } = setup();
    const node = double({ receivesEvents: false, sessionGroup: undefined });
    planSharedSessionLink(node, prepared("codex_cli"), input);
    expect(groups.link).not.toHaveBeenCalled();
    expect(planSessionLink).toHaveBeenCalledWith(node, null);
  });
});
