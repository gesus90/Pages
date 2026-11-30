import { describe, expect, it, vi } from "vitest";

import { defaultAgentRunOptions } from "@/definition/AgentConfiguration";

import { AgentParameterService } from "./AgentParameterService";

import type { AgentParameter } from "@/definition/AgentParameters";
import type { AgentPlanTemplate } from "@/definition/AgentPlanConfiguration";
import type { AgentPlanAssetRecord } from "@/definition/AgentPlanAsset";
import type {
  AgentTicketAssetContent,
  AgentTicketInput,
  ResolvedAgentTicket,
} from "@/definition/AgentTicketParameter";
import type { AgentParameterSelection } from "./AgentParameterService";

type Dependencies = ConstructorParameters<typeof AgentParameterService>[0];

const projectId = "project-1";

const ticket: ResolvedAgentTicket = {
  id: "ticket-1",
  key: "KEY-1",
  title: "Title",
  description: "Described",
  assets: [{ source: "ticket", id: "file-1", link: "/file-1" }],
  markdown: "# Ticket",
  version: "v1",
};

const assetRecord: AgentPlanAssetRecord = {
  assetId: "asset-1",
  fileName: "plan.png",
  mediaType: "image/png",
  kind: "image",
  size: 12,
  digest: "abc",
  projectId,
  createdAt: "2026-01-01T00:00:00Z",
  origin: null,
};

const selection: AgentParameterSelection = {
  agentId: "agent-1",
  personalAgentId: null,
  workspaceId: "workspace-1",
};

function parameter(
  name: string,
  type: AgentParameter["type"],
  isRequired = false,
): AgentParameter {
  return { name, type, description: "", isRequired, defaultValue: null };
}

const template: AgentPlanTemplate = {
  markdown: "{{t}} {{w.markdown}} {{ws.path}} {{a}}",
  parameters: [
    parameter("t", "ticket"),
    parameter("w", "wiki"),
    parameter("ws", "workspace"),
    parameter("a", "asset"),
  ],
  directoryParameter: "ws",
  run: defaultAgentRunOptions("codex_cli"),
};

const bindings = {
  t: { type: "ticket", ticketId: "ticket-1" },
  w: { type: "wiki", pageId: "page-1" },
  ws: { type: "workspace", workspaceId: "workspace-2" },
  a: { type: "asset", assetId: "asset-1" },
};

const content: AgentTicketAssetContent = {
  parameter: "t",
  ticketId: "ticket-1",
  ticketKey: "KEY-1",
  asset: { source: "ticket", id: "file-1", link: "/file-1" },
  fileName: "file.png",
  original: { mimeType: "image/png", size: 1, digest: "digest-1" },
  content: { type: "file", reason: "binary" },
};

function dependencies(
  overrides: Record<string, unknown> = {},
  accounts: readonly { userId: string; isActive: boolean }[] = [
    { userId: "user-1", isActive: true },
  ],
): Dependencies {
  return {
    profiles: {
      resolveDefinition: vi.fn(async () => ({
        profile: { configuration: template },
      })),
    },
    workspaces: {
      resolve: vi.fn(async (...call: [string, string]) => ({
        id: call[1],
        path: `/work/${call[1]}`,
        projectId,
      })),
    },
    authorization: { snapshot: vi.fn(async () => ({ accounts })) },
    content: {
      wiki: vi.fn(async () => ({
        markdown: "Wiki text",
        link: "/wiki/page-1",
        version: "w1",
      })),
    },
    tickets: {
      resolve: vi.fn(async () => ticket),
      readAssets: vi.fn(async () => [content]),
    },
    planAssets: { describe: vi.fn(async () => assetRecord) },
    ...overrides,
  } as unknown as Dependencies;
}

function service(
  overrides: Record<string, unknown> = {},
  accounts?: readonly { userId: string; isActive: boolean }[],
): AgentParameterService {
  return new AgentParameterService(dependencies(overrides, accounts));
}

describe("AgentParameterService authorization", () => {
  it("reauthorizes a wiki page for an active account only", async () => {
    await expect(
      service().requireWiki("user-1", "page-1"),
    ).resolves.toBeUndefined();
    await expect(
      service({}, [{ userId: "user-1", isActive: false }]).requireWiki(
        "user-1",
        "page-1",
      ),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
    await expect(
      service().requireWiki("stranger", "page-1"),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
  });

  it("reauthorizes a ticket", async () => {
    const tickets = { resolve: vi.fn(async () => ticket) };
    await service({ tickets }).requireTicket("user-1", "ticket-1");
    expect(tickets.resolve).toHaveBeenCalledWith("user-1", "ticket-1");
    await expect(
      service({ tickets: undefined }).requireTicket("user-1", "ticket-1"),
    ).rejects.toMatchObject({ code: "parameter_ticket_unavailable" });
  });

  it("reads ticket files only through a service that can", async () => {
    const input: AgentTicketInput = { parameter: "t", ticket };
    await expect(service().readTicketAssets("user-1", [])).resolves.toEqual([]);
    await expect(
      service().readTicketAssets("user-1", [input]),
    ).resolves.toEqual([content]);
    await expect(
      service({ tickets: { resolve: vi.fn() } }).readTicketAssets("user-1", [
        input,
      ]),
    ).rejects.toMatchObject({ code: "parameter_asset_transfer_unsupported" });
  });

  it("reauthorizes ticket files only through a service that can", async () => {
    const requireAssets = vi.fn(async () => {});
    const withRequire = service({
      tickets: { resolve: vi.fn(), requireAssets },
    });
    await withRequire.requireTicketAssets("user-1", []);
    expect(requireAssets).not.toHaveBeenCalled();
    await withRequire.requireTicketAssets("user-1", ticket.assets);
    expect(requireAssets).toHaveBeenCalledWith("user-1", ticket.assets);
    await expect(
      service().requireTicketAssets("user-1", ticket.assets),
    ).rejects.toMatchObject({ code: "parameter_asset_transfer_unsupported" });
  });
});

describe("AgentParameterService.prepare", () => {
  it("binds every kind of reference of a profile and records the originals", async () => {
    const prepared = await service().prepare("user-1", selection, bindings);
    expect(prepared.workspace).toMatchObject({ id: "workspace-1" });
    expect(prepared.directory).toMatchObject({ id: "workspace-2" });
    expect(prepared.references.map(({ id }) => id)).toEqual(["workspace-2"]);
    expect(prepared.tickets).toEqual({ "ticket-1": ticket });
    expect(prepared.wiki).toMatchObject({ "page-1": { version: "w1" } });
    expect(prepared.assets).toMatchObject({
      "asset-1": { fileName: "plan.png" },
    });
    expect(prepared.parameters.directory).toBe("/work/workspace-2");
    const ticketInput = prepared.parameters.assetInputs.find(
      (input) => input.owner !== "asset" && input.owner !== "wiki",
    );
    expect(ticketInput?.originals).toEqual({ "ticket:file-1": "digest-1" });
  });

  it("uses a given template and has no directory without a directory parameter", async () => {
    const own: AgentPlanTemplate = {
      ...template,
      markdown: "{{n}}",
      parameters: [parameter("n", "number")],
      directoryParameter: null,
    };
    const prepared = await service().prepare(
      "user-1",
      selection,
      { n: { type: "number", number: 2 } },
      own,
    );
    expect(prepared.directory).toBeNull();
    expect(prepared.parameters.markdown).toBe("2");
  });

  it("has no directory when the directory parameter is empty", async () => {
    const prepared = await service().prepare(
      "user-1",
      selection,
      {},
      {
        ...template,
        markdown: "",
        parameters: [parameter("ws", "workspace")],
      },
    );
    expect(prepared.directory).toBeNull();
  });

  it("refuses a profile without a configuration", async () => {
    const profiles = {
      resolveDefinition: vi.fn(async () => ({ profile: {} })),
    };
    await expect(
      service({ profiles }).prepare("user-1", selection, {}),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("refuses tickets, wiki pages and assets that cannot be resolved", async () => {
    await expect(
      service({ tickets: undefined }).prepare("user-1", selection, bindings),
    ).rejects.toMatchObject({ code: "parameter_ticket_unavailable" });
    await expect(
      service({}, [{ userId: "user-1", isActive: false }]).prepare(
        "user-1",
        selection,
        bindings,
      ),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
    await expect(
      service({ planAssets: undefined }).prepare("user-1", selection, bindings),
    ).rejects.toMatchObject({ code: "parameter_asset_transfer_unsupported" });
    const foreign = {
      describe: vi.fn(async () => ({ ...assetRecord, projectId: "other" })),
    };
    await expect(
      service({ planAssets: foreign }).prepare("user-1", selection, bindings),
    ).rejects.toMatchObject({ code: "plan_asset_missing" });
  });
});

describe("AgentParameterService input pinning", () => {
  const ticketOnly: AgentPlanTemplate = {
    ...template,
    markdown: "{{t}}",
    parameters: [parameter("t", "ticket")],
    directoryParameter: null,
  };
  const ticketBinding = { t: { type: "ticket", ticketId: "ticket-1" } };

  it("pins the files through the ticket service and keeps earlier snapshots", async () => {
    const pinAssets = vi.fn(
      async (...call: [string, readonly AgentTicketInput[]]) =>
        call[1].map((input) => ({ ...input, snapshots: {} })),
    );
    const tickets = { resolve: vi.fn(async () => ticket), pinAssets };
    const prepared = await service({ tickets }).prepare(
      "user-1",
      selection,
      ticketBinding,
      ticketOnly,
    );
    expect(prepared.parameters.assetInputs).toEqual([
      { parameter: "t", ticket, snapshots: {} },
    ]);
    const earlier: AgentTicketInput = {
      parameter: "t",
      ticket,
      snapshots: {},
      originals: { kept: "digest" },
    };
    const reused = await service({ tickets }).prepare(
      "user-1",
      { ...selection, ticketInputs: [earlier] },
      ticketBinding,
      ticketOnly,
    );
    expect(reused.parameters.assetInputs).toEqual([earlier]);
    expect(pinAssets).toHaveBeenLastCalledWith("user-1", []);
  });

  it("keeps an input the ticket service does not pin", async () => {
    const tickets = {
      resolve: vi.fn(async () => ({ ...ticket, assets: [] })),
      pinAssets: vi.fn(async () => []),
    };
    const prepared = await service({ tickets }).prepare(
      "user-1",
      selection,
      ticketBinding,
      ticketOnly,
    );
    expect(prepared.parameters.assetInputs).toEqual([
      { parameter: "t", ticket: { ...ticket, assets: [] } },
    ]);
  });

  it("refuses a file without a frozen original", async () => {
    const readAssets = vi.fn(async () => [{ ...content, original: undefined }]);
    const tickets = { resolve: vi.fn(async () => ticket), readAssets };
    await expect(
      service({ tickets }).prepare(
        "user-1",
        selection,
        ticketBinding,
        ticketOnly,
      ),
    ).rejects.toMatchObject({ code: "parameter_asset_transfer_unsupported" });
  });

  it("leaves the plan assets and snapshotted inputs without a read", async () => {
    const readAssets = vi.fn(async () => [content]);
    const tickets = { resolve: vi.fn(async () => ticket), readAssets };
    const snapshotted: AgentTicketInput = {
      parameter: "t",
      ticket,
      snapshots: {},
    };
    const prepared = await service({ tickets }).prepare(
      "user-1",
      { ...selection, ticketInputs: [snapshotted] },
      { ...ticketBinding, a: { type: "asset", assetId: "asset-1" } },
      {
        ...ticketOnly,
        markdown: "{{t}} {{a}}",
        parameters: [parameter("t", "ticket"), parameter("a", "asset")],
      },
    );
    expect(readAssets).not.toHaveBeenCalled();
    expect(prepared.parameters.assetInputs).toHaveLength(2);
  });
});
