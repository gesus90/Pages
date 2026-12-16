import { describe, expect, it, vi } from "vitest";

import { McpPlanApi } from "./McpPlanApi";
import { McpPlanError } from "./McpPlanError";

import type { AgentIdentity } from "@/definition/McpAuthorization";

const identity: AgentIdentity = {
  userId: "owner",
  isAdmin: false,
  permissions: [],
};

const control = {
  planId: "plan-1",
  canDelete: true,
  blockers: { delete: null },
};

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

interface Fixture {
  api: McpPlanApi;
  handle: ReturnType<typeof vi.fn>;
}

function fixture(
  respond: (operation: string, input: unknown) => unknown,
  account: { isActive: boolean } | null = { isActive: true },
): Fixture {
  const handle = vi.fn(async (caller: unknown, operation, input) => {
    const result = respond(String(operation), input);
    return result === null ? null : { apiVersion: "1", result };
  });
  const api = new McpPlanApi(
    {
      operations: double({ handle }),
      identities: { verify: async () => identity },
    },
    {
      devices: {
        authenticate: async () => double({ account: { username: "ada" } }),
      },
      accounts: {
        findCredentialsByUsername: async () =>
          account === null ? null : double({ user: { id: "u", ...account } }),
      },
    },
  );
  return { api, handle };
}

describe("authenticate", () => {
  it("returns the verified identity of an active account", async () => {
    const { api } = fixture(() => ({}));
    await expect(api.authenticate("Bearer x")).resolves.toBe(identity);
  });

  it.each([null, { isActive: false }])(
    "refuses account %j",
    async (account) => {
      const { api } = fixture(() => ({}), account);
      await expect(api.authenticate("Bearer x")).rejects.toMatchObject({
        code: "invalid_token",
      });
    },
  );
});

describe("run", () => {
  it("refuses a body that names a path parameter", async () => {
    const { api } = fixture(() => ({}));
    await expect(
      api.run(identity, "plans.read", {
        parameters: { planId: "x" },
        path: { planId: "x" },
      }),
    ).rejects.toBeInstanceOf(McpPlanError);
  });

  it("throws for an unknown operation", async () => {
    const { api } = fixture(() => null);
    await expect(
      api.run(identity, "plans.list", { parameters: {}, path: {} }),
    ).rejects.toThrow("unknown");
  });
});

describe("deletePlan", () => {
  const request = {
    parameters: { expectedRevision: 2 },
    path: { planId: "plan-1" },
  };

  it("dispatches a confirmed deletion without the legacy confirmation", async () => {
    const { api, handle } = fixture(() => ({ deleted: true }));
    const result = await api.deletePlan(identity, {
      parameters: { confirmed: true, confirmation: "yes", expectedRevision: 2 },
      path: { planId: "plan-1" },
    });
    expect(result).toEqual({ deleted: true });
    expect(handle).toHaveBeenCalledWith(identity, "plans.delete", {
      expectedRevision: 2,
      planId: "plan-1",
    });
  });

  it("refuses a confirmed flag that is not a boolean", async () => {
    const { api } = fixture(() => ({}));
    await expect(
      api.deletePlan(identity, {
        parameters: { confirmed: "yes" },
        path: { planId: "plan-1" },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("refuses unknown fields in a question", async () => {
    const { api } = fixture(() => ({}));
    await expect(
      api.deletePlan(identity, {
        parameters: { typo: 1 },
        path: { planId: "plan-1" },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("asks back with the name from a plain read", async () => {
    const { api } = fixture((operation) =>
      operation === "plans.control.read"
        ? { control: { ...control, runId: "run-1" } }
        : { plan: { name: "Release" } },
    );
    await expect(api.deletePlan(identity, request)).resolves.toEqual({
      confirmationRequired: true,
      plan: { id: "plan-1", name: "Release" },
      canDelete: true,
      blocker: null,
      runId: "run-1",
    });
  });

  it("reassembles the name from chunks", async () => {
    const chunks = [
      { text: '{"plan":{"na', nextCursor: "c1" },
      { text: 'me":"Chunked"}}', nextCursor: null },
    ];
    let index = 0;
    const { api, handle } = fixture((operation) => {
      if (operation === "plans.control.read") return { control };
      const chunk = chunks[index];
      index += 1;
      return { chunk };
    });
    const result = await api.deletePlan(identity, request);
    expect(result).toMatchObject({ plan: { name: "Chunked" }, runId: null });
    expect(handle).toHaveBeenCalledWith(identity, "plans.read", {
      planId: "plan-1",
      cursor: "c1",
    });
  });

  it("fails when the control is missing", async () => {
    const { api } = fixture(() => ({}));
    await expect(api.deletePlan(identity, request)).rejects.toThrow("control");
  });

  it("fails when the read is neither a plan nor a chunk", async () => {
    const { api } = fixture((operation) =>
      operation === "plans.control.read" ? { control } : {},
    );
    await expect(api.deletePlan(identity, request)).rejects.toThrow(
      "did not end",
    );
  });

  it("fails when the joined chunks hold no name", async () => {
    const { api } = fixture((operation) =>
      operation === "plans.control.read"
        ? { control }
        : { chunk: { text: '{"plan":1}', nextCursor: null } },
    );
    await expect(api.deletePlan(identity, request)).rejects.toThrow("no name");
  });

  it("fails when the chunks never end", async () => {
    const { api } = fixture((operation) =>
      operation === "plans.control.read"
        ? { control }
        : { chunk: { text: "x", nextCursor: "again" } },
    );
    await expect(api.deletePlan(identity, request)).rejects.toThrow(
      "did not end",
    );
  });
});

describe("deleteTemplate", () => {
  const request = {
    parameters: { workspaceId: "w" },
    path: { templateId: "t" },
  };

  it("dispatches a confirmed deletion", async () => {
    const { api, handle } = fixture(() => ({ deleted: true }));
    await api.deleteTemplate(identity, {
      parameters: { confirmed: true, workspaceId: "w" },
      path: { templateId: "t" },
    });
    expect(handle).toHaveBeenCalledWith(identity, "plans.templates.delete", {
      workspaceId: "w",
      templateId: "t",
    });
  });

  it("asks back with the template", async () => {
    const { api } = fixture(() => ({
      template: {
        id: "t",
        name: "N",
        type: "agent",
        isShared: false,
        secret: 1,
      },
    }));
    await expect(api.deleteTemplate(identity, request)).resolves.toEqual({
      confirmationRequired: true,
      template: { id: "t", name: "N", type: "agent", isShared: false },
    });
  });

  it("fails when the template is missing", async () => {
    const { api } = fixture(() => ({}));
    await expect(api.deleteTemplate(identity, request)).rejects.toThrow(
      "missing",
    );
  });
});

describe("readCapabilities", () => {
  const request = { parameters: {}, path: {} };

  it("repeats the contract version and operations at the top level", async () => {
    const capabilities = { contractVersion: 3, operations: ["plans.read"] };
    const { api, handle } = fixture(() => ({ capabilities }));

    await expect(api.readCapabilities(identity, request)).resolves.toEqual({
      capabilities,
      ...capabilities,
    });
    expect(handle).toHaveBeenCalledWith(
      identity,
      "plans.capabilities.read",
      {},
    );
  });

  it("passes on an answer without capabilities", async () => {
    const { api } = fixture(() => ({ chunk: { text: "x" } }));

    await expect(api.readCapabilities(identity, request)).resolves.toEqual({
      chunk: { text: "x" },
    });
  });
});
