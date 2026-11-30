import { describe, expect, it, vi } from "vitest";

import { createAgentAssetReaders } from "./AgentAssetReaders";

import type { TaskDatabase } from "@/backend/database/repositories/task/TaskDatabase";
import type { AgentAssetService } from "./AgentAssetService";
import type { User } from "@/definition/User";

const tickets = vi.hoisted(() => ({
  list: vi.fn(async () => ["listed"]),
  open: vi.fn(async () => "opened"),
  service: vi.fn(),
  context: vi.fn(() => ({ tasks: "tasks" })),
}));
const captured = vi.hoisted(() => ({
  options: undefined as undefined | { tickets: Record<string, unknown> },
}));

vi.mock("@/backend/service/task/TaskAttachmentService", () => ({
  TaskAttachmentService: class {
    public list = tickets.list;
    public open = tickets.open;
    public constructor(...parameters: unknown[]) {
      tickets.service(...parameters);
    }
  },
}));
vi.mock(
  "@/backend/database/repositories/task/WorkItemAttachmentRepository",
  () => ({
    WorkItemAttachmentRepository: class {},
  }),
);
vi.mock("@/backend/storage/TicketFileStore", () => ({
  TicketFileStore: class {},
}));
vi.mock("./AgentTaskAccess", () => ({
  createAgentTaskContext: tickets.context,
}));
vi.mock("./AgentTicketAssetService", () => ({
  AgentTicketAssetService: class {
    public constructor(options: { tickets: Record<string, unknown> }) {
      captured.options = options;
    }
  },
}));

describe("createAgentAssetReaders", () => {
  it("binds the ticket readers to the acting user on each call", async () => {
    const actor = { id: "user" } as unknown as User;
    createAgentAssetReaders({
      database: {} as unknown as TaskDatabase,
      directory: "/dir",
      wiki: { getSettings: vi.fn(), openAttachment: vi.fn() },
      assets: {} as unknown as AgentAssetService,
    });
    const readers = captured.options?.tickets as unknown as {
      list: (actor: User, id: string) => Promise<unknown>;
      open: (actor: User, id: string) => Promise<unknown>;
    };
    expect(await readers.list(actor, "t")).toEqual(["listed"]);
    expect(await readers.open(actor, "t")).toBe("opened");
    expect(tickets.context).toHaveBeenCalledWith(expect.anything(), actor);
    expect(tickets.list).toHaveBeenCalledWith(actor, "t");
  });
});
