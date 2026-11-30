import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAssetReferenceError } from "@/backend/error/AgentAssetReferenceError";
import { AgentError } from "@/backend/error/AgentErrors";
import { logEvent } from "@/backend/logging/Logger";

import {
  externalAssetNotes,
  reportTicketAssetChanges,
  requireAssetReferences,
  ticketAssetReference,
  ticketAssetReferences,
} from "./AgentTicketAssetReferences";

import type { AgentTicketAsset } from "@/definition/AgentTicketParameter";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

const logEventMock = vi.mocked(logEvent);

function asset(id: string): AgentTicketAsset {
  return {
    source: "ticket",
    id,
    link: `/aufgaben/attachments/${id}`,
  } as unknown as AgentTicketAsset;
}

beforeEach(() => {
  logEventMock.mockClear();
});

describe("requireAssetReferences", () => {
  it("accepts equal and rejects changed references", () => {
    expect(() =>
      requireAssetReferences([asset("a")], [asset("a")]),
    ).not.toThrow();
    expect(() => requireAssetReferences([asset("a")], [])).toThrow(AgentError);
  });
});

describe("reportTicketAssetChanges", () => {
  it("stays silent without changes", () => {
    reportTicketAssetChanges([asset("a")], [asset("a")]);

    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("reports single additions and removals", () => {
    reportTicketAssetChanges([asset("a")], [asset("b")]);

    const message = logEventMock.mock.calls[0][0].message;
    expect(message).toContain("1 Anhang kam");
    expect(message).toContain("1 Anhang wurde");
  });

  it("reports several additions and modifications", () => {
    reportTicketAssetChanges(
      [asset("a"), asset("b")],
      [asset("a"), asset("b"), asset("c"), asset("d")],
      ["a", "b", "a"],
    );

    const message = logEventMock.mock.calls[0][0].message;
    expect(message).toContain("2 Anhänge kamen");
    expect(message).toContain("2 Anhänge wurden");
  });
});

describe("ticketAssetReference", () => {
  it.each([
    ["/aufgaben/attachments/x1", "ticket"],
    ["/wiki/attachments/x1/?a=1", "wiki"],
    ["https://h/agent-assets/x1#f", "agent"],
  ])("recognizes %s", (url, source) => {
    expect(ticketAssetReference(url)?.source).toBe(source);
  });

  it("ignores other addresses", () => {
    expect(ticketAssetReference("https://example.com/a.png")).toBeNull();
  });
});

describe("ticketAssetReferences", () => {
  it("finds inline and reference style assets once", () => {
    const markdown = [
      "![a](/aufgaben/attachments/a1) [again](/aufgaben/attachments/a1)",
      "![r][img] [l][doc] [missing][nothing] [ext](https://x.org/p) [page](/tasks/T-1)",
      "",
      "[img]: /wiki/attachments/w1",
      "[img]: /wiki/attachments/ignored",
      "[doc]: /agent-assets/g1",
      "",
      "```",
      "![code](./local.png)",
      "```",
    ].join("\n");

    expect(ticketAssetReferences(markdown).map((entry) => entry.id)).toEqual([
      "a1",
      "w1",
      "g1",
    ]);
  });

  it.each(["![x](./local.png)", "[x](notes.md)", "![x][d]\n\n[d]: pic"])(
    "rejects the unsupported reference in %s",
    (markdown) => {
      expect(() => ticketAssetReferences(markdown)).toThrow(
        AgentAssetReferenceError,
      );
    },
  );

  it("accepts external and plain relative links", () => {
    expect(ticketAssetReferences("[a](https://x.org/a.png) [b](page)")).toEqual(
      [],
    );
  });
});

describe("externalAssetNotes", () => {
  it("lists external sources only", () => {
    const notes = externalAssetNotes(
      "![a](https://x.org/a.png) [l][d] [own](/aufgaben/attachments/a1) [n][none]\n\n[d]: //y.org/b",
    );

    expect(notes).toContain("https://x.org/a.png");
    expect(notes).toContain("//y.org/b");
    expect(notes).not.toContain("a1");
  });

  it("is empty without external sources", () => {
    expect(externalAssetNotes("plain")).toBe("");
  });
});
