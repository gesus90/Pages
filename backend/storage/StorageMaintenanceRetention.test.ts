import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  lutimes,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import * as logger from "@/backend/logging/Logger";

import type {
  RunScratchSweep,
  StorageMaintenanceOptions,
} from "./StorageMaintenance";

vi.mock("./ProviderSessionMaintenance", () => ({
  maintainProviderSessions: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./SharedEnvironmentMaintenance", () => ({
  pruneSharedStore: vi.fn().mockResolvedValue(undefined),
  pruneOldBrowsers: vi.fn().mockResolvedValue(undefined),
}));

import { StorageMaintenance } from "./StorageMaintenance";

const NOW = 10000;
let directory = "";

function maintenance(
  overrides: Partial<StorageMaintenanceOptions>,
): StorageMaintenance {
  return new StorageMaintenance({
    dataDirectory: path.join(directory, "data"),
    pagesDirectory: directory,
    repository: {
      whileIdle: async (work) => work(),
      daily: async (now, work) => work(),
      claimMeasurement: async () => false,
      warning: async () => null,
    },
    events: { publish: vi.fn() },
    readWarningBytes: async () => undefined,
    tempRetentionMs: 2000,
    retentionMs: 3000,
    activeJobIds: () => new Set(),
    ...overrides,
  });
}

async function age(location: string, milliseconds: number): Promise<void> {
  await utimes(location, milliseconds / 1000, milliseconds / 1000);
}

async function names(location: string): Promise<string[]> {
  return (await readdir(location)).sort();
}

beforeEach(async () => {
  const root = pagesTempDirectory("storage-maintenance-retention-tests");
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "case-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

it("keeps old folders that are, or hold, a folder of an unfinished run", async () => {
  const temp = path.join(directory, "tmp");
  const jobs = path.join(temp, "jobs");
  const outside = path.join(directory, "outside");
  const folders = [
    path.join(temp, "run-keep%2F1"),
    path.join(temp, "holder", "plain", "deeper", "run-keep"),
    path.join(temp, "holder", "stale"),
    path.join(temp, "plainOnly", "empty"),
    path.join(temp, "tooDeep", "a", "b", "c", "run-keep"),
    path.join(jobs, "run-keep-job"),
    path.join(jobs, "expired"),
    outside,
  ];
  for (const folder of folders) await mkdir(folder, { recursive: true });
  await writeFile(path.join(temp, "holder", "file"), "x");
  await writeFile(path.join(temp, "plainOnly", "file"), "x");
  await symlink(outside, path.join(temp, "plainOnly", "link"));
  await symlink(outside, path.join(temp, "holder", "link"));
  for (const folder of [
    ...folders,
    path.join(temp, "holder"),
    path.join(temp, "plainOnly"),
    path.join(temp, "holder", "plain"),
    path.join(temp, "holder", "plain", "deeper"),
    path.join(temp, "tooDeep"),
    path.join(temp, "tooDeep", "a"),
    path.join(temp, "tooDeep", "a", "b"),
    path.join(temp, "tooDeep", "a", "b", "c"),
    jobs,
  ])
    await age(folder, 1000);
  await age(path.join(temp, "holder", "file"), 1000);
  await age(path.join(temp, "plainOnly", "file"), 1000);
  await lutimes(path.join(temp, "plainOnly", "link"), 1, 1);
  await lutimes(path.join(temp, "holder", "link"), 1, 1);

  await maintenance({ retainedIds: async () => new Set(["run-keep"]) }).run(
    NOW,
  );

  expect(await names(temp)).toEqual(["holder", "jobs", "run-keep%2F1"]);
  expect(await names(path.join(temp, "holder"))).toEqual([
    "file",
    "link",
    "plain",
  ]);
  expect(await names(jobs)).toEqual(["run-keep-job"]);
});

it("sweeps idle run scratch by the record of each run and skips foreign entries", async () => {
  const error = vi.spyOn(logger, "logCaughtError").mockImplementation(() => {});
  const root = path.join(directory, "scratch");
  const outside = path.join(directory, "outside");
  const folders = ["run-gone", "run-keep", "run-bad", "run-new", "a b"];
  for (const name of folders)
    await mkdir(path.join(root, name), { recursive: true });
  await mkdir(outside);
  await age(outside, 1000);
  await writeFile(path.join(root, "stray"), "x");
  await symlink(outside, path.join(root, "link"));
  for (const name of folders) await age(path.join(root, name), 1000);
  await age(path.join(root, "run-new"), 9000);
  const isRemovable = vi.fn<RunScratchSweep["isRemovable"]>(async (runId) => {
    if (runId === "run-bad") throw new Error("unreadable");
    return runId === "run-gone";
  });

  await maintenance({ runScratch: { root, isRemovable } }).run(NOW);

  expect(await names(root)).toEqual([
    "a b",
    "link",
    "run-bad",
    "run-keep",
    "run-new",
    "stray",
  ]);
  expect(isRemovable.mock.calls.map(([runId]) => runId).sort()).toEqual([
    "run-bad",
    "run-gone",
    "run-keep",
  ]);
  expect(isRemovable).toHaveBeenCalledWith("run-gone", 7000);
  expect(error).toHaveBeenCalledTimes(1);
});

it("leaves a missing, linked or plain-file scratch root alone", async () => {
  const isRemovable = vi.fn<RunScratchSweep["isRemovable"]>();
  const target = path.join(directory, "target");
  await mkdir(path.join(target, "run-gone"), { recursive: true });
  await age(path.join(target, "run-gone"), 1000);
  await writeFile(path.join(directory, "file"), "x");
  await symlink(target, path.join(directory, "linked"));
  for (const name of ["missing", "file", "linked"])
    await maintenance({
      runScratch: { root: path.join(directory, name), isRemovable },
    }).run(NOW);
  expect(isRemovable).not.toHaveBeenCalled();
  expect(await names(target)).toEqual(["run-gone"]);
});
