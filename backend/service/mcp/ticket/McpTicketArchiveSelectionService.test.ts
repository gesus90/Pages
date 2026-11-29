import { expect, it, vi } from "vitest";

import {
  WorkItemAccessDeniedError,
  WorkItemNotFoundError,
} from "@/backend/error/WorkItemErrors";

import { McpTicketArchiveSelectionService } from "./McpTicketArchiveSelectionService";

import type { Mock } from "vitest";
import type { McpTicketContext } from "./McpTicketContext";
import type { WorkItemDetail } from "@/definition/Task";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

/** A recorded call of a double. */
type Spy = Mock<(...args: unknown[]) => Promise<unknown>>;

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function detail(
  id: string,
  options: { done?: boolean; archived?: boolean; status?: string } = {},
): WorkItemDetail {
  return stub<WorkItemDetail>({
    id,
    key: id.toUpperCase(),
    title: `Title ${id}`,
    projectId: "p1",
    statusId: options.status ?? "s1",
    isDone: options.done ?? true,
    archivedAt: options.archived === true ? "2024-01-01" : null,
  });
}

interface Setup {
  readonly tickets: Record<string, WorkItemDetail | Error>;
  readonly children?: Record<string, WorkItemDetail[]>;
  readonly forbidden?: readonly string[];
  readonly archive?: (id: string) => Promise<number>;
}

interface Fixture {
  readonly context: McpTicketContext;
  readonly archive: Spy;
}

function fixture(setup: Setup): Fixture {
  const archive: Spy = vi.fn(async (...args: unknown[]) =>
    setup.archive === undefined ? 1 : setup.archive(String(args[1])),
  );
  const tasks = {
    describeDescendants: async (actor: unknown, id: string) => ({
      canArchive: !(setup.forbidden ?? []).includes(id),
    }),
    findAll: async (actor: unknown, options: { parentId: string }) =>
      (setup.children ?? {})[options.parentId] ?? [],
    archive,
  };
  const context = stub<McpTicketContext>({
    actor: { id: "actor" },
    ticket: async (reference: string) => {
      const found = setup.tickets[reference];
      if (found === undefined) throw new WorkItemNotFoundError();
      if (found instanceof Error) throw found;
      return found;
    },
    services: { tasks },
  });
  return { context, archive };
}

const service = new McpTicketArchiveSelectionService();

const mixed: Setup = {
  tickets: {
    ok: detail("ok"),
    open: detail("open"),
    done: detail("done", { archived: true }),
    nope: detail("nope"),
    hidden: new WorkItemAccessDeniedError(),
  },
  children: {
    ok: [detail("ok-kid")],
    open: [detail("open-kid", { done: false })],
  },
  forbidden: ["nope"],
};

it("previews the verdict of each requested ticket", async () => {
  const { context } = fixture(mixed);
  const preview = await service.preview(context, [
    "ok",
    "open",
    "done",
    "nope",
    "hidden",
    "missing",
  ]);
  expect(preview).toMatchObject({
    confirmationRequired: true,
    requested: 6,
    archivable: 1,
  });
  expect(preview.selectionToken).toMatch(/^[0-9a-f]{64}$/u);
  expect(preview.tickets.map((entry) => entry.verdict)).toEqual([
    "archivable",
    "unfinishedDescendants",
    "alreadyArchived",
    "forbidden",
    "forbidden",
    "notFound",
  ]);
  expect(preview.tickets[0]).toMatchObject({
    requested: "ok",
    ticket: { key: "OK", title: "Title ok" },
    affected: [{ key: "OK-KID" }],
    unfinished: [],
  });
  expect(preview.tickets[1]?.unfinished).toEqual([
    { key: "OPEN-KID", title: "Title open-kid" },
  ]);
  expect(preview.tickets[5]?.ticket).toBeNull();
});

it("rethrows an unexpected failure while reading", async () => {
  const { context } = fixture({ tickets: { bad: new Error("db down") } });
  await expect(service.preview(context, ["bad"])).rejects.toThrow("db down");
});

it("rejects a ticket named twice", async () => {
  const { context } = fixture(mixed);
  await expect(service.preview(context, ["ok", "ok"])).rejects.toMatchObject({
    code: "invalid_request",
  });
});

it("archives the confirmed selection and reports every outcome", async () => {
  const references = ["ok", "open", "done", "nope", "hidden", "missing"];
  const { context, archive } = fixture({ ...mixed, archive: async () => 2 });
  const { selectionToken } = await service.preview(context, references);
  const result = await service.archive(context, references, selectionToken);
  expect(archive).toHaveBeenCalledTimes(1);
  expect(archive).toHaveBeenCalledWith(context.actor, "ok", "include");
  expect(result).toMatchObject({
    requested: 6,
    succeeded: 1,
    skipped: 1,
    failed: 4,
    archived: 2,
  });
  expect(result.tickets.map((entry) => entry.error)).toEqual([
    undefined,
    "UNFINISHED_DESCENDANTS",
    undefined,
    "FORBIDDEN",
    "FORBIDDEN",
    "NOT_FOUND",
  ]);
  expect(result.tickets.map((entry) => entry.outcome)).toEqual([
    "archived",
    "failed",
    "skipped",
    "failed",
    "failed",
    "failed",
  ]);
});

it("skips a ticket an earlier one already took along", async () => {
  const { context } = fixture({ ...mixed, archive: async () => 0 });
  const { selectionToken } = await service.preview(context, ["ok"]);
  const result = await service.archive(context, ["ok"], selectionToken);
  expect(result.tickets[0]).toMatchObject({ outcome: "skipped", archived: 0 });
});

it("reports the error code of a failed archive", async () => {
  const failing = async (id: string): Promise<number> => {
    if (id === "ok") throw new WorkItemAccessDeniedError();
    throw new Error("db down");
  };
  const setup: Setup = {
    tickets: { ok: detail("ok"), two: detail("two") },
    archive: failing,
  };
  const { context } = fixture(setup);
  const { selectionToken } = await service.preview(context, ["ok", "two"]);
  const result = await service.archive(context, ["ok", "two"], selectionToken);
  expect(result.tickets.map((entry) => entry.error)).toEqual([
    "FORBIDDEN",
    "FAILED",
  ]);
});

it("rejects a token of another state", async () => {
  const { context } = fixture(mixed);
  const { selectionToken } = await service.preview(context, ["ok"]);
  await expect(
    service.archive(context, ["ok", "open"], selectionToken),
  ).rejects.toMatchObject({ code: "conflict" });
  const changed = fixture({
    ...mixed,
    tickets: { ...mixed.tickets, ok: detail("ok", { status: "s2" }) },
  });
  await expect(
    service.archive(changed.context, ["ok"], selectionToken),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("binds the token to the descendants and is independent of their order", async () => {
  const kids = [detail("b", { status: "x" }), detail("a")];
  const first = fixture({
    tickets: { root: detail("root") },
    children: { root: kids },
  });
  const second = fixture({
    tickets: { root: detail("root") },
    children: { root: [...kids].reverse() },
  });
  const left = await service.preview(first.context, ["root"]);
  const right = await service.preview(second.context, ["root"]);
  expect(left.selectionToken).toBe(right.selectionToken);
  const sortedTwo = await service.preview(
    fixture({
      tickets: { z: detail("z"), y: detail("y") },
    }).context,
    ["z", "y"],
  );
  expect(sortedTwo.requested).toBe(2);
});
