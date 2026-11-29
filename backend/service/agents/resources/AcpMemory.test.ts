import { beforeEach, describe, expect, it, vi } from "vitest";

import { readFile } from "node:fs/promises";

import {
  acpMemoryWaitReason,
  readAcpAvailableMemory,
  readScheduledAcpMemory,
} from "./AcpMemory";
import { acpOptions } from "./AcpAdmissionGroupTestFixture";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const readFileMock = vi.mocked(readFile);

describe("readAcpAvailableMemory", () => {
  beforeEach(() => {
    readFileMock.mockReset();
  });

  it("converts MemAvailable from kB to MiB", async () => {
    readFileMock.mockResolvedValue(
      "MemTotal: 10 kB\nMemAvailable:   2048 kB\n",
    );
    await expect(readAcpAvailableMemory()).resolves.toBe(2);
  });

  it("returns null without a MemAvailable line", async () => {
    readFileMock.mockResolvedValue("MemTotal: 10 kB\n");
    await expect(readAcpAvailableMemory()).resolves.toBeNull();
  });

  it("returns null when the file cannot be read", async () => {
    readFileMock.mockRejectedValue(new Error("missing"));
    await expect(readAcpAvailableMemory()).resolves.toBeNull();
  });
});

describe("readScheduledAcpMemory", () => {
  it("passes a valid probe through", async () => {
    await expect(readScheduledAcpMemory(async () => 5)).resolves.toBe(5);
    await expect(readScheduledAcpMemory(async () => 0)).resolves.toBe(0);
  });

  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "narrows %s to null",
    async (value) => {
      await expect(
        readScheduledAcpMemory(async () => value),
      ).resolves.toBeNull();
    },
  );

  it("returns null when the probe throws", async () => {
    await expect(
      readScheduledAcpMemory(() => Promise.reject(new Error("probe"))),
    ).resolves.toBeNull();
  });
});

describe("acpMemoryWaitReason", () => {
  it("ignores memory when memory-aware scheduling is off", () => {
    const options = acpOptions({ memoryAwareScheduling: false });
    expect(acpMemoryWaitReason(options, null)).toBeNull();
  });

  it("reports an unknown probe", () => {
    expect(acpMemoryWaitReason(acpOptions(), null)).toBe("memory_unknown");
  });

  it("holds back below the minimum and admits at it", () => {
    expect(acpMemoryWaitReason(acpOptions(), 99)).toBe("memory");
    expect(acpMemoryWaitReason(acpOptions(), 100)).toBeNull();
  });
});
