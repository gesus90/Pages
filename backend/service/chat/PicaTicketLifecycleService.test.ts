import { expect, it, vi } from "vitest";

import { PicaTicketLifecycleService } from "./PicaTicketLifecycleService";

import type { McpTicketDependencies } from "@/backend/service/mcp/ticket/McpTicketContext";

const mocks = vi.hoisted(() => ({
  archive: vi.fn(async () => "archived"),
  restore: vi.fn(async () => "restored"),
  preview: vi.fn(async () => "previewed"),
  archiveSelection: vi.fn(async () => "selection-archived"),
}));

vi.mock("@/backend/service/mcp/ticket/McpTicketContext", () => ({
  McpTicketContext: class {
    public readonly actor: unknown;
    public readonly services: unknown;

    public constructor(actor: unknown, services: unknown) {
      this.actor = actor;
      this.services = services;
    }
  },
}));
vi.mock("@/backend/service/mcp/ticket/McpTicketLifecycleService", () => ({
  McpTicketLifecycleService: class {
    public archive = mocks.archive;
    public restore = mocks.restore;
  },
}));
vi.mock(
  "@/backend/service/mcp/ticket/McpTicketArchiveSelectionService",
  () => ({
    McpTicketArchiveSelectionService: class {
      public preview = mocks.preview;
      public archive = mocks.archiveSelection;
    },
  }),
);

const TOKEN = "a".repeat(64);

function serviceOf(
  actor: unknown = { isActive: true },
): PicaTicketLifecycleService {
  return new PicaTicketLifecycleService({
    users: { getById: vi.fn(async () => actor) },
  } as unknown as McpTicketDependencies);
}

it("ignores other operations", async () => {
  await expect(
    serviceOf().handle("u", "ticket.create", {}),
  ).resolves.toBeNull();
});

it("restores a ticket without the operation id", async () => {
  await expect(
    serviceOf().handle("u", "ticket.restore", {
      ticketId: "t",
      operationId: "o",
    }),
  ).resolves.toEqual({ result: "restored" });
  expect(mocks.restore).toHaveBeenCalledWith(expect.anything(), "t");
});

it("archives a ticket with and without confirmation", async () => {
  await serviceOf().handle("u", "ticket.archive", {
    ticketId: "t",
    children: "keep",
    confirmed: true,
  });
  expect(mocks.archive).toHaveBeenLastCalledWith(expect.anything(), "t", {
    children: "keep",
    confirmed: true,
  });

  await serviceOf().handle("u", "ticket.archive", { ticketId: "t" });
  expect(mocks.archive).toHaveBeenLastCalledWith(expect.anything(), "t", {
    children: undefined,
  });
});

it("previews and archives a selection", async () => {
  await expect(
    serviceOf().handle("u", "ticket.archiveSelection", { ticketIds: ["a"] }),
  ).resolves.toEqual({ result: "previewed" });
  await expect(
    serviceOf().handle("u", "ticket.archiveSelection", {
      ticketIds: ["a"],
      confirmed: true,
      selectionToken: TOKEN,
    }),
  ).resolves.toEqual({ result: "selection-archived" });
  expect(mocks.archiveSelection).toHaveBeenCalledWith(
    expect.anything(),
    ["a"],
    TOKEN,
  );
});

it("refuses a confirmed selection without token and malformed input", async () => {
  const service = serviceOf();

  await expect(
    service.handle("u", "ticket.archiveSelection", {
      ticketIds: ["a"],
      confirmed: true,
    }),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(
    service.handle("u", "ticket.archiveSelection", {}),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(service.handle("u", "ticket.archive", {})).rejects.toMatchObject(
    { code: "INVALID_REQUEST" },
  );
  await expect(service.handle("u", "ticket.restore", {})).rejects.toMatchObject(
    { code: "INVALID_REQUEST" },
  );
});

it("refuses a missing, inactive or password-bound acting account", async () => {
  const input = { ticketId: "t" };

  for (const actor of [
    null,
    { isActive: false },
    { isActive: true, mustChangePassword: true },
  ])
    await expect(
      serviceOf(actor).handle("u", "ticket.restore", input),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
