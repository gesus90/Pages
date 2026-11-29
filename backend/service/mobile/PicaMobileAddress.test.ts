import { networkInterfaces } from "node:os";

import { describe, expect, it, vi } from "vitest";

import {
  listExternalIpv4Addresses,
  resolvePicaMobileHost,
} from "./PicaMobileAddress";

vi.mock("node:os", () => ({ networkInterfaces: vi.fn() }));

function mockInterfaces(value: unknown): void {
  vi.mocked(networkInterfaces).mockReturnValue(
    value as ReturnType<typeof networkInterfaces>,
  );
}

describe("listExternalIpv4Addresses", () => {
  it("keeps only external IPv4 addresses and skips missing interfaces", () => {
    mockInterfaces({
      lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
      eth0: [
        { family: "IPv4", internal: false, address: "192.168.1.5" },
        { family: "IPv6", internal: false, address: "fe80::1" },
        { family: "IPv4", internal: false, address: "169.254.3.4" },
      ],
      down: undefined,
    });

    expect(listExternalIpv4Addresses()).toEqual(["192.168.1.5"]);
  });
});

describe("resolvePicaMobileHost", () => {
  const networkAddresses = ["10.0.0.2"];

  it("prefers a configured non-loopback listen address", () => {
    expect(
      resolvePicaMobileHost({
        requestHostname: "pages.example",
        listenAddress: "[fd00::1]",
        networkAddresses,
      }),
    ).toBe("fd00::1");
  });

  it("returns null for a loopback listen address", () => {
    expect(
      resolvePicaMobileHost({
        requestHostname: "pages.example",
        listenAddress: "127.0.0.1",
        networkAddresses,
      }),
    ).toBeNull();
  });

  it("falls back to the browser host for a wildcard or missing address", () => {
    for (const listenAddress of ["0.0.0.0", "::", undefined]) {
      expect(
        resolvePicaMobileHost({
          requestHostname: "[pages.example]",
          listenAddress,
          networkAddresses,
        }),
      ).toBe("pages.example");
    }
  });

  it("uses the first machine address for loopback browser hosts", () => {
    for (const requestHostname of [
      "LOCALHOST",
      "app.localhost",
      "::1",
      "127.0.0.9",
      "0.0.0.0",
    ]) {
      expect(resolvePicaMobileHost({ requestHostname, networkAddresses })).toBe(
        "10.0.0.2",
      );
    }
  });

  it("returns null when no host is usable", () => {
    expect(
      resolvePicaMobileHost({
        requestHostname: "localhost",
        networkAddresses: [],
      }),
    ).toBeNull();
  });
});
