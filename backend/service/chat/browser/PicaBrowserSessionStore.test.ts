import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { PicaBrowserSessionStore } from "./PicaBrowserSessionStore";

import type { PicaBrowserStorageState } from "./PicaBrowserSession";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const root = pagesTempDirectory("pica-browser-session-store-test");
let directory = "";

beforeAll(async () => {
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "run-"));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function storeOf(name: string): PicaBrowserSessionStore {
  return new PicaBrowserSessionStore(
    path.join(directory, name),
    Buffer.from("instance-key"),
  );
}

function stateOf(origin = "https://a.example"): PicaBrowserStorageState {
  return {
    cookies: [
      {
        name: "s",
        value: "v",
        domain: "d.example",
        path: "/",
        expires: 1,
        httpOnly: true,
        secure: true,
        sameSite: "None",
      },
      {
        name: "c",
        value: "v",
        domain: ".b.example",
        path: "/",
        expires: 1,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ],
    origins: [{ origin, localStorage: [{ name: "k", value: "v" }] }],
  };
}

it("saves, lists, reads and removes sessions", async () => {
  const store = storeOf("roundtrip");
  expect(await store.list("u1")).toEqual([]);
  const entry = await store.save("u1", "zeta", stateOf());
  expect(entry.origins).toEqual([
    "https://a.example",
    "https://d.example",
    "http://b.example",
  ]);
  await store.save("u1", "alpha", stateOf());
  await store.save("u1", "alpha", stateOf("https://c.example"));
  const listed = await store.list("u1");
  expect(listed.map((item) => item.name)).toEqual(["alpha", "zeta"]);
  expect(await store.read("u1", "alpha")).toEqual(stateOf("https://c.example"));
  await store.remove("u1", "alpha");
  await store.remove("u1", "alpha");
  expect((await store.list("u1")).map((item) => item.name)).toEqual(["zeta"]);
});

it("refuses an unsafe person id", async () => {
  const store = storeOf("unsafe");
  await expect(store.list("../x")).rejects.toThrow("SESSION_DENIED");
});

it("refuses too large states", async () => {
  const store = storeOf("large");
  const state = stateOf();
  const large = {
    ...state,
    origins: [
      {
        origin: "https://a.example",
        localStorage: [{ name: "k", value: "x".repeat(1024 * 1024) }],
      },
    ],
  };
  await expect(store.save("u1", "big", large)).rejects.toThrow(
    "RESOURCE_LIMIT",
  );
});

it("limits the number of sessions per person but allows replacing", async () => {
  const store = storeOf("count");
  for (let index = 0; index < 20; index += 1)
    await store.save("u1", `s${index}`, stateOf());
  await expect(store.save("u1", "extra", stateOf())).rejects.toThrow(
    "RESOURCE_LIMIT",
  );
  await expect(store.save("u1", "s3", stateOf())).resolves.toBeDefined();
});

it("answers unknown, foreign and damaged sessions as not found", async () => {
  const store = storeOf("damaged");
  await expect(store.read("u1", "none")).rejects.toThrow("SESSION_NOT_FOUND");
  await store.save("u1", "one", stateOf());
  await store.save("u2", "one", stateOf());
  const personDirectory = path.join(directory, "damaged", "u1");
  const [fileName] = await readdir(personDirectory);
  const file = path.join(personDirectory, fileName ?? "");
  const foreign = path.join(directory, "damaged", "u2", fileName ?? "");
  const { readFile } = await import("node:fs/promises");
  const copy = await readFile(foreign, "utf8");
  await writeFile(file, copy);
  await expect(store.read("u1", "one")).rejects.toThrow("SESSION_NOT_FOUND");
  const envelope = JSON.parse(copy) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...envelope, name: "other" }));
  await expect(store.read("u1", "one")).rejects.toThrow("SESSION_NOT_FOUND");
  await writeFile(file, "not json");
  await expect(store.read("u1", "one")).rejects.toThrow("SESSION_NOT_FOUND");
  expect(await store.list("u1")).toEqual([]);
});

it("rejects an envelope whose plain text is no state", async () => {
  const store = storeOf("shape");
  await store.save("u1", "one", stateOf());
  const personDirectory = path.join(directory, "shape", "u1");
  const [fileName] = await readdir(personDirectory);
  const file = path.join(personDirectory, fileName ?? "");
  const { readFile } = await import("node:fs/promises");
  const envelope = JSON.parse(await readFile(file, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(file, JSON.stringify({ ...envelope, tag: "AAAA" }));
  await expect(store.read("u1", "one")).rejects.toThrow("SESSION_NOT_FOUND");
});
