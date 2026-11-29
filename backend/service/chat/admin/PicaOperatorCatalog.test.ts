import { expect, it } from "vitest";

import {
  isPicaCriticalOperation,
  picaOperatorEntries,
} from "./PicaOperatorCatalog";

it("treats confirmed and member removal operations as critical", () => {
  expect(isPicaCriticalOperation("admin.groups.delete")).toBe(true);
  expect(isPicaCriticalOperation("projects.member.remove")).toBe(true);
  expect(isPicaCriticalOperation("projects.read")).toBe(false);
});

it("lists unique operations without native, plan, automation or calendar ones", () => {
  const all = picaOperatorEntries(new Set());
  const names = all.map((entry) => entry.operation);

  expect(all.length).toBeGreaterThan(0);
  expect(new Set(names).size).toBe(names.length);
  expect(
    names.some((name) => /^(plans|automations|calendar)\./u.test(name)),
  ).toBe(false);
  expect(all.some((entry) => entry.isWrite)).toBe(true);
  expect(all.some((entry) => !entry.isWrite)).toBe(true);

  const [first] = names;
  const reduced = picaOperatorEntries(new Set([first]));
  expect(reduced.map((entry) => entry.operation)).not.toContain(first);
});
