import { expect, it, vi } from "vitest";

import { requireWriterRepository } from "./AgentPlanEngineDependencies";

import type { EngineDependencies } from "./AgentPlanEngineDependencies";

const base: EngineDependencies["runs"] = {
  insert: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  find: vi.fn(),
};

it("returns a repository that offers atomic resource coordination", () => {
  const runs = Object.assign(
    { ...base },
    { reserve: vi.fn(), resourceBlocker: vi.fn() },
  );
  expect(requireWriterRepository(runs)).toBe(runs);
});

it("refuses repositories without or with only partial coordination", () => {
  const message =
    "Writable plan execution requires atomic resource coordination";
  expect(() => requireWriterRepository(base)).toThrow(message);
  expect(() =>
    requireWriterRepository(Object.assign({ ...base }, { reserve: vi.fn() })),
  ).toThrow(message);
  expect(() =>
    requireWriterRepository(
      Object.assign({ ...base }, { reserve: vi.fn(), resourceBlocker: 1 }),
    ),
  ).toThrow(message);
  expect(() =>
    requireWriterRepository(
      Object.assign({ ...base }, { reserve: "no", resourceBlocker: vi.fn() }),
    ),
  ).toThrow(message);
});
