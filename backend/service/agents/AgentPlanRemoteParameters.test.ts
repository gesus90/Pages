import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRemoteParameters } from "./AgentPlanRemoteParameters";

import type {
  RemoteParameterAsset,
  RemotePlanParameters,
} from "./AgentPlanRemoteParameters";
import type { AgentPlan, AgentPlanStep } from "@/definition/AgentPlan";

const scan = vi.hoisted(() => vi.fn());
const planBindings = vi.hoisted(() => vi.fn());
const digestStream = vi.hoisted(() => vi.fn());
const requireAssetBudget = vi.hoisted(() => vi.fn());
const remoteParameterError = vi.hoisted(() => vi.fn());
const requireAssetReferences = vi.hoisted(() => vi.fn());
const ticketAssetReferences = vi.hoisted(() => vi.fn());

vi.mock("@/definition/AgentParameters", () => ({
  scanAgentPlaceholders: scan,
}));
vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: (value: unknown) => JSON.stringify(value),
}));
vi.mock("@/backend/storage/StreamDigest", () => ({ digestStream }));
vi.mock("./AgentAssetRemoteFile", () => ({
  remoteAssetFile: (parameter: string, reference: object, file: object) => ({
    parameter,
    ...reference,
    ...file,
    name: "file",
    digest: "digest",
    size: 3,
  }),
}));
vi.mock("./AgentPlanBindings", () => ({ planBindings }));
vi.mock("./AgentTicketAssetReferences", () => ({
  requireAssetReferences,
  ticketAssetReferences,
}));
vi.mock("./AgentTicketAssetService", () => ({
  STREAMED_ASSET_REASON: "streamed",
}));
vi.mock("./AgentPlanRemoteParameterValidation", () => ({
  remoteParameterError,
  requireAssetBudget,
  remoteParameterResolvers: "resolvers",
  validateRemoteParameterPrompt: "prompt",
  remoteWorkspaceContext: "context",
  requireRemotePromptSize: "size",
}));

const PLAN = { projectId: "project" } as unknown as AgentPlan;
const target = { connectionId: "conn", workspaceId: "ws" };
const workspace = {
  workspaceId: "w1",
  connectionId: "conn",
  workspaceName: "Work",
  workspaceRevision: 7,
};
const ticket = {
  id: "t1",
  key: "T-1",
  version: "v1",
  assets: [{ id: "a1", source: "ticket" }],
};
const wikiPage = { link: "link", version: "wv", markdown: "md" };
const actor = { id: "u", isActive: true };
const reference = { id: "a1", source: "ticket" };

const deps = {
  tickets: { resolve: vi.fn() },
  content: { wiki: vi.fn() },
  assets: { read: vi.fn(), stream: vi.fn(), readForHandover: vi.fn() },
  authorization: { snapshot: vi.fn() },
  users: { getById: vi.fn() },
  targets: { list: vi.fn() },
  snapshots: {
    read: vi.fn(),
    open: vi.fn(),
    pin: vi.fn(),
    reportChanges: vi.fn(),
  },
};

function build(withSnapshots = true): AgentPlanRemoteParameters {
  const dependencies: object = {
    ...deps,
    snapshots: withSnapshots ? deps.snapshots : undefined,
  };
  return new AgentPlanRemoteParameters(dependencies as never);
}

function stepOf(extra: object = {}): AgentPlanStep {
  return {
    id: "s",
    instruction: "go",
    bindings: {},
    configuration: {
      template: { markdown: "md", parameters: [] },
    },
    ...extra,
  } as unknown as AgentPlanStep;
}

function parameterOf(name: string, type: string, extra: object = {}): object {
  return { name, type, defaultValue: null, ...extra };
}

function prepare(step: AgentPlanStep): Promise<RemotePlanParameters> {
  return build().prepare("u", {
    plan: PLAN,
    step,
    tasks: [],
    target: target as never,
  });
}

function assetOf(extra: object = {}): RemoteParameterAsset {
  return {
    owner: { type: "ticket", id: "t1" },
    reference,
    file: { name: "file", digest: "digest", size: 3 },
    snapshot: { s: 1 },
    ...extra,
  } as unknown as RemoteParameterAsset;
}

function preparedOf(extra: object = {}): never {
  const prepared: object = {
    values: {},
    tickets: { t1: ticket },
    wiki: { p1: wikiPage },
    workspaces: {},
    resources: [],
    assets: [assetOf()],
    ...extra,
  };
  return prepared as never;
}

beforeEach(() => {
  for (const group of [
    deps.tickets,
    deps.content,
    deps.assets,
    deps.authorization,
    deps.users,
    deps.targets,
    deps.snapshots,
  ])
    for (const mock of Object.values(group)) mock.mockReset();
  for (const mock of [
    scan,
    planBindings,
    digestStream,
    requireAssetBudget,
    remoteParameterError,
    requireAssetReferences,
    ticketAssetReferences,
  ])
    mock.mockReset();
  scan.mockReturnValue({ placeholders: [] });
  planBindings.mockReturnValue({});
  ticketAssetReferences.mockReturnValue([reference]);
  deps.tickets.resolve.mockResolvedValue(ticket);
  deps.content.wiki.mockResolvedValue(wikiPage);
  deps.authorization.snapshot.mockResolvedValue({
    accounts: [{ userId: "u", isActive: true }],
  });
  deps.users.getById.mockResolvedValue(actor);
  deps.targets.list.mockResolvedValue([workspace]);
  deps.assets.readForHandover.mockResolvedValue({
    bytes: Buffer.from("abc"),
    size: 3,
    fileName: "f",
    original: { digest: "digest" },
    content: { c: 1 },
  });
  deps.snapshots.pin.mockResolvedValue({ pinned: true });
  deps.snapshots.reportChanges.mockResolvedValue(undefined);
  digestStream.mockResolvedValue({ digest: "streamed-digest" });
});

describe("prepare", () => {
  it("requires a configuration", async () => {
    await expect(
      prepare(stepOf({ configuration: undefined })),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("returns empty references for a step without parameters", async () => {
    await expect(prepare(stepOf())).resolves.toMatchObject({
      values: {},
      resources: [],
    });
  });

  it("pins ticket, wiki and workspace parameters", async () => {
    scan.mockReturnValue({
      placeholders: [
        { name: "t", property: "text" },
        { name: "t", property: "other" },
        { name: "w", property: "markdown" },
      ],
    });
    const bound: Record<string, object> = {
      t: { type: "ticket", ticketId: "t1" },
      w: { type: "wiki", pageId: "p1" },
      ws: { type: "workspace", workspaceId: "w1" },
    };
    planBindings.mockImplementation(
      (...args: [object, object, object, { name: string }[]]) => ({
        [args[3][0].name]: bound[args[3][0].name],
      }),
    );
    const step = stepOf({
      bindings: { t: {}, w: {}, ws: {} },
      configuration: {
        template: {
          markdown: "md",
          parameters: [
            parameterOf("t", "ticket"),
            parameterOf("w", "wiki"),
            parameterOf("ws", "workspace"),
          ],
        },
      },
    });
    const result = await prepare(step);
    expect(result.tickets).toEqual({ t1: ticket });
    expect(result.wiki).toEqual({ p1: wikiPage });
    expect(result.workspaces).toEqual({ w1: workspace });
    expect(result.resources.map((entry) => entry.type)).toEqual([
      "ticket",
      "wiki",
      "workspace",
    ]);
    expect(result.assets).toHaveLength(2);
    expect(result.resources[2]).toMatchObject({ version: "7", name: "Work" });
  });

  it("does not transfer files that no placeholder asks for", async () => {
    planBindings.mockReturnValue({
      t: { type: "ticket", ticketId: "t1" },
      w: { type: "wiki", pageId: "p1" },
    });
    const step = stepOf({
      bindings: { t: {}, w: {} },
      configuration: {
        template: {
          markdown: "",
          parameters: [parameterOf("t", "ticket"), parameterOf("w", "wiki")],
        },
      },
    });
    const result = await prepare(step);
    expect(result.assets).toEqual([]);
  });

  it("uses the default value and drops an incompatible binding", async () => {
    const withDefault = parameterOf("d", "ticket", {
      defaultValue: { type: "ticket", ticketId: "t1" },
    });
    const incompatible = parameterOf("i", "wiki");
    planBindings.mockReturnValue({ i: { type: "ticket", ticketId: "t1" } });
    const step = stepOf({
      bindings: { i: {} },
      configuration: {
        template: { markdown: "", parameters: [withDefault, incompatible] },
      },
    });
    const result = await prepare(step);
    expect(result.values).toMatchObject({ i: null });
    expect(result.values.d).toEqual({ type: "ticket", ticketId: "t1" });
  });
});

describe("prepare failures", () => {
  it("collects the issues of every failing parameter", async () => {
    remoteParameterError.mockReturnValue({ issues: [{ nodeId: "s" }] });
    deps.tickets.resolve.mockRejectedValue(new Error("x"));
    planBindings.mockReturnValue({
      a: { type: "ticket", ticketId: "t1" },
      b: { type: "ticket", ticketId: "t1" },
    });
    const step = stepOf({
      bindings: { a: {}, b: {} },
      configuration: {
        template: {
          markdown: "",
          parameters: [parameterOf("a", "ticket"), parameterOf("b", "ticket")],
        },
      },
    });
    await expect(prepare(step)).rejects.toMatchObject({
      issues: [{ nodeId: "s" }, { nodeId: "s" }],
    });
  });

  it("refuses a workspace of another runner or one that is gone", async () => {
    remoteParameterError.mockReturnValue({ issues: [{ nodeId: "s" }] });
    planBindings.mockReturnValue({
      ws: { type: "workspace", workspaceId: "w1" },
    });
    const step = stepOf({
      bindings: { ws: {} },
      configuration: {
        template: {
          markdown: "",
          parameters: [parameterOf("ws", "workspace")],
        },
      },
    });
    deps.targets.list.mockResolvedValue([{ ...workspace, connectionId: "x" }]);
    await expect(prepare(step)).rejects.toBeDefined();
    deps.targets.list.mockResolvedValue([]);
    await expect(prepare(step)).rejects.toBeDefined();
  });

  it("refuses an inactive wiki reader", async () => {
    remoteParameterError.mockReturnValue({ issues: [{ nodeId: "s" }] });
    deps.authorization.snapshot.mockResolvedValue({ accounts: [] });
    planBindings.mockReturnValue({ w: { type: "wiki", pageId: "p1" } });
    const step = stepOf({
      bindings: { w: {} },
      configuration: {
        template: { markdown: "", parameters: [parameterOf("w", "wiki")] },
      },
    });
    await expect(prepare(step)).rejects.toBeDefined();
    deps.authorization.snapshot.mockResolvedValue({
      accounts: [{ userId: "u", isActive: false }],
    });
    await expect(prepare(step)).rejects.toBeDefined();
  });

  it("keeps the inline budget and pins files as streams beyond it", async () => {
    deps.assets.readForHandover.mockResolvedValue({
      size: 9,
      fileName: "f",
      original: { digest: "d" },
      content: null,
    });
    scan.mockReturnValue({ placeholders: [{ name: "t", property: "assets" }] });
    planBindings.mockReturnValue({ t: { type: "ticket", ticketId: "t1" } });
    const step = stepOf({
      bindings: { t: {} },
      configuration: {
        template: { markdown: "", parameters: [parameterOf("t", "ticket")] },
      },
    });
    const result = await build(false).prepare("u", {
      plan: PLAN,
      step,
      tasks: [],
      target: target as never,
    });
    expect(result.assets[0]).not.toHaveProperty("snapshot");
  });

  it("refuses a file of a person who is no longer active", async () => {
    remoteParameterError.mockReturnValue({ issues: [{ nodeId: "s" }] });
    deps.users.getById.mockResolvedValue(null);
    scan.mockReturnValue({ placeholders: [{ name: "t", property: "assets" }] });
    planBindings.mockReturnValue({ t: { type: "ticket", ticketId: "t1" } });
    const step = stepOf({
      bindings: { t: {} },
      configuration: {
        template: { markdown: "", parameters: [parameterOf("t", "ticket")] },
      },
    });
    await expect(prepare(step)).rejects.toBeDefined();
    deps.users.getById.mockResolvedValue({ isActive: false });
    await expect(prepare(step)).rejects.toBeDefined();
  });
});

describe("authorize", () => {
  const context = { projectId: "project", target: workspace as never };

  it("accepts unchanged workspaces, tickets and pages", async () => {
    await expect(
      build().authorize(
        "u",
        preparedOf({ workspaces: { w1: workspace } }),
        context,
      ),
    ).resolves.toBeUndefined();
    expect(deps.snapshots.reportChanges).toHaveBeenCalledTimes(1);
  });

  it("refuses a changed or removed workspace", async () => {
    deps.targets.list.mockResolvedValue([
      { ...workspace, workspaceRevision: 8 },
    ]);
    await expect(
      build().authorize("u", preparedOf(), context),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
    deps.targets.list.mockResolvedValue([]);
    await expect(
      build().authorize("u", preparedOf(), context),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });

  it("does not inspect tickets without snapshots", async () => {
    await build(false).authorize("u", preparedOf(), context);
    expect(deps.snapshots.reportChanges).not.toHaveBeenCalled();
  });

  it("reports changes of ticket files and digests their content", async () => {
    deps.assets.stream.mockResolvedValue("stream");
    deps.snapshots.reportChanges.mockImplementation(
      async (
        ...args: [
          { snapshots: Record<string, unknown> },
          unknown,
          (reference: object) => Promise<string>,
        ]
      ) => {
        const [input, , digest] = args;
        expect(input.snapshots).toEqual({ "ticket:a1": { s: 1 } });
        expect(await digest(reference)).toBe("streamed-digest");
      },
    );
    const other = assetOf({ owner: { type: "wiki", id: "p1" } });
    const unsnapped = assetOf({ snapshot: undefined });
    const foreign = assetOf({ owner: { type: "ticket", id: "t2" } });
    await build().authorize(
      "u",
      preparedOf({ assets: [assetOf(), other, unsnapped, foreign] }),
      context,
    );
    expect(digestStream).toHaveBeenCalled();
  });

  it("refuses an inactive reader of a ticket", async () => {
    deps.users.getById.mockResolvedValue(null);
    await expect(
      build().authorize("u", preparedOf(), context),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });
});

describe("readAssetContent", () => {
  it("reads a pinned snapshot and compares the digest and size", async () => {
    deps.snapshots.read.mockResolvedValue({
      bytes: Buffer.from("abc"),
      original: { digest: "digest" },
      content: { c: 2 },
    });
    const result = await build().readAssetContent("u", assetOf(), preparedOf());
    expect(result.content).toEqual({ c: 2 });
    await expect(
      build().readAsset("u", assetOf(), preparedOf()),
    ).resolves.toEqual(Buffer.from("abc"));
  });

  it("reads a file without snapshot from the asset service", async () => {
    deps.assets.read.mockResolvedValue({
      bytes: Buffer.from("abc"),
      original: { digest: "digest" },
      content: null,
    });
    ticketAssetReferences.mockReturnValue([reference]);
    deps.tickets.resolve.mockResolvedValue(ticket);
    const asset = assetOf({
      snapshot: undefined,
      owner: { type: "wiki", id: "p1" },
    });
    await expect(
      build().readAssetContent("u", asset, preparedOf()),
    ).resolves.toMatchObject({ content: null });
    const ticketAsset = assetOf({ snapshot: undefined });
    await build(false).readAssetContent("u", ticketAsset, preparedOf());
    const noTicket = assetOf({ owner: { type: "ticket", id: "unknown" } });
    await expect(
      build().readAssetContent("u", noTicket, preparedOf()),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
  });

  it.each([
    ["a streamed result", { content: null, original: { digest: "digest" } }],
    [
      "another digest",
      { bytes: Buffer.from("abc"), original: { digest: "x" }, content: null },
    ],
    [
      "another size",
      {
        bytes: Buffer.from("ab"),
        original: { digest: "digest" },
        content: null,
      },
    ],
  ])("refuses %s", async (...[, file]) => {
    deps.snapshots.read.mockResolvedValue(file);
    await expect(
      build().readAssetContent("u", assetOf(), preparedOf()),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
  });

  it("refuses an inactive reader", async () => {
    deps.users.getById.mockResolvedValue(null);
    await expect(
      build().readAssetContent("u", assetOf(), preparedOf()),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });
});

describe("openAsset", () => {
  it("opens a pinned snapshot", async () => {
    deps.snapshots.open.mockReturnValue("snapshot-stream");
    await expect(build().openAsset("u", assetOf(), preparedOf())).resolves.toBe(
      "snapshot-stream",
    );
  });

  it("streams a live file for wiki owners and without snapshots", async () => {
    deps.assets.stream.mockResolvedValue("live-stream");
    const wikiAsset = assetOf({
      snapshot: undefined,
      owner: { type: "wiki", id: "p1" },
    });
    await expect(build().openAsset("u", wikiAsset, preparedOf())).resolves.toBe(
      "live-stream",
    );
    const ticketAsset = assetOf({ snapshot: undefined });
    await expect(
      build(false).openAsset("u", ticketAsset, preparedOf()),
    ).resolves.toBe("live-stream");
    const noTicket = assetOf({
      owner: { type: "ticket", id: "unknown" },
      snapshot: undefined,
    });
    await expect(
      build().openAsset("u", noTicket, preparedOf()),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
  });

  it("authorizes the ticket of a snapshot first", async () => {
    deps.snapshots.open.mockReturnValue("s");
    await build().openAsset("u", assetOf(), preparedOf());
    expect(deps.tickets.resolve).toHaveBeenCalled();
  });
});

describe("isStreamed", () => {
  it("compares the model content with the streamed reason", () => {
    const service = build();
    expect(
      service.isStreamed(assetOf({ file: { modelContent: "streamed" } })),
    ).toBe(true);
    expect(service.isStreamed(assetOf())).toBe(false);
  });
});

describe("authorizeAsset", () => {
  it("refuses an asset whose owner is not in the manifest", async () => {
    await expect(
      build().authorizeAsset(
        "u",
        assetOf({ owner: { type: "wiki", id: "x" } }),
        preparedOf({ wiki: {} }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      build().authorizeAsset(
        "u",
        assetOf({ owner: { type: "ticket", id: "x" } }),
        preparedOf(),
      ),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
  });

  it("refuses a snapshot that is not in the manifest or has no store", async () => {
    await expect(
      build().authorizeAsset(
        "u",
        assetOf({ reference: { id: "zzz", source: "ticket" } }),
        preparedOf(),
      ),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
    await expect(
      build().authorizeAsset(
        "u",
        assetOf({ reference: { id: "a1", source: "other" } }),
        preparedOf(),
      ),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
    await expect(
      build(false).authorizeAsset("u", assetOf(), preparedOf()),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
  });

  it("checks a snapshot without reading file contents", async () => {
    await build().authorizeAsset("u", assetOf(), preparedOf());
    expect(deps.snapshots.reportChanges.mock.calls[0]).toHaveLength(2);
  });

  it("checks the live references of a ticket and of a page", async () => {
    const live = assetOf({ snapshot: undefined });
    await build().authorizeAsset("u", live, preparedOf());
    expect(requireAssetReferences).toHaveBeenCalledWith(
      ticket.assets,
      ticket.assets,
    );
    const wikiAsset = assetOf({
      snapshot: undefined,
      owner: { type: "wiki", id: "p1" },
    });
    await build().authorizeAsset("u", wikiAsset, preparedOf());
    expect(deps.content.wiki).toHaveBeenCalled();
  });

  it("refuses a file that the live owner no longer names", async () => {
    deps.tickets.resolve.mockResolvedValue({ ...ticket, assets: [] });
    await expect(
      build().authorizeAsset(
        "u",
        assetOf({ snapshot: undefined }),
        preparedOf(),
      ),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
    deps.tickets.resolve.mockResolvedValue({
      ...ticket,
      assets: [{ id: "a1", source: "other" }],
    });
    await expect(
      build().authorizeAsset(
        "u",
        assetOf({ snapshot: undefined }),
        preparedOf(),
      ),
    ).rejects.toMatchObject({ code: "parameter_ticket_changed" });
  });
});
