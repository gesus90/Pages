import { describe, expect, it, vi } from "vitest";

import { AgentOperationRouter } from "./AgentOperationRouter";

import type { AgentOperationDependencies } from "./AgentOperationRouter";
import type { AgentIdentity } from "@/definition/McpAuthorization";

const identity: AgentIdentity = {
  userId: "user-1",
  isAdmin: false,
  permissions: [],
};

const answer = { apiVersion: "1", result: { marker: true } };

function handler(): ReturnType<typeof vi.fn> {
  return vi.fn(async () => answer);
}

function planningServices(): {
  readonly planning: object;
  readonly calls: Readonly<Record<string, ReturnType<typeof vi.fn>>>;
} {
  const calls = {
    readTicket: handler(),
    readMilestones: handler(),
    readDescriptionRange: handler(),
    ticketApply: handler(),
    milestoneApply: handler(),
    checklistRead: handler(),
    checklistSet: handler(),
    checklistSetItems: handler(),
    linksApply: handler(),
    linksRead: handler(),
    search: handler(),
    tree: handler(),
    targets: handler(),
  };
  const planning = {
    reads: {
      readTicket: calls.readTicket,
      readMilestones: calls.readMilestones,
      readDescriptionRange: calls.readDescriptionRange,
    },
    tickets: { apply: calls.ticketApply },
    milestones: { apply: calls.milestoneApply },
    checklists: {
      read: calls.checklistRead,
      set: calls.checklistSet,
      setItems: calls.checklistSetItems,
    },
    links: { apply: calls.linksApply, read: calls.linksRead },
    search: { search: calls.search },
    tree: { read: calls.tree },
    targets: { search: calls.targets },
  };
  return { planning, calls };
}

function build(extra: object = {}): AgentOperationRouter {
  return new AgentOperationRouter({
    projects: {},
    wiki: { anchors: {} },
    users: { getById: async () => null },
    ...extra,
  } as unknown as AgentOperationDependencies);
}

function call(
  router: AgentOperationRouter,
  operation: string,
  verify?: () => Promise<AgentIdentity>,
): ReturnType<AgentOperationRouter["handle"]> {
  return router.handle(identity, { operation, parameters: { p: 1 } }, verify);
}

const invalid = { code: "INVALID_REQUEST" };
const verify = async (): Promise<AgentIdentity> => identity;

describe("AgentOperationRouter planning operations", () => {
  it.each([
    ["ticket.read", "readTicket"],
    ["milestones.read", "readMilestones"],
    ["ticket.description.readRange", "readDescriptionRange"],
    ["ticket.checklist.read", "checklistRead"],
    ["ticket.checklist.setItem", "checklistSet"],
    ["ticket.checklist.setItems", "checklistSetItems"],
    ["tickets.link.add", "linksApply"],
    ["tickets.search", "search"],
    ["tickets.tree.read", "tree"],
    ["tickets.links.read", "linksRead"],
    ["assignment.targets.search", "targets"],
    ["ticket.create", "ticketApply"],
    ["milestone.create", "milestoneApply"],
  ])("dispatches %s", async (operation, target) => {
    const { planning, calls } = planningServices();
    await expect(call(build({ planning }), operation)).resolves.toBe(answer);
    expect(calls[target]).toHaveBeenCalledTimes(1);
  });

  it.each([
    "ticket.read",
    "ticket.description.readRange",
    "ticket.checklist.read",
    "tickets.search",
    "ticket.create",
  ])("refuses %s without planning services", async (operation) => {
    await expect(call(build(), operation)).rejects.toMatchObject(invalid);
  });
});

describe("AgentOperationRouter other operations", () => {
  it("lets the first additional service that answers win", async () => {
    const plans = { handle: handler() };
    const files = { handle: vi.fn(async () => null) };
    await expect(call(build({ plans, files }), "plans.list")).resolves.toBe(
      answer,
    );
    expect(files.handle).toHaveBeenCalledWith(identity, "plans.list", {
      p: 1,
    });
  });

  it("dispatches comment operations", async () => {
    const comments = { read: handler(), apply: handler() };
    await call(build({ comments }), "wiki.comments.read");
    await call(build({ comments }), "wiki.comment.add");
    expect(comments.read).toHaveBeenCalledTimes(1);
    expect(comments.apply).toHaveBeenCalledTimes(1);
    await expect(call(build(), "wiki.comment.add")).rejects.toMatchObject(
      invalid,
    );
  });

  it("dispatches structured imports and demands a verifier for applying", async () => {
    const structured = { plan: handler(), apply: handler() };
    await call(build({ structured }), "import.structured.plan");
    await call(build({ structured }), "import.structured.apply", verify);
    expect(structured.plan).toHaveBeenCalledTimes(1);
    expect(structured.apply).toHaveBeenCalledTimes(1);
    await expect(
      call(build({ structured }), "import.structured.apply"),
    ).rejects.toMatchObject(invalid);
    await expect(call(build(), "import.structured.plan")).rejects.toMatchObject(
      invalid,
    );
  });

  it("applies and updates wiki imports only with their service and a verifier", async () => {
    const imports = { apply: handler() };
    const importUpdates = { update: handler() };
    const router = build({ imports, importUpdates });
    await call(router, "wiki.import.apply", verify);
    await call(router, "wiki.import.update", verify);
    expect(imports.apply).toHaveBeenCalledTimes(1);
    expect(importUpdates.update).toHaveBeenCalledTimes(1);
    for (const operation of ["wiki.import.apply", "wiki.import.update"]) {
      await expect(call(router, operation)).rejects.toMatchObject(invalid);
      await expect(call(build(), operation, verify)).rejects.toMatchObject(
        invalid,
      );
    }
  });

  it("creates pages through the writes and changes them through the fields", async () => {
    const writes = { create: handler() };
    const fields = { apply: handler() };
    await call(build({ writes }), "wiki.page.create");
    expect(writes.create).toHaveBeenCalledTimes(1);
    await call(build({ fields }), "wiki.page.move");
    expect(fields.apply).toHaveBeenCalledTimes(1);
    await expect(call(build(), "wiki.page.move")).rejects.toMatchObject(
      invalid,
    );
  });
});
