import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { digestStream } from "@/backend/storage/StreamDigest";
import { PLAN_HANDOVER_LIMITS } from "@/definition/AgentPlanHandover";

import { AgentTicketParameterService } from "./AgentTicketParameterService";

import type {
  AgentTicketAsset,
  AgentTicketInput,
} from "@/definition/AgentTicketParameter";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("@/backend/storage/StreamDigest", () => ({ digestStream: vi.fn() }));

const digestMock = vi.mocked(digestStream);

const ASSET: AgentTicketAsset = {
  source: "ticket",
  id: "a1",
  link: "/aufgaben/attachments/a1",
} as unknown as AgentTicketAsset;

const tasks = {
  findAll: vi.fn(),
  getById: vi.fn(),
  findChecklistItems: vi.fn(),
};
let isActive = true;
const references = vi.fn();
const readForHandover = vi.fn();
const requireReadable = vi.fn();
const streamAsset = vi.fn();
const wiki = vi.fn();
const snapshots = {
  pin: vi.fn(),
  read: vi.fn(),
  reportChanges: vi.fn(),
};

function createService(
  options: {
    stream?: boolean;
    withWiki?: boolean;
    withSnapshots?: boolean;
  } = {},
): AgentTicketParameterService {
  const { stream = false, withWiki = true, withSnapshots = true } = options;

  return new AgentTicketParameterService(
    async () => ({ actor: { id: "u", isActive } as unknown as never, tasks }),
    {
      references,
      readForHandover,
      requireReadable,
      ...(stream ? { stream: streamAsset } : {}),
    },
    withWiki ? wiki : undefined,
    withSnapshots ? (snapshots as never) : undefined,
  );
}

function file(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    fileName: "f.txt",
    size: 3,
    content: { type: "text" },
    original: { digest: "d1", size: 3, mimeType: "text/plain" },
    bytes: Buffer.from("abc"),
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}): AgentTicketInput {
  return {
    parameter: "p",
    ticket: { id: "t1", key: "ABC-1", assets: [ASSET], markdown: "" },
    ...overrides,
  } as unknown as AgentTicketInput;
}

async function failure(promise: Promise<unknown>): Promise<AgentError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AgentError);

  return error as AgentError;
}

beforeEach(() => {
  vi.resetAllMocks();
  isActive = true;
  tasks.getById.mockResolvedValue({
    id: "t1",
    key: "ABC-1",
    title: "T",
    description: "desc",
    archivedAt: null,
    updatedAt: "now",
  });
  tasks.findChecklistItems.mockResolvedValue([]);
  references.mockResolvedValue([ASSET]);
  readForHandover.mockResolvedValue(file());
});

describe("choices", () => {
  it("lists active tickets", async () => {
    tasks.findAll.mockResolvedValue([
      { id: "1", key: "K", title: "T", extra: 1 },
    ]);

    await expect(createService().choices("u")).resolves.toEqual([
      { id: "1", key: "K", title: "T" },
    ]);
  });

  it("refuses inactive accounts", async () => {
    isActive = false;

    expect((await failure(createService().choices("u"))).code).toBe(
      "agent_usage_denied",
    );
  });
});

describe("resolve", () => {
  it("resolves a ticket with acceptance criteria and external notes", async () => {
    tasks.getById.mockResolvedValue({
      id: "t1",
      key: "ABC-1",
      title: "T",
      description: "![x](https://x.org/a.png)",
      archivedAt: null,
      updatedAt: "now",
    });
    tasks.findChecklistItems.mockResolvedValue([
      { isDone: true, title: "one" },
      { isDone: false, title: "two" },
    ]);

    const result = await createService().resolve("u", "t1");

    expect(result.markdown).toContain("- [x] one\n- [ ] two");
    expect(result.markdown).toContain("https://x.org/a.png");
    expect(result.assets).toEqual([ASSET]);
  });

  it("resolves without criteria", async () => {
    const result = await createService().resolve("u", "t1");

    expect(result.markdown).toBe("# ABC-1: T\n\ndesc");
  });

  it("refuses inactive accounts and archived tickets", async () => {
    tasks.getById.mockResolvedValueOnce({ archivedAt: "x" });
    expect((await failure(createService().resolve("u", "t1"))).code).toBe(
      "parameter_ticket_unavailable",
    );
    isActive = false;
    await failure(createService().resolve("u", "t1"));
  });

  it("hides other failures", async () => {
    tasks.getById.mockRejectedValue(new Error("db"));

    expect((await failure(createService().resolve("u", "t1"))).code).toBe(
      "parameter_ticket_unavailable",
    );
  });
});

describe("readAssets", () => {
  it("reads inline files of ticket owners", async () => {
    const contents = await createService().readAssets("u", [input()]);

    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({
      ticketKey: "ABC-1",
      owner: { type: "ticket", id: "t1" },
      bytes: Buffer.from("abc"),
    });
    expect(readForHandover).toHaveBeenCalledWith(
      expect.anything(),
      ASSET,
      PLAN_HANDOVER_LIMITS.inlineBytes,
    );
  });

  it("carries streamed files by their open function", async () => {
    const open = vi.fn();
    readForHandover.mockResolvedValue({
      fileName: "big",
      size: 3,
      content: { type: "file" },
      original: { digest: "d" },
      open,
    });

    const [content] = await createService().readAssets("u", [
      input({ owner: "asset" }),
    ]);

    expect(content).toMatchObject({ open, owner: { type: "asset" } });
    expect(content).not.toHaveProperty("bytes");
  });

  it("uses wiki owners with the current page", async () => {
    wiki.mockResolvedValue({
      markdown: "![x](/aufgaben/attachments/a1)",
      version: "1",
    });

    const contents = await createService().readAssets("u", [
      input({ owner: "wiki" }),
    ]);

    expect(contents[0]?.owner?.type).toBe("wiki");
  });

  it("fails for a wiki owner without wiki access", async () => {
    expect(
      (
        await failure(
          createService({ withWiki: false }).readAssets("u", [
            input({ owner: "wiki" }),
          ]),
        )
      ).code,
    ).toBe("parameter_reference_unavailable");
  });

  it("rejects too many bytes and too many files", async () => {
    readForHandover.mockResolvedValueOnce(
      file({ size: PLAN_HANDOVER_LIMITS.bytes + 1 }),
    );
    expect(
      (await failure(createService().readAssets("u", [input()]))).code,
    ).toBe("parameter_assets_too_large");

    const many = input({
      ticket: {
        id: "t1",
        key: "ABC-1",
        markdown: "",
        assets: Array.from(
          { length: PLAN_HANDOVER_LIMITS.files + 1 },
          () => ASSET,
        ),
      },
    });
    expect((await failure(createService().readAssets("u", [many]))).code).toBe(
      "parameter_assets_too_large",
    );
  });

  it("refuses inactive accounts while reading", async () => {
    const service = createService();
    const asset = input({ owner: "asset" });
    isActive = false;

    expect((await failure(service.readAssets("u", [asset]))).code).toBe(
      "parameter_asset_unavailable",
    );
  });
});

describe("readAssets with snapshots", () => {
  it("serves snapshot copies and checks their digests", async () => {
    const snapshot = { fileName: "f", original: { digest: "d1" } };
    snapshots.read.mockResolvedValue(file());
    const pinned = input({
      owner: "asset",
      snapshots: { "ticket:a1": snapshot },
      originals: { "ticket:a1": "d1" },
    });

    await expect(
      createService().readAssets("u", [pinned]),
    ).resolves.toHaveLength(1);
    expect(snapshots.read).toHaveBeenCalled();

    const changed = input({
      owner: "asset",
      snapshots: { "ticket:a1": snapshot },
      originals: { "ticket:a1": "other" },
    });
    expect(
      (await failure(createService().readAssets("u", [changed]))).code,
    ).toBe("plan_asset_changed");
    const changedTicket = input({
      owner: "ticket",
      snapshots: { "ticket:a1": snapshot },
      originals: { "ticket:a1": "other" },
    });
    expect(
      (await failure(createService().readAssets("u", [changedTicket]))).code,
    ).toBe("parameter_ticket_changed");
  });

  it("rejects a snapshot manifest without the file or without a store", async () => {
    const empty = input({ owner: "asset", snapshots: {} });
    expect((await failure(createService().readAssets("u", [empty]))).code).toBe(
      "parameter_ticket_changed",
    );

    const stored = input({
      owner: "asset",
      snapshots: { "ticket:a1": { fileName: "f", original: { digest: "d1" } } },
    });
    expect(
      (
        await failure(
          createService({ withSnapshots: false }).readAssets("u", [stored]),
        )
      ).code,
    ).toBe("parameter_ticket_changed");
  });

  it("rechecks references of snapshot runs through a stream", async () => {
    digestMock.mockResolvedValue({ digest: "streamed" } as unknown as never);
    streamAsset.mockResolvedValue(Readable.from([]));
    snapshots.reportChanges.mockImplementation(
      async (pinnedInput, assets, read) => {
        await expect(read(ASSET)).resolves.toBe("streamed");
      },
    );
    snapshots.read.mockResolvedValue(file());
    const pinned = input({
      owner: "asset",
      snapshots: { "ticket:a1": { fileName: "f", original: { digest: "d1" } } },
    });

    await createService({ stream: true }).readAssets("u", [pinned]);

    expect(snapshots.reportChanges).toHaveBeenCalled();
  });

  it("rechecks references of snapshot runs by reading the file", async () => {
    snapshots.reportChanges.mockImplementation(
      async (pinnedInput, assets, read) => {
        await expect(read(ASSET)).resolves.toBe("d1");
      },
    );
    snapshots.read.mockResolvedValue(file());
    const pinned = input({
      owner: "asset",
      snapshots: { "ticket:a1": { fileName: "f", original: { digest: "d1" } } },
    });

    await createService().readAssets("u", [pinned]);
  });
});

describe("requireAssets", () => {
  it("checks every asset", async () => {
    await createService().requireAssets("u", [ASSET, ASSET]);

    expect(requireReadable).toHaveBeenCalledTimes(2);
  });

  it("refuses inactive accounts", async () => {
    isActive = false;

    expect(
      (await failure(createService().requireAssets("u", [ASSET]))).code,
    ).toBe("parameter_asset_unavailable");
  });
});

describe("pinAssets", () => {
  it("returns the inputs without a snapshot store", async () => {
    const inputs = [input()];

    await expect(
      createService({ withSnapshots: false }).pinAssets("u", inputs),
    ).resolves.toBe(inputs);
  });

  it("pins ticket files and passes wiki and asset owners", async () => {
    snapshots.pin.mockResolvedValue({
      fileName: "f.txt",
      original: { digest: "d1" },
    });
    wiki.mockResolvedValue({
      markdown: "![x](/aufgaben/attachments/a1)",
      version: "1",
    });

    const [pinned, wikiInput, assetInput, other] =
      await createService().pinAssets("u", [
        input(),
        input({ owner: "wiki", parameter: "w" }),
        input({ owner: "asset", parameter: "a" }),
        input({ parameter: "none" }),
      ]);

    expect(pinned.originals).toEqual({ "ticket:a1": "d1" });
    expect(pinned.snapshots).toHaveProperty("ticket:a1");
    expect(wikiInput.snapshots).toBeUndefined();
    expect(assetInput.snapshots).toBeUndefined();
    expect(other.originals).toEqual({ "ticket:a1": "d1" });
  });

  it("refuses files without a measured original", async () => {
    readForHandover.mockResolvedValue(file({ original: undefined }));

    expect(
      (await failure(createService().pinAssets("u", [input()]))).code,
    ).toBe("parameter_asset_transfer_unsupported");
  });
});
