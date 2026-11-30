import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAssetError } from "@/backend/error/AgentAssetError";
import { AgentError } from "@/backend/error/AgentErrors";
import { StreamTooLargeError } from "@/backend/storage/StreamDigest";
import { PLAN_HANDOVER_LIMITS } from "@/definition/AgentPlanHandover";

import {
  AgentTicketAssetService,
  MAX_TICKET_ASSET_BYTES,
  STREAMED_ASSET_REASON,
} from "./AgentTicketAssetService";

import type * as StreamDigestModule from "@/backend/storage/StreamDigest";
import type { AgentTicketAssetDependencies } from "./AgentTicketAssetService";
import type { AgentTicketAsset } from "@/definition/AgentTicketParameter";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/storage/StreamDigest", async (importOriginal) => {
  const actual = await importOriginal<typeof StreamDigestModule>();

  return { ...actual, digestStream: vi.fn(actual.digestStream) };
});

const actor = { id: "u1" } as unknown as User;
const TEXT = Buffer.from("plain text");

function asset(source: string, id = "x"): AgentTicketAsset {
  return { source, id, link: `/l/${id}` } as unknown as AgentTicketAsset;
}

function attachment(
  bytes: Buffer = TEXT,
  size = bytes.length,
): {
  readonly attachment: { readonly fileName: string; readonly size: number };
  readonly stream: Readable;
} {
  return {
    attachment: { fileName: "f.txt", size },
    stream: Readable.from([bytes]),
  };
}

const list = vi.fn();
const ticketOpen = vi.fn();
const wikiOpen = vi.fn();
const agentOpen = vi.fn();
const planOpen = vi.fn();

function service(withPlans = true): AgentTicketAssetService {
  const dependencies = {
    tickets: { list, open: ticketOpen },
    wiki: { openAttachment: wikiOpen },
    assets: { open: agentOpen },
    ...(withPlans ? { plans: { open: planOpen } } : {}),
  } as unknown as AgentTicketAssetDependencies;

  return new AgentTicketAssetService(dependencies);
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
  ticketOpen.mockImplementation(async () => attachment());
  wikiOpen.mockImplementation(async () => attachment());
});

describe("references", () => {
  it("merges attachments with description links", async () => {
    list.mockResolvedValue([{ id: "t1" }]);

    const result = await service().references(
      actor,
      "T",
      "![a](/wiki/attachments/w1) ![b](/aufgaben/attachments/t1)",
    );

    expect(result.map((entry) => entry.id)).toEqual(["t1", "w1"]);
  });

  it("passes agent errors and hides other failures", async () => {
    list.mockRejectedValueOnce(new Error("db"));
    await expect(
      failure(service().references(actor, "T", "")),
    ).resolves.toMatchObject({
      code: "parameter_asset_unavailable",
    });
    list.mockResolvedValueOnce([]);
    await expect(
      failure(service().references(actor, "T", "![x](./local.png)")),
    ).resolves.toMatchObject({ code: "parameter_asset_reference_unsupported" });
  });
});

describe("read", () => {
  it("reads every source", async () => {
    agentOpen.mockResolvedValue({
      fileName: "g.txt",
      size: TEXT.length,
      stream: Readable.from([TEXT]),
    });
    planOpen.mockResolvedValue({
      record: { fileName: "p.txt", size: TEXT.length },
      stream: Readable.from([TEXT]),
    });
    const digest = createHash("sha256").update(TEXT).digest("hex");

    for (const source of ["ticket", "wiki", "agent", "plan"]) {
      const result = await service().read(actor, asset(source));

      expect(result.original.digest).toBe(digest);
      expect(result.bytes).toEqual(TEXT);
    }
  });

  it("fails without a plan service", async () => {
    const error = await failure(service(false).read(actor, asset("plan")));

    expect(error).toBeInstanceOf(AgentAssetError);
    expect(error.code).toBe("parameter_asset_transfer_unsupported");
  });

  it("names the file in the failure and maps plan codes", async () => {
    ticketOpen.mockResolvedValue(attachment(TEXT, 3));
    planOpen.mockResolvedValue({
      record: { fileName: "p.txt", size: 3 },
      stream: Readable.from([TEXT]),
    });

    const ticket = (await failure(
      service().read(actor, asset("ticket")),
    )) as AgentAssetError;
    const plan = await failure(service().read(actor, asset("plan")));

    expect(ticket.fileName).toBe("f.txt");
    expect(ticket.code).toBe("parameter_asset_unavailable");
    expect(plan.code).toBe("plan_asset_unreadable");
  });

  it("rejects text chunks and oversize streams", async () => {
    ticketOpen.mockResolvedValueOnce({
      attachment: { fileName: "f", size: 1 },
      stream: Readable.from(["text"]),
    });
    const big = Buffer.alloc(MAX_TICKET_ASSET_BYTES + 1);
    planOpen.mockResolvedValue({
      record: { fileName: "p", size: big.length },
      stream: Readable.from([big]),
    });
    ticketOpen.mockResolvedValueOnce(attachment(big));

    await failure(service().read(actor, asset("ticket")));
    expect((await failure(service().read(actor, asset("plan")))).code).toBe(
      "plan_asset_too_large",
    );
    expect((await failure(service().read(actor, asset("ticket")))).code).toBe(
      "parameter_assets_too_large",
    );
  });
});

describe("readForHandover", () => {
  it("reads small files inline", async () => {
    const result = await service().readForHandover(actor, asset("ticket"), 100);

    expect(result).toHaveProperty("bytes");
  });

  it("measures larger files as a stream and reuses the measurement", async () => {
    const subject = service();
    const first = await subject.readForHandover(actor, asset("ticket"), 1);
    const second = await subject.readForHandover(actor, asset("ticket"), 1);

    expect(first).toMatchObject({
      content: { type: "file", reason: STREAMED_ASSET_REASON },
      size: TEXT.length,
    });
    expect(second).toMatchObject({
      original: (first as { original: unknown }).original,
    });
    const stream = await (first as { open: () => Promise<Readable> }).open();
    stream.destroy();
  });

  it("evicts the oldest measurement", async () => {
    const subject = service();

    for (let index = 0; index < 258; index += 1)
      await subject.readForHandover(actor, asset("ticket", `a${index}`), 1);
    await subject.readForHandover(actor, asset("ticket", "a0"), 1);

    expect(ticketOpen).toHaveBeenCalledTimes(259);
  });

  it("keeps a full cache when it reports no oldest entry", async () => {
    const subject = service();
    const cache = new Map<string, unknown>();
    Object.defineProperty(cache, "size", { value: 256 });
    cache.keys = () =>
      new Map().keys() as ReturnType<Map<string, unknown>["keys"]>;
    Object.assign(subject, { measured: cache });

    await subject.readForHandover(actor, asset("ticket"), 1);

    expect(cache.has(`ticket:x:${TEXT.length}`)).toBe(true);
  });

  it("refuses files beyond the plan limit", async () => {
    const opened = attachment(TEXT, PLAN_HANDOVER_LIMITS.bytes + 1);
    ticketOpen.mockResolvedValue(opened);

    const error = await failure(
      service().readForHandover(actor, asset("ticket"), 1),
    );

    expect(error.code).toBe("parameter_assets_too_large");
    expect(opened.stream.destroyed).toBe(true);
  });

  it("rejects a stream that disagrees with the reported size", async () => {
    ticketOpen.mockResolvedValueOnce(attachment(TEXT, TEXT.length + 5));
    ticketOpen.mockResolvedValueOnce({
      attachment: { fileName: "f", size: 2 },
      stream: Readable.from([TEXT]),
    });

    await failure(service().readForHandover(actor, asset("ticket"), 1));
    expect(
      (await failure(service().readForHandover(actor, asset("ticket"), 1)))
        .code,
    ).toBe("parameter_asset_unavailable");
  });

  it("passes other stream failures through", async () => {
    ticketOpen.mockResolvedValue({
      attachment: { fileName: "f", size: 5 },
      stream: Readable.from([TEXT.subarray(0, 5)]).map(() => {
        throw new StreamTooLargeError();
      }),
    });

    const error = await failure(
      service().readForHandover(actor, asset("ticket"), 1),
    );

    expect(error.code).toBe("parameter_asset_unavailable");
  });

  it("rethrows non limit stream errors", async () => {
    ticketOpen.mockResolvedValue({
      attachment: { fileName: "f", size: 5 },
      stream: Readable.from(["text"]),
    });

    await failure(service().readForHandover(actor, asset("ticket"), 1));
  });
});

describe("requireReadable", () => {
  it("reads small files and only opens large ones", async () => {
    const large = attachment(TEXT, MAX_TICKET_ASSET_BYTES + 1);
    await service().requireReadable(actor, asset("ticket"));
    ticketOpen.mockResolvedValue(large);

    await service().requireReadable(actor, asset("ticket"));

    expect(large.stream.destroyed).toBe(true);
  });

  it("fails for a missing file", async () => {
    ticketOpen.mockRejectedValue(new Error("gone"));

    const error = await failure(
      service().requireReadable(actor, asset("ticket")),
    );

    expect(error).toMatchObject({ fileName: "x" });
  });
});

describe("stream", () => {
  it("opens the original again", async () => {
    const stream = await service().stream(actor, asset("wiki"));
    stream.destroy();

    expect(wikiOpen).toHaveBeenCalledWith(actor, "x");
  });

  it("maps failures", async () => {
    wikiOpen.mockRejectedValue(new Error("gone"));

    expect((await failure(service().stream(actor, asset("wiki")))).code).toBe(
      "parameter_asset_unavailable",
    );
  });
});
