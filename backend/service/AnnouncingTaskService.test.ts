import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";

import { AnnouncingTaskService } from "./AnnouncingTaskService";
import { TaskService } from "./TaskService";

import type { TaskEventSink } from "./AnnouncingTaskService";
import type { PagesEvent } from "@/backend/service/events/PagesEventPublisher";
import { ROLE } from "@/definition/Role";
import type { User } from "@/definition/User";

type AnnounceOptions = { readonly opensAtFirstWrite?: boolean } | undefined;

interface Announced {
  readonly events: readonly PagesEvent[];
  readonly options: AnnounceOptions;
}

interface Harness {
  readonly service: AnnouncingTaskService;
  readonly announced: Announced[];
  readonly findAll: MockInstance;
  readonly findChecklistItemById: MockInstance;
}

const actor: User = {
  displayName: "A",
  id: "actor",
  isActive: true,
  mustChangePassword: false,
  role: ROLE.EMPLOYEE,
  username: "a",
};

function stand<Type>(members: object): Type {
  return members as Type;
}

function spyBase(name: string): MockInstance {
  return vi.spyOn(
    TaskService.prototype as unknown as Record<string, () => unknown>,
    name,
  );
}

function createHarness(): Harness {
  const announced: Announced[] = [];
  const sink: TaskEventSink = {
    publish: vi.fn(),
    announce: async (work, events, options) => {
      const result = await work();
      announced.push({ events: events(result), options });
      return result;
    },
  };
  const findAll = vi.fn();
  const findChecklistItemById = vi.fn();
  const service = new AnnouncingTaskService(
    {
      taskRepository: stand({ findAll, findChecklistItemById }),
      projectService: stand({}),
      permissionService: stand({}),
    },
    sink,
  );

  return {
    service,
    announced,
    findAll,
    findChecklistItemById,
  };
}

const OPENS = { opensAtFirstWrite: true };

function stub(name: string, value: unknown): MockInstance {
  const spy = spyBase(name);
  spy.mockResolvedValue(value);
  return spy;
}

afterEach(() => {
  vi.restoreAllMocks();
});

const ticketCases: ReadonlyArray<{
  readonly name: string;
  readonly base: string;
  readonly result: unknown;
  readonly call: (service: AnnouncingTaskService) => Promise<unknown>;
}> = [
  {
    name: "update",
    base: "update",
    result: { id: "t" },
    call: (s) => s.update(actor, "t", stand({})),
  },
  {
    name: "updateDescription",
    base: "updateDescription",
    result: { id: "t" },
    call: (s) => s.updateDescription(actor, "t", stand({})),
  },
  {
    name: "changeParent",
    base: "changeParent",
    result: { id: "t" },
    call: (s) => s.changeParent(actor, "t", null),
  },
  {
    name: "updateTitle",
    base: "updateTitle",
    result: { id: "t" },
    call: (s) => s.updateTitle(actor, "t", stand({})),
  },
  {
    name: "updateStatus",
    base: "updateStatus",
    result: { id: "t" },
    call: (s) => s.updateStatus(actor, "t", stand({})),
  },
  {
    name: "updateParent",
    base: "updateParent",
    result: { id: "t" },
    call: (s) => s.updateParent(actor, "t", stand({})),
  },
  {
    name: "setDepartments",
    base: "setDepartments",
    result: undefined,
    call: (s) => s.setDepartments(actor, "t", ["d"], ["e"]),
  },
  {
    name: "moveToProject",
    base: "moveToProject",
    result: { id: "t" },
    call: (s) => s.moveToProject(actor, "t", "p"),
  },
  {
    name: "assignLabel",
    base: "assignLabel",
    result: undefined,
    call: (s) => s.assignLabel(actor, "t", "l"),
  },
  {
    name: "unassignLabel",
    base: "unassignLabel",
    result: undefined,
    call: (s) => s.unassignLabel(actor, "t", "l"),
  },
  {
    name: "addChecklistItem",
    base: "addChecklistItem",
    result: { id: "c" },
    call: (s) => s.addChecklistItem(actor, "t", "title"),
  },
  {
    name: "addLink",
    base: "addLink",
    result: [],
    call: (s) => s.addLink(actor, "t", "K-1", "relates_to"),
  },
  {
    name: "removeLink",
    base: "removeLink",
    result: [],
    call: (s) => s.removeLink(actor, "t", "link"),
  },
];

describe("AnnouncingTaskService ticket calls", () => {
  it.each(ticketCases)(
    "$name announces ticket.updated for the ticket",
    async ({ base, result, call }) => {
      const { service, announced } = createHarness();
      const spy = stub(base, result);

      await expect(call(service)).resolves.toBe(result);

      expect(spy).toHaveBeenCalledOnce();
      expect(announced).toEqual([
        { events: [{ id: "t", type: "ticket.updated" }], options: OPENS },
      ]);
    },
  );

  it("create announces ticket.created with the new id", async () => {
    const { service, announced } = createHarness();
    stub("create", { id: "new" });

    await service.create(actor, stand({}));

    expect(announced).toEqual([
      { events: [{ id: "new", type: "ticket.created" }], options: OPENS },
    ]);
  });

  it("setChecklistItemDone announces the ticket of the item", async () => {
    const { service, announced } = createHarness();
    const spy = stub("setChecklistItemDone", { workItemId: "w" });

    await service.setChecklistItemDone(actor, "c", true);

    expect(spy).toHaveBeenCalledWith(actor, "c", true, undefined);
    expect(announced).toEqual([
      { events: [{ id: "w", type: "ticket.updated" }], options: OPENS },
    ]);
  });
});

describe("AnnouncingTaskService moves and deletions", () => {
  it.each([
    ["status", "s2", "ticket.updated"],
    ["order", "s1", "ticket.changed"],
  ])("moving a card changes the %s", async (label, after, type) => {
    const { service, announced } = createHarness();
    vi.spyOn(TaskService.prototype, "getById").mockResolvedValue(
      stand({
        statusId: "s1",
      }),
    );
    stub("updateStatusAndOrder", { statusId: after });

    const result = await service.updateStatusAndOrder(actor, "t", after, 1);

    expect(result).toEqual({ statusId: after });
    expect(announced).toEqual([
      { events: [{ id: "t", type }], options: undefined },
    ]);
  });

  it.each([
    ["include", [], []],
    ["keep", [{ id: "c1" }, { id: "c2" }], ["c1", "c2"]],
  ] as const)(
    "deletePermanently with %s announces the deletion",
    async (handling, children, changed) => {
      const { service, announced, findAll } = createHarness();
      vi.spyOn(TaskService.prototype, "getById").mockResolvedValue(
        stand({
          projectId: "p",
          departmentIds: ["d"],
        }),
      );
      findAll.mockResolvedValue(children);
      const spy = stub("deletePermanently", undefined);

      await service.deletePermanently(actor, "t", handling);

      expect(spy).toHaveBeenCalledWith(actor, "t", handling);
      expect(findAll).toHaveBeenCalledTimes(children.length ? 1 : 0);
      expect(announced).toEqual([
        {
          events: [
            {
              id: "t",
              type: "ticket.deleted",
              audience: { projectId: "p", departmentIds: ["d"] },
            },
            ...changed.map((id) => ({ id, type: "ticket.changed" })),
          ],
          options: undefined,
        },
      ]);
    },
  );

  it("deletePermanently defaults to including children", async () => {
    const { service, findAll } = createHarness();
    vi.spyOn(TaskService.prototype, "getById").mockResolvedValue(stand({}));
    const spy = stub("deletePermanently", undefined);

    await service.deletePermanently(actor, "t");

    expect(spy).toHaveBeenCalledWith(actor, "t", "include");
    expect(findAll).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an existing item",
      { workItemId: "w" },
      [{ id: "w", type: "ticket.changed" }],
    ],
    ["a missing item", null, []],
  ])("deleteChecklistItem announces for %s", async (label, item, events) => {
    const { service, announced, findChecklistItemById } = createHarness();
    findChecklistItemById.mockResolvedValue(item);
    const spy = stub("deleteChecklistItem", undefined);

    await service.deleteChecklistItem(actor, "c", undefined);

    expect(findChecklistItemById).toHaveBeenCalledWith("c");
    expect(spy).toHaveBeenCalledOnce();
    expect(announced).toEqual([{ events, options: undefined }]);
  });
});

describe("AnnouncingTaskService milestone calls", () => {
  it("createMilestone announces milestone.created", async () => {
    const { service, announced } = createHarness();
    stub("createMilestone", { id: "m" });

    await service.createMilestone(actor, stand({}));

    expect(announced).toEqual([
      { events: [{ id: "m", type: "milestone.created" }], options: OPENS },
    ]);
  });

  const milestoneCases: ReadonlyArray<{
    readonly base: string;
    readonly call: (service: AnnouncingTaskService) => Promise<unknown>;
  }> = [
    {
      base: "updateMilestone",
      call: (s) => s.updateMilestone(actor, "m", stand({})),
    },
    {
      base: "updateMilestoneField",
      call: (s) => s.updateMilestoneField(actor, "m", stand({})),
    },
    {
      base: "linkInitiativeToMilestone",
      call: (s) => s.linkInitiativeToMilestone(actor, "m", "i"),
    },
    {
      base: "unlinkInitiativeFromMilestone",
      call: (s) => s.unlinkInitiativeFromMilestone(actor, "m", "i"),
    },
  ];

  it.each(milestoneCases)(
    "$base announces milestone.updated",
    async ({ base, call }) => {
      const { service, announced } = createHarness();
      stub(base, { ok: true });

      await call(service);

      expect(announced).toEqual([
        { events: [{ id: "m", type: "milestone.updated" }], options: OPENS },
      ]);
    },
  );

  it("addDependency announces the source milestone", async () => {
    const { service, announced } = createHarness();
    stub("addDependency", { sourceId: "src" });

    await service.addDependency(actor, stand({}));

    expect(announced).toEqual([
      { events: [{ id: "src", type: "milestone.updated" }], options: OPENS },
    ]);
  });

  it.each([
    [
      "a known dependency",
      "dep",
      [{ id: "dep", sourceId: "src" }],
      [{ id: "src", type: "milestone.updated" }],
    ],
    ["an unknown dependency", "gone", [{ id: "dep", sourceId: "src" }], []],
  ])(
    "removeDependency announces for %s",
    async (label, id, dependencies, events) => {
      const { service, announced } = createHarness();
      const find = stub("findDependencies", dependencies);
      const remove = stub("removeDependency", undefined);

      await service.removeDependency(actor, "p", id);

      expect(find).toHaveBeenCalledWith(actor, ["p"]);
      expect(remove).toHaveBeenCalledWith(actor, "p", id);
      expect(announced).toEqual([{ events, options: undefined }]);
    },
  );

  it("archiveMilestone announces milestone.changed", async () => {
    const { service, announced } = createHarness();
    stub("archiveMilestone", undefined);

    await service.archiveMilestone(actor, "m");

    expect(announced).toEqual([
      { events: [{ id: "m", type: "milestone.changed" }], options: OPENS },
    ]);
  });
});

describe("AnnouncingTaskService lifecycle calls", () => {
  const impact = { ticketIds: ["a", "b"], parentId: "p", changedCount: 3 };
  const changed = [
    { id: "a", type: "ticket.changed" },
    { id: "b", type: "ticket.changed" },
    { id: "p", type: "ticket.changed" },
  ];

  it("archive returns the count and announces every ticket and the parent", async () => {
    const { service, announced } = createHarness();
    const spy = stub("archiveWithImpact", impact);

    await expect(service.archive(actor, "t")).resolves.toBe(3);

    expect(spy).toHaveBeenCalledWith(actor, "t", "include");
    expect(announced).toEqual([{ events: changed, options: OPENS }]);
  });

  it("restore announces the tickets without a parent", async () => {
    const { service, announced } = createHarness();
    stub("restoreWithImpact", { ticketIds: ["a"], parentId: null });

    await service.restore(actor, "t");

    expect(announced).toEqual([
      { events: [{ id: "a", type: "ticket.changed" }], options: OPENS },
    ]);
  });
});
