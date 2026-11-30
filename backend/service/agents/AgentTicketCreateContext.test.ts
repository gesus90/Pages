import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  resolveAgentTicketCreate,
  takeStatedTicketCreate,
} from "./AgentTicketCreateContext";
import { readAgentDirectory } from "./AgentDirectoryService";

import type { ResolvedTicketCreate } from "./AgentTicketCreateContext";
import type { AgentTicketCreateInput } from "@/definition/AgentTickets";
import type { WorkItemDetail } from "@/definition/Task";
import type { AgentTaskContext } from "./AgentTaskAccess";

vi.mock("./AgentDirectoryService", () => ({ readAgentDirectory: vi.fn() }));

const directoryMock = vi.mocked(readAgentDirectory);
const departmentChoices = vi.fn();
const findEligibleAssignees = vi.fn();
const context = {
  actor: { id: "me" },
  tasks: { departmentChoices, findEligibleAssignees },
} as unknown as AgentTaskContext;

function input(values: Record<string, unknown> = {}): AgentTicketCreateInput {
  return {
    projectId: "p",
    milestoneId: null,
    ...values,
  } as unknown as AgentTicketCreateInput;
}

function parent(values: Record<string, unknown> = {}): WorkItemDetail {
  return {
    projectId: "pp",
    milestoneId: "pm",
    departmentIds: ["d1", "d2"],
    ...values,
  } as unknown as WorkItemDetail;
}

beforeEach(() => {
  vi.resetAllMocks();
  directoryMock.mockResolvedValue({
    departments: [{ id: "d1" }],
    people: [{ id: "u1" }],
    groups: [{ id: "g1" }],
  } as unknown as never);
  findEligibleAssignees.mockResolvedValue([]);
  departmentChoices.mockResolvedValue({ available: [{ id: "d1" }] });
});

describe("takeStatedTicketCreate", () => {
  it("takes the call as stated", () => {
    expect(takeStatedTicketCreate(input({ milestoneId: "m" }))).toEqual({
      projectId: "p",
      milestoneId: "m",
      departmentIds: [],
      assigneeId: null,
      assigneeGroupId: null,
    });
  });

  it("requires a project", () => {
    expect(() => takeStatedTicketCreate(input({ projectId: null }))).toThrow(
      AgentOperationError,
    );
  });
});

describe("resolveAgentTicketCreate", () => {
  it("requires a project from call or parent", async () => {
    await expect(
      resolveAgentTicketCreate(context, input({ projectId: undefined }), null),
    ).rejects.toThrow(AgentOperationError);
  });

  it("inherits project, milestone and selectable departments", async () => {
    findEligibleAssignees.mockResolvedValue([{ id: "me" }]);

    await expect(
      resolveAgentTicketCreate(
        context,
        input({ projectId: undefined, milestoneId: undefined }),
        parent(),
      ),
    ).resolves.toEqual({
      projectId: "pp",
      milestoneId: "pm",
      departmentIds: ["d1"],
      assigneeId: "me",
      assigneeGroupId: null,
    });
  });

  it("has no departments without a parent or without inherited ones", async () => {
    const stated = input({ departmentIds: undefined });

    expect(
      (await resolveAgentTicketCreate(context, stated, null)).departmentIds,
    ).toEqual([]);
    expect(
      (
        await resolveAgentTicketCreate(
          context,
          stated,
          parent({ departmentIds: [] }),
        )
      ).departmentIds,
    ).toEqual([]);
    expect(
      (
        await resolveAgentTicketCreate(
          context,
          stated,
          parent({ milestoneId: null }),
        )
      ).milestoneId,
    ).toBeNull();
  });

  it("accepts stated departments and rejects invisible ones", async () => {
    const single = await resolveAgentTicketCreate(
      context,
      input({ departmentId: "d1" }),
      null,
    );
    const list = await resolveAgentTicketCreate(
      context,
      input({ departmentIds: ["d1"] }),
      null,
    );

    expect(single.departmentIds).toEqual(["d1"]);
    expect(list.departmentIds).toEqual(["d1"]);
    await expect(
      resolveAgentTicketCreate(context, input({ departmentIds: ["x"] }), null),
    ).rejects.toThrow(AgentOperationError);
  });

  it("assigns by the stated target", async () => {
    const assign = (assignee: unknown): Promise<ResolvedTicketCreate> =>
      resolveAgentTicketCreate(context, input({ assignee }), null);

    await expect(
      assign({ targetType: "none", targetId: null }),
    ).resolves.toMatchObject({ assigneeId: null });
    await expect(
      assign({ targetType: "person", targetId: null }),
    ).resolves.toMatchObject({ assigneeId: null });
    await expect(
      assign({ targetType: "person", targetId: "u1" }),
    ).resolves.toMatchObject({ assigneeId: "u1", assigneeGroupId: null });
    await expect(
      assign({ targetType: "group", targetId: "g1" }),
    ).resolves.toMatchObject({ assigneeId: null, assigneeGroupId: "g1" });
    await expect(
      assign({ targetType: "person", targetId: "g1" }),
    ).rejects.toThrow(AgentOperationError);
    await expect(
      assign({ targetType: "group", targetId: "u1" }),
    ).rejects.toThrow(AgentOperationError);
  });

  it("leaves the ticket unassigned when the account is not eligible", async () => {
    await expect(
      resolveAgentTicketCreate(context, input({ assignee: null }), null),
    ).resolves.toMatchObject({ assigneeId: null, assigneeGroupId: null });
  });
});
