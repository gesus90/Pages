import { describe, expect, it, vi } from "vitest";

import { fingerprintOperation } from "./AgentOperationRecorder";
import { AgentPlanManagement } from "./AgentPlanManagement";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { StoredAgentOperation } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type { AgentPlanCloneReceipt } from "@/definition/AgentPlanClone";
import type { AgentPlanCloneInput } from "./AgentPlanClone";

type Dependencies = ConstructorParameters<typeof AgentPlanManagement>[0];

const USER = "user";
const cloneInput: AgentPlanCloneInput = { expectedRevision: 3, name: "Copy" };
const receipt: AgentPlanCloneReceipt = {
  planId: "copy",
  revision: 1,
  sourcePlanId: "source",
  sourceRevision: 3,
  workspaceId: "workspace",
  adjustments: [
    { code: "name_suffixed" },
    { code: "reference_cleared", nodeId: "node" },
  ],
};

interface Fixture {
  readonly management: AgentPlanManagement;
  readonly stored: Map<string, StoredAgentOperation>;
  readonly transaction: DatabaseTransaction;
  readonly save: ReturnType<typeof vi.fn<Dependencies["plans"]["save"]>>;
  readonly clone: ReturnType<typeof vi.fn<Dependencies["plans"]["clone"]>>;
  readonly remove: ReturnType<typeof vi.fn<Dependencies["plans"]["remove"]>>;
  readonly keep: ReturnType<typeof vi.fn<Dependencies["plans"]["keep"]>>;
}

/** An in-memory operation key table behind one fake transaction per call. */
function fixture(
  overrides: {
    readonly save?: Dependencies["plans"]["save"];
    readonly clone?: Dependencies["plans"]["clone"];
  } = {},
): Fixture {
  const stored = new Map<string, StoredAgentOperation>();
  const transaction: DatabaseTransaction = {
    query: async (...call) => {
      const found = stored.get(String(call[1]?.operation_id));
      return found
        ? [[found.fingerprint, found.operation, found.resultJson]]
        : [];
    },
    execute: async (...call) => {
      const parameters = call[1];
      stored.set(String(parameters?.operation_id), {
        fingerprint: String(parameters?.fingerprint),
        operation: String(parameters?.operation),
        resultJson: String(parameters?.result_json),
      });
    },
  };
  const save = vi.fn<Dependencies["plans"]["save"]>(
    overrides.save ??
      (async (...call) => {
        await call[3]?.(transaction, "plan");
        return "plan";
      }),
  );
  const clone = vi.fn<Dependencies["plans"]["clone"]>(
    overrides.clone ??
      (async (...call) => {
        await call[3]?.(transaction, "copy", receipt);
        return "copy";
      }),
  );
  const remove = vi.fn<Dependencies["plans"]["remove"]>(async (...call) => {
    await call[2]?.journal(transaction);
  });
  const keep = vi.fn<Dependencies["plans"]["keep"]>(async (...call) => {
    await call[2].journal?.(transaction);
    return true;
  });
  return {
    management: new AgentPlanManagement({
      database: { transaction: (work) => work(transaction) },
      plans: { save, clone, remove, keep },
    }),
    stored,
    transaction,
    save,
    clone,
    remove,
    keep,
  };
}

describe("create", () => {
  it("saves an empty plan of the workspace without an execution target", async () => {
    const { management, save, stored } = fixture();
    expect(
      await management.create(
        USER,
        { name: "Plan", workspaceId: "workspace" },
        "key",
      ),
    ).toBe("plan");
    expect(save.mock.calls[0]?.slice(0, 2)).toEqual([USER, null]);
    expect(save.mock.calls[0]?.[2]).toMatchObject({
      name: "Plan",
      workspaceId: "workspace",
      projectId: undefined,
    });
    expect(save.mock.calls[0]?.[2]).not.toHaveProperty("executionTarget");
    expect(stored.get("key")?.resultJson).toBe('{"planId":"plan"}');
  });

  it("keeps a remote execution target and drops a local one", async () => {
    const remote = fixture();
    await remote.management.create(
      USER,
      {
        name: "Plan",
        workspaceId: "workspace",
        executionTarget: { kind: "remote", workspaceId: "remote" },
      },
      "remote",
    );
    expect(remote.save.mock.calls[0]?.[2]).toMatchObject({
      executionTarget: { kind: "remote", workspaceId: "remote" },
    });
    const local = fixture();
    await local.management.create(
      USER,
      {
        name: "Plan",
        workspaceId: "workspace",
        executionTarget: { kind: "local" },
      },
      "local",
    );
    expect(local.save.mock.calls[0]?.[2]).not.toHaveProperty("executionTarget");
  });
});

describe("create with repeated requests", () => {
  it("returns the first plan for a repeated request without saving again", async () => {
    const { management, save } = fixture();
    const input = { name: "Plan", workspaceId: "workspace" };
    await management.create(USER, input, "key");
    expect(await management.create(USER, input, "key")).toBe("plan");
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("refuses a key that was used for another request", async () => {
    const { management } = fixture();
    await management.create(USER, { name: "Plan", workspaceId: "w" }, "key");
    await expect(
      management.create(USER, { name: "Other", workspaceId: "w" }, "key"),
    ).rejects.toMatchObject({ code: "plan_invalid" });
  });

  it("refuses a key of another kind of operation", async () => {
    const { management } = fixture();
    await management.create(USER, { name: "Plan", workspaceId: "w" }, "key");
    await expect(
      management.clone(USER, "source", cloneInput, "key"),
    ).rejects.toMatchObject({ code: "clone_request_invalid" });
  });

  it("returns the result of a concurrent call that committed first", async () => {
    const input = { name: "Plan", workspaceId: "w" };
    const request = {
      operation: "page.plans.create",
      operationId: "key",
      ...input,
    };
    const { management, stored, transaction } = fixture({
      save: async (...call) => {
        stored.set("key", {
          operation: request.operation,
          fingerprint: fingerprintOperation(request),
          resultJson: '{"planId":"winner"}',
        });
        await call[3]?.(transaction, "plan");
        return "plan";
      },
    });
    expect(await management.create(USER, input, "key")).toBe("winner");
  });

  it("returns the committed result after a failure that lost the answer", async () => {
    const input = { name: "Plan", workspaceId: "w" };
    const request = {
      operation: "page.plans.create",
      operationId: "key",
      ...input,
    };
    const { management, stored } = fixture({
      save: async () => {
        stored.set("key", {
          operation: request.operation,
          fingerprint: fingerprintOperation(request),
          resultJson: '{"planId":"committed"}',
        });
        throw new Error("connection lost");
      },
    });
    expect(await management.create(USER, input, "key")).toBe("committed");
  });

  it("rethrows a failure when nothing was committed", async () => {
    const { management } = fixture({
      save: async () => {
        throw new Error("invalid plan");
      },
    });
    await expect(
      management.create(USER, { name: "Plan", workspaceId: "w" }, "key"),
    ).rejects.toThrow("invalid plan");
  });

  it("refuses a stored result without a plan identifier", async () => {
    const input = { name: "Plan", workspaceId: "w" };
    const request = {
      operation: "page.plans.create",
      operationId: "key",
      ...input,
    };
    const { management, stored } = fixture();
    stored.set("key", {
      operation: request.operation,
      fingerprint: fingerprintOperation(request),
      resultJson: "{}",
    });
    await expect(management.create(USER, input, "key")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

describe("clone", () => {
  it("copies the plan with the key once", async () => {
    const { management, clone, stored } = fixture();
    expect(await management.clone(USER, "source", cloneInput, "key")).toBe(
      "copy",
    );
    expect(await management.clone(USER, "source", cloneInput, "key")).toBe(
      "copy",
    );
    expect(clone).toHaveBeenCalledTimes(1);
    expect(clone.mock.calls[0]?.slice(0, 3)).toEqual([
      USER,
      "source",
      cloneInput,
    ]);
    expect(stored.get("key")?.resultJson).toBe(JSON.stringify(receipt));
  });
});

describe("cloneReceipt", () => {
  it("returns the stored adjustment receipt", async () => {
    const { management } = fixture();
    expect(
      await management.cloneReceipt(USER, "source", cloneInput, "key"),
    ).toEqual(receipt);
  });

  it("fails when the copy left no stored result", async () => {
    const { management } = fixture({ clone: async () => "copy" });
    await expect(
      management.cloneReceipt(USER, "source", cloneInput, "key"),
    ).rejects.toMatchObject({ code: "clone_failed" });
  });
});

describe("remove and keep", () => {
  const input = { revision: 4, requestKey: "key" };

  it("deletes the plan at the seen revision once", async () => {
    const { management, remove, stored } = fixture();
    await management.remove(USER, "plan", input);
    await management.remove(USER, "plan", input);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]?.[2]?.revision).toBe(4);
    expect(stored.get("key")?.resultJson).toBe('{"planId":"plan"}');
  });

  it("rethrows a failure of the deletion when nothing was committed", async () => {
    const { management, remove } = fixture();
    remove.mockRejectedValue(new Error("plan is running"));
    await expect(management.remove(USER, "plan", input)).rejects.toThrow(
      "plan is running",
    );
  });

  it("keeps the plan at the seen revision once", async () => {
    const { management, keep } = fixture();
    await management.keep(USER, "plan", input);
    await management.keep(USER, "plan", input);
    expect(keep).toHaveBeenCalledTimes(1);
    expect(keep.mock.calls[0]?.[2].revision).toBe(4);
  });
});
