import { beforeEach, expect, it, vi } from "vitest";

import {
  normalizeBrowserOrigins,
  requireWriteApproval,
  resolveBrowserTarget,
} from "./PicaBrowserTargets";

import type { PicaBrowserTarget } from "./PicaBrowserTargets";

const dnsLookup = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({ lookup: dnsLookup }));
vi.mock("../admin/PicaBrowserNetwork", () => ({
  publicBrowserUrl: (input: string) => new URL(input),
  resolvePublicAddress: vi.fn(async () => "93.184.216.34"),
}));

const origins = {
  pages: ["https://pages.example"],
  services: ["http://localhost:3100", "http://127.0.0.1:3200"],
};

beforeEach(() => {
  dnsLookup.mockReset();
  dnsLookup.mockResolvedValue({ address: "127.0.0.2", family: 4 });
});

it("normalizes origins and drops invalid entries", () => {
  expect(
    normalizeBrowserOrigins([
      "http://a.example/x",
      "http://a.example",
      "ftp://b.example",
      "nonsense",
    ]),
  ).toEqual(["http://a.example"]);
});

it("resolves public, pages and service targets", async () => {
  await expect(
    resolveBrowserTarget("https://public.example/x", origins),
  ).resolves.toMatchObject({ kind: "public", address: "93.184.216.34" });
  await expect(
    resolveBrowserTarget("https://pages.example/wiki", origins),
  ).resolves.toMatchObject({ kind: "pages", address: "127.0.0.2" });
  await expect(
    resolveBrowserTarget("http://127.0.0.1:3200/", origins),
  ).resolves.toMatchObject({ kind: "service", address: "127.0.0.1" });
});

it("denies control paths, bad urls and unresolvable local hosts", async () => {
  await expect(
    resolveBrowserTarget("https://pages.example/chat-api", origins),
  ).rejects.toThrow("URL_DENIED");
  await expect(
    resolveBrowserTarget("https://pages.example/chat/x", origins),
  ).rejects.toThrow("URL_DENIED");
  await expect(resolveBrowserTarget("nope", origins)).rejects.toThrow(
    "URL_DENIED",
  );
  await expect(
    resolveBrowserTarget("ftp://x.example/", origins),
  ).rejects.toThrow("URL_DENIED");
  await expect(
    resolveBrowserTarget("https://u:p@pages.example/", origins),
  ).rejects.toThrow("URL_DENIED");
  await expect(
    resolveBrowserTarget("https://:p@pages.example/", origins),
  ).rejects.toThrow("URL_DENIED");
  dnsLookup.mockRejectedValue(new Error("down"));
  await expect(
    resolveBrowserTarget("http://localhost:3100/", origins),
  ).rejects.toThrow("URL_DENIED");
});

function target(kind: PicaBrowserTarget["kind"]): PicaBrowserTarget {
  return { url: new URL("http://x.example/"), kind, address: "127.0.0.1" };
}

it("requires approval for writes to local services only", () => {
  expect(() =>
    requireWriteApproval(target("public"), "POST", false),
  ).not.toThrow();
  expect(() =>
    requireWriteApproval(target("service"), "get", false),
  ).not.toThrow();
  expect(() =>
    requireWriteApproval(target("service"), "POST", true),
  ).not.toThrow();
  expect(() => requireWriteApproval(target("service"), "POST", false)).toThrow(
    "LOCAL_WRITE_NOT_APPROVED",
  );
  expect(() =>
    requireWriteApproval(target("pages"), "POST", false, true),
  ).not.toThrow();
  expect(() => requireWriteApproval(target("pages"), "POST", false)).toThrow(
    "LOCAL_WRITE_NOT_APPROVED",
  );
});
