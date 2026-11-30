import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { StoredOperationFound } from "./AgentOperationRecorder";
import { readPlanTemplateCommand } from "./AgentPlanCommandInput";
import { AgentPlanTemplateCommands } from "./AgentPlanTemplateCommands";

import type * as Recorder from "./AgentOperationRecorder";
import type { AgentPlanTemplateCommandRequest } from "./AgentPlanCommandInput";

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

const find = vi.fn();
const store = vi.fn();

vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = find;
    },
  }),
);
vi.mock("./AgentOperationRecorder", async (importOriginal) => ({
  ...(await importOriginal<typeof Recorder>()),
  fingerprintOperation: () => "fingerprint",
  OperationRecorder: class {
    public store = store;
  },
}));
vi.mock("./AgentPlanCommandInput", () => ({
  readPlanTemplateCommand: vi.fn(),
}));

const templates = { list: vi.fn(), remove: vi.fn(), update: vi.fn() };
const plans = { view: vi.fn() };
const database = {
  transaction: vi.fn((work: (transaction: object) => unknown) => work({})),
};

function commands(): AgentPlanTemplateCommands {
  return new AgentPlanTemplateCommands(
    cast<never>({
      database,
      plans,
      templates,
    }),
  );
}

function request(
  overrides: Partial<AgentPlanTemplateCommandRequest> = {},
): AgentPlanTemplateCommandRequest {
  return {
    operation: "plans.templates.update",
    operationId: "op",
    workspaceId: "w",
    templateId: "t",
    name: "Name",
    source: null,
    ...overrides,
  };
}

function stored(operation = "plans.templates.update"): object {
  return { operation, fingerprint: "fingerprint" };
}

function use(value: AgentPlanTemplateCommandRequest): void {
  vi.mocked(readPlanTemplateCommand).mockReturnValue(value);
}

beforeEach(() => {
  vi.clearAllMocks();
  find.mockResolvedValue(null);
});

describe("write replay", () => {
  it("answers a repeated delete", async () => {
    use(request({ operation: "plans.templates.delete" }));
    find.mockResolvedValue(stored("plans.templates.delete"));
    await expect(
      commands().write("u", "plans.templates.delete", {}),
    ).resolves.toEqual({
      action: "plans.templates.delete",
      templateId: "t",
      deleted: true,
    });
  });

  it("answers a repeated update after a fresh read", async () => {
    use(request());
    find.mockResolvedValue(stored());
    templates.list.mockResolvedValue([{ id: "x" }, { id: "t" }]);
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).resolves.toEqual({
      action: "plans.templates.update",
      templateId: "t",
      template: { id: "t" },
    });
  });

  it("reports a template that is gone", async () => {
    use(request());
    find.mockResolvedValue(stored());
    templates.list.mockResolvedValue([]);
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it.each([
    [
      "operation",
      { operation: "plans.templates.delete", fingerprint: "fingerprint" },
    ],
    [
      "fingerprint",
      { operation: "plans.templates.update", fingerprint: "other" },
    ],
  ])("conflicts on a reused ID with another %s", async (label, value) => {
    use(request());
    find.mockResolvedValue(value);
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });
});

describe("write apply", () => {
  it("deletes a template and records the result", async () => {
    use(request({ operation: "plans.templates.delete" }));
    templates.remove.mockImplementation(
      async (userId, target, record: (transaction: object) => Promise<void>) =>
        record({}),
    );
    await expect(
      commands().write("u", "plans.templates.delete", {}),
    ).resolves.toEqual({
      action: "plans.templates.delete",
      templateId: "t",
      deleted: true,
    });
    expect(templates.remove.mock.calls[0][1]).toEqual({
      workspaceId: "w",
      templateId: "t",
    });
    expect(store).toHaveBeenCalledWith(
      {},
      { action: "plans.templates.delete", templateId: "t", deleted: true },
    );
  });

  it("renames a template without a source", async () => {
    use(request());
    templates.update.mockImplementation(
      async (userId, target, change, record: (transaction: object) => void) => {
        record({});
        return { id: "t", name: "Name" };
      },
    );
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).resolves.toMatchObject({ template: { id: "t" } });
    expect(templates.update.mock.calls[0][2]).toEqual({
      name: "Name",
      source: null,
    });
    expect(store).toHaveBeenCalled();
  });

  it("replaces the node from a plan node or a nested step", async () => {
    use(request({ source: { planId: "p", nodeId: "n" } }));
    templates.update.mockResolvedValue({ id: "t" });
    plans.view.mockResolvedValue({
      id: "p",
      workspaceId: "w",
      nodes: [{ id: "n", type: "agent" }],
    });
    await commands().write("u", "plans.templates.update", {});
    expect(templates.update.mock.calls[0][2].source).toEqual({
      context: { planId: "p", workspaceId: "w" },
      node: { id: "n", type: "agent" },
    });
  });

  it("finds a nested step of a group", async () => {
    use(request({ source: { planId: "p", nodeId: "inner" } }));
    templates.update.mockResolvedValue({ id: "t" });
    plans.view.mockResolvedValue({
      id: "p",
      workspaceId: "w",
      nodes: [
        { id: "group", type: "group", steps: [{ id: "inner", type: "agent" }] },
      ],
    });
    await commands().write("u", "plans.templates.update", {});
    expect(templates.update.mock.calls[0][2].source.node).toMatchObject({
      id: "inner",
    });
  });

  it.each([
    ["is missing", []],
    ["is no template node", [{ id: "n", type: "start" }]],
  ])("refuses a source node that %s", async (label, nodes) => {
    use(request({ source: { planId: "p", nodeId: "n" } }));
    plans.view.mockResolvedValue({ id: "p", workspaceId: "w", nodes });
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("write failures", () => {
  it("turns a taken name into a conflict and rethrows other errors", async () => {
    use(request());
    templates.update.mockRejectedValueOnce(
      new AgentError("template_name_taken"),
    );
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    templates.update.mockRejectedValueOnce(
      new AgentError("plan_access_denied"),
    );
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
    templates.update.mockRejectedValueOnce(new Error("boom"));
    await expect(
      commands().write("u", "plans.templates.update", {}),
    ).rejects.toThrow("boom");
  });

  it("answers from the stored operation of a concurrent call", async () => {
    use(request({ operation: "plans.templates.delete" }));
    templates.remove.mockRejectedValue(
      new StoredOperationFound(stored("plans.templates.delete") as never),
    );
    await expect(
      commands().write("u", "plans.templates.delete", {}),
    ).resolves.toMatchObject({ deleted: true });
  });

  it("looks up a completed operation after another failure", async () => {
    use(request({ operation: "plans.templates.delete" }));
    templates.remove.mockRejectedValue(new Error("lost"));
    find
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(stored("plans.templates.delete"));
    await expect(
      commands().write("u", "plans.templates.delete", {}),
    ).resolves.toMatchObject({ deleted: true });
  });
});
