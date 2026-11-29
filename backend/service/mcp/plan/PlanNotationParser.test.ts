import { describe, expect, it } from "vitest";

import { readPlanNotationDocument } from "./PlanNotationParser";

function failure(source: string): unknown {
  try {
    readPlanNotationDocument(source);
  } catch (error: unknown) {
    return error;
  }
  throw new Error("expected a failure");
}

function code(source: string): unknown {
  return (failure(source) as { issues: { code: string }[] }).issues[0]?.code;
}

describe("readPlanNotationDocument", () => {
  it("reads a full document", () => {
    const document = readPlanNotationDocument(`
      digraph "Plan" {
        name = "x"; usage=private
        a [type=start, x=1; y="2"] [z=3];
        b;
        a -> b -> c [in=condition];
        subgraph cluster_g { type=group; d [type=agent] }
      }`);
    expect(document.name).toBe("Plan");
    const kinds = document.statements.map((statement) => statement.kind);
    expect(kinds).toEqual([
      "assignment",
      "assignment",
      "node",
      "node",
      "edge",
      "subgraph",
    ]);
    const node = document.statements[2];
    expect(node?.kind === "node" && node.attributes.length).toBe(4);
    const subgraph = document.statements[5];
    expect(subgraph).toMatchObject({ kind: "subgraph", id: "g" });
    const edge = document.statements[4];
    expect(edge?.kind === "edge" && edge.endpoints.length).toBe(3);
  });

  it("reads an anonymous digraph", () => {
    expect(readPlanNotationDocument("DiGraph { }").name).toBeNull();
  });

  it.each([
    ["strict digraph {}", "unsupported_element"],
    ["graph {}", "unsupported_element"],
    ["foo {}", "syntax"],
    ["digraph { } x", "syntax"],
    ["digraph { a", "syntax"],
    ["digraph { a [b=] }", "syntax"],
    ["digraph { a [b c] }", "syntax"],
    ["digraph { a [b=c }", "syntax"],
    ["digraph { = }", "syntax"],
    ["digraph { a -> }", "syntax"],
    ["digraph { a = node }", "syntax"],
    ["digraph { node [a=b] }", "unsupported_element"],
    ["digraph { edge }", "unsupported_element"],
    ["digraph { graph }", "unsupported_element"],
    ["digraph { { a } }", "unsupported_element"],
    ["digraph { a -- b }", "unsupported_element"],
    ["digraph { a:p }", "unsupported_element"],
    ["digraph { a -> b -- c }", "unsupported_element"],
    ["digraph { a -> b:p }", "unsupported_element"],
    ["digraph { a -> subgraph x {} }", "unsupported_element"],
    ["digraph { a -> { b } }", "unsupported_element"],
    ["digraph { subgraph { } }", "unsupported_element"],
    ["digraph { subgraph other { } }", "unsupported_element"],
    ["digraph { subgraph cluster_ { } }", "unsupported_element"],
    ["digraph { subgraph cluster_a  }", "syntax"],
    ["digraph <b> { }", "unsupported_element"],
  ])("refuses %j with %s", (source, expected) => {
    expect(code(source)).toBe(expected);
  });
});
