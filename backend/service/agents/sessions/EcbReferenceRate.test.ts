import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { EcbReferenceRate } from "./EcbReferenceRate";

const files = vi.hoisted(() => ({
  readFile: vi.fn(),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
}));

vi.mock("node:fs/promises", () => files);
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const NOW = Date.parse("2026-03-10T12:00:00Z");
const DAILY_XML = `<Cube time='2026-03-10'><Cube currency="USD" rate='1.0850'/></Cube>`;

function response(text: string, status = 200): Response {
  return new Response(text, { status });
}

function stored(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    usdPerEur: 1.1,
    date: "2026-03-09",
    fetchedAt: "2026-03-10T11:00:00.000Z",
    ...overrides,
  });
}

function missingFile(): Error & { code: string } {
  return Object.assign(new Error("missing"), { code: "ENOENT" });
}

function rateWith(
  fetchRates: typeof fetch,
  now: () => number = () => NOW,
): EcbReferenceRate {
  return new EcbReferenceRate("/data/ecb/rate.json", {
    fetch: fetchRates,
    now,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  files.readFile.mockRejectedValue(missingFile());
  files.mkdir.mockResolvedValue(undefined);
  files.writeFile.mockResolvedValue(undefined);
  files.rename.mockResolvedValue(undefined);
});

describe("EcbReferenceRate", () => {
  it("reads the daily rate and keeps it in the file", async () => {
    const fetchRates = vi.fn().mockResolvedValue(response(DAILY_XML));
    const rate = await rateWith(fetchRates).current();
    expect(rate).toEqual({ usdPerEur: 1.085, date: "2026-03-10" });
    expect(files.mkdir).toHaveBeenCalledWith("/data/ecb", { recursive: true });
    expect(files.writeFile).toHaveBeenCalledWith(
      "/data/ecb/rate.json.pending",
      expect.stringContaining('"usdPerEur":1.085'),
      { mode: 0o600 },
    );
    expect(files.rename).toHaveBeenCalledWith(
      "/data/ecb/rate.json.pending",
      "/data/ecb/rate.json",
    );
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("uses a fresh kept rate without a network read", async () => {
    files.readFile.mockResolvedValue(stored());
    const fetchRates = vi.fn();
    const ecb = rateWith(fetchRates);
    expect(await ecb.current()).toEqual({
      usdPerEur: 1.1,
      date: "2026-03-09",
    });
    await ecb.current();
    expect(fetchRates).not.toHaveBeenCalled();
    expect(files.readFile).toHaveBeenCalledTimes(1);
  });

  it("never replaces a kept rate of a later working day", async () => {
    files.readFile.mockResolvedValue(
      stored({ date: "2026-03-11", fetchedAt: "2026-03-09T00:00:00.000Z" }),
    );
    const fetchRates = vi.fn().mockResolvedValue(response(DAILY_XML));
    expect(await rateWith(fetchRates).current()).toEqual({
      usdPerEur: 1.1,
      date: "2026-03-11",
    });
    expect(files.writeFile).toHaveBeenCalledTimes(1);
  });

  it("offers no rate older than a week", async () => {
    files.readFile.mockResolvedValue(stored({ date: "2026-03-01" }));
    expect(await rateWith(vi.fn()).current()).toBeNull();
  });

  it("logs a failed response and retries only after an hour", async () => {
    let now = NOW;
    const fetchRates = vi.fn().mockResolvedValue(response("", 503));
    const ecb = rateWith(fetchRates, () => now);
    expect(await ecb.current()).toBeNull();
    expect(logCaughtError).toHaveBeenCalledWith(
      "EcbReferenceRate",
      expect.any(Error),
      "warn",
    );
    await ecb.current();
    expect(fetchRates).toHaveBeenCalledTimes(1);
    now += 3_600_001;
    await ecb.current();
    expect(fetchRates).toHaveBeenCalledTimes(2);
  });

  it("logs a file without a US dollar rate", async () => {
    const fetchRates = vi.fn().mockResolvedValue(response("<Cube/>"));
    expect(await rateWith(fetchRates).current()).toBeNull();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "a negative rate",
      `<Cube time='2026-03-10'><Cube currency='USD' rate='0'/>`,
    ],
    [
      "an impossible day",
      `<Cube time='2026-13-45'><Cube currency='USD' rate='1.1'/>`,
    ],
    ["a missing day", `<Cube currency='USD' rate='1.1'/>`],
  ])("rejects %s", async (label, xml) => {
    const fetchRates = vi.fn().mockResolvedValue(response(xml));
    expect(await rateWith(fetchRates).current()).toBeNull();
    expect(files.writeFile).not.toHaveBeenCalled();
  });
});

describe("EcbReferenceRate, part 2", () => {
  it.each([
    ["unreadable JSON", "{"],
    ["a non-numeric rate", stored({ usdPerEur: "abc" })],
    ["a numeric rate that is not finite", stored({ usdPerEur: null })],
    ["a rate of zero", stored({ usdPerEur: 0 })],
    ["a malformed date", stored({ date: "yesterday" })],
    ["a missing date", stored({ date: 5 })],
    ["a missing fetch time", stored({ fetchedAt: 5 })],
    ["an invalid fetch time", stored({ fetchedAt: "never" })],
  ])("ignores a file with %s and reads again", async (label, content) => {
    files.readFile.mockResolvedValue(content);
    const fetchRates = vi.fn().mockResolvedValue(response(DAILY_XML));
    expect(await rateWith(fetchRates).current()).toEqual({
      usdPerEur: 1.085,
      date: "2026-03-10",
    });
    expect(fetchRates).toHaveBeenCalledTimes(1);
  });

  it("accepts a stored rate given as text", async () => {
    files.readFile.mockResolvedValue(stored({ usdPerEur: "1.2" }));
    expect(await rateWith(vi.fn()).current()).toEqual({
      usdPerEur: 1.2,
      date: "2026-03-09",
    });
  });

  it("logs a file read failure other than a missing file", async () => {
    files.readFile.mockRejectedValue(new Error("denied"));
    const fetchRates = vi.fn().mockResolvedValue(response(DAILY_XML));
    await rateWith(fetchRates).current();
    expect(logCaughtError).toHaveBeenCalledWith(
      "EcbReferenceRate",
      expect.objectContaining({ message: "denied" }),
      "warn",
    );
  });

  it("coalesces concurrent calls", async () => {
    const fetchRates = vi.fn().mockResolvedValue(response(DAILY_XML));
    const ecb = rateWith(fetchRates);
    await Promise.all([ecb.current(), ecb.current()]);
    expect(fetchRates).toHaveBeenCalledTimes(1);
  });

  it("uses the global clock and network by default", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const globalFetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(response(DAILY_XML));
    try {
      const rate = await new EcbReferenceRate("/data/ecb/rate.json").current();
      expect(rate?.date).toBe("2026-03-10");
      expect(globalFetch).toHaveBeenCalledWith(
        expect.stringContaining("eurofxref-daily.xml"),
        expect.anything(),
      );
    } finally {
      globalFetch.mockRestore();
      vi.useRealTimers();
    }
  });
});
