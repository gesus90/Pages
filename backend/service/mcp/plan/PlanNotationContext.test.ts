import { describe, expect, it } from "vitest";

import {
  planNotationTarget,
  resolvedAttribute,
  targetAttribute,
  typedAttribute,
} from "./PlanNotationContext";
import { PlanNotationAttributes } from "./PlanNotationAttributes";

import type { PlanNotationContext } from "./PlanNotationContext";

/** A controlled double for a collaborator the test does not exercise. */
function double(value: unknown): never {
  return value as never;
}

function attributes(
  entries: Record<string, string>,
  issues: unknown[] = [],
): PlanNotationAttributes {
  return new PlanNotationAttributes(
    Object.entries(entries).map(([key, text]) => ({
      key,
      line: 1,
      column: 1,
      value: { kind: "identifier", text, line: 1, column: 1 },
    })),
    { nodeId: "n", location: { line: 1, column: 1 } },
    { issues: issues as never },
  );
}

const names = {
  ticket: () => ({ id: "t1" }),
  workspace: () => ({ code: "name_not_found", candidates: [] }),
  wiki: () => ({ id: "w1" }),
  remoteTarget: () => ({ id: "remote" }),
};

function context(): PlanNotationContext {
  return double({ names, planTarget: { kind: "local" } });
}

describe("resolvedAttribute", () => {
  it("reports what does not resolve", () => {
    const issues: unknown[] = [];
    const bag = attributes({ key: "x" }, issues);
    expect(
      resolvedAttribute(bag, "key", () => ({
        code: "name_ambiguous",
        candidates: [],
      })),
    ).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(resolvedAttribute(bag, "none", () => ({ id: "x" }))).toBeUndefined();
    expect(resolvedAttribute(bag, "key", () => ({ id: "ok" }))).toBe("ok");
  });
});

describe("typedAttribute", () => {
  const ctx = context();

  it.each(["text", "number", "ticket", "workspace", "wiki", "asset"] as const)(
    "gives nothing for an absent %s",
    (type) => {
      expect(
        typedAttribute(attributes({}), "k", { type, context: ctx }),
      ).toBeUndefined();
    },
  );

  it("reads every type", () => {
    const read = (
      type: "text" | "number" | "ticket" | "wiki" | "asset",
      text: string,
    ): ReturnType<typeof typedAttribute> =>
      typedAttribute(attributes({ k: text }), "k", { type, context: ctx });
    expect(read("text", "a")).toEqual({ type: "text", text: "a" });
    expect(read("number", "4")).toEqual({ type: "number", number: 4 });
    expect(read("ticket", "PG-1")).toEqual({ type: "ticket", ticketId: "t1" });
    expect(read("wiki", "Home")).toEqual({ type: "wiki", pageId: "w1" });
    expect(read("asset", "a1")).toEqual({ type: "asset", assetId: "a1" });
  });

  it("resolves a workspace", () => {
    const resolving = { names: { workspace: () => ({ id: "ws1" }) } };
    expect(
      typedAttribute(attributes({ k: "Main" }), "k", {
        type: "workspace",
        context: resolving as never,
      }),
    ).toEqual({ type: "workspace", workspaceId: "ws1" });
  });

  it("reports a bad number and an unknown workspace", () => {
    const issues: unknown[] = [];
    expect(
      typedAttribute(attributes({ k: "x" }, issues), "k", {
        type: "number",
        context: ctx,
      }),
    ).toBeUndefined();
    expect(
      typedAttribute(attributes({ k: "x" }, issues), "k", {
        type: "workspace",
        context: ctx,
      }),
    ).toBeUndefined();
    expect(issues).toHaveLength(2);
  });
});

describe("targetAttribute", () => {
  it("reads local, a remote name and the long form", () => {
    expect(targetAttribute(attributes({ target: "local" }), context())).toEqual(
      { kind: "local" },
    );
    expect(targetAttribute(attributes({ target: "box" }), context())).toEqual({
      kind: "remote",
      workspaceId: "remote",
    });
    expect(
      targetAttribute(attributes({ executionTarget: '{"a":1}' }), context()),
    ).toEqual({ a: 1 });
    expect(targetAttribute(attributes({}), context())).toBeUndefined();
  });

  it("gives nothing for an unresolved remote name", () => {
    const failing = {
      names: {
        remoteTarget: () => ({ code: "name_not_found", candidates: [] }),
      },
    };
    expect(
      targetAttribute(attributes({ target: "box" }), failing as never),
    ).toBeUndefined();
  });
});

describe("planNotationTarget", () => {
  it("takes a valid target and else the plan target", () => {
    expect(
      planNotationTarget(
        { kind: "local" },
        { planTarget: { kind: "remote", workspaceId: "w" } },
      ),
    ).toEqual({ kind: "local" });
    expect(
      planNotationTarget("junk", { planTarget: { kind: "local" } }),
    ).toEqual({ kind: "local" });
  });
});
