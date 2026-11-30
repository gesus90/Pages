import { execFile } from "node:child_process";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  expandedPlanWriteResources,
  isConcretePlanWriterResource,
  planWriterResourcesCollide,
} from "./AgentPlanWriterResources";

vi.mock("node:child_process", () => {
  const execFileMock = vi.fn();
  Object.defineProperty(
    execFileMock,
    Symbol.for("nodejs.util.promisify.custom"),
    {
      value: (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          execFileMock(...args, (error: unknown, stdout: unknown) =>
            error ? reject(error) : resolve(stdout),
          );
        }),
    },
  );
  return { execFile: execFileMock };
});

interface Reply {
  error?: object;
  stdout?: string;
}

function replyWith(replies: readonly Reply[]): void {
  const queue = [...replies];
  vi.mocked(execFile).mockImplementation(((...args: unknown[]): void => {
    const callback = args[args.length - 1] as (
      error: unknown,
      result?: unknown,
    ) => void;
    const reply = queue.shift() ?? {};
    if (reply.error) callback(reply.error);
    else callback(null, { stdout: reply.stdout ?? "", stderr: "" });
  }) as never);
}

beforeEach(() => {
  vi.mocked(execFile).mockReset();
});

describe("expandedPlanWriteResources", () => {
  it("keeps keys that are not local directories", async () => {
    expect(await expandedPlanWriteResources(["remote-workspace:a"])).toEqual([
      "remote-workspace:a",
    ]);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("adds a Git branch identity", async () => {
    replyWith([{ stdout: "/repo/.git\n" }, { stdout: "refs/heads/main\n" }]);
    const result = await expandedPlanWriteResources(["local-directory:/repo"]);
    expect(result).toHaveLength(2);
    expect(result[1]).toMatch(/^local-git-branch:[0-9a-f]{64}$/u);
  });

  it.each([
    [{ code: "ENOENT" }],
    [{ code: 1, stderr: "" }],
    [{ code: 128, stderr: "fatal: not a git repository" }],
  ])("keeps the path for a non-branch directory %j", async (error) => {
    replyWith([{ error }]);
    expect(await expandedPlanWriteResources(["local-directory:/x"])).toEqual([
      "local-directory:/x",
    ]);
  });

  it.each([
    [new Error("plain")],
    ["text"],
    [{ message: "no code" }],
    [{ code: 1, stderr: "boom" }],
    [{ code: 128, stderr: 5 }],
    [{ code: 128 }],
    [{ code: 2 }],
  ])("rejects an unverifiable directory %j", async (error) => {
    replyWith([{ error: error as object }]);
    await expect(
      expandedPlanWriteResources(["local-directory:/x"]),
    ).rejects.toThrow("Local writer Git resource could not be verified");
  });
});

describe("planWriterResourcesCollide", () => {
  it("collides equal keys", () => {
    expect(planWriterResourcesCollide("a", "a")).toBe(true);
  });

  it("does not collide other resource kinds", () => {
    expect(planWriterResourcesCollide("local-directory:/a", "b")).toBe(false);
    expect(planWriterResourcesCollide("b", "local-directory:/a")).toBe(false);
  });

  it("collides parent and child directories", () => {
    expect(
      planWriterResourcesCollide("local-directory:/a/", "local-directory:/a/b"),
    ).toBe(true);
    expect(
      planWriterResourcesCollide("local-directory:/a/b", "local-directory:/a"),
    ).toBe(true);
  });

  it("does not collide siblings", () => {
    expect(
      planWriterResourcesCollide("local-directory:/a", "local-directory:/ab"),
    ).toBe(false);
  });
});

describe("isConcretePlanWriterResource", () => {
  it.each([
    ["local-directory:/a", true],
    ["local-git-branch:x", true],
    ["remote-workspace:x", true],
    ["workspace-1", false],
  ])("classifies %s", (key, expected) => {
    expect(isConcretePlanWriterResource(key)).toBe(expected);
  });
});
