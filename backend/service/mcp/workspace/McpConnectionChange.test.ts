import { describe, expect, it } from "vitest";

import {
  confirmedHostKeyLine,
  connectionChangeQuestion,
} from "./McpConnectionChange";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

function stored(
  overrides: Record<string, unknown> = {},
): Parameters<typeof connectionChangeQuestion>[0] {
  return double({
    id: "c",
    name: "Conn",
    username: "bob",
    departmentId: "d1",
    allowedRoots: ["/srv", "/data"],
    ...overrides,
  });
}

function validated(
  overrides: Record<string, unknown> = {},
): Parameters<typeof connectionChangeQuestion>[1] {
  return double({
    username: "bob",
    departmentId: "d1",
    allowedRoots: ["/srv", "/data"],
    ...overrides,
  });
}

function workspace(path: string): Record<string, unknown> {
  return {
    id: path,
    name: `ws ${path}`,
    path,
    projectId: "p",
    projectName: "P",
  };
}

const workspaces = [
  workspace("/srv"),
  workspace("/srv/app"),
  workspace("/data/x"),
  workspace("/srvx"),
] as never as Parameters<typeof connectionChangeQuestion>[2];

describe("connectionChangeQuestion", () => {
  it("asks for nothing when nothing risky changes", () => {
    expect(
      connectionChangeQuestion(stored(), validated(), workspaces),
    ).toBeNull();
    expect(
      connectionChangeQuestion(
        stored(),
        validated({ allowedRoots: ["/data", "/srv"] }),
        workspaces,
      ),
    ).toBeNull();
    expect(
      connectionChangeQuestion(
        stored(),
        validated({ allowedRoots: ["/"] }),
        workspaces,
      ),
    ).toBeNull();
    expect(
      connectionChangeQuestion(
        stored(),
        validated({ allowedRoots: ["/srv", "/data", "/srvx"] }),
        workspaces,
      ),
    ).toBeNull();
  });

  it("names the workspaces left outside the new directories", () => {
    const question = connectionChangeQuestion(
      stored(),
      validated({ allowedRoots: ["/srv"] }),
      workspaces,
    );
    expect(question?.changes).toEqual(["allowed_roots"]);
    expect(question?.connection).toEqual({ id: "c", name: "Conn" });
    expect(question?.affectedWorkspaces.map((entry) => entry.path)).toEqual([
      "/data/x",
      "/srvx",
    ]);
    expect(question?.affectedWorkspaces[0]?.project).toEqual({
      id: "p",
      name: "P",
    });
  });

  it("falls back to the home directory when no root is configured", () => {
    const question = connectionChangeQuestion(
      stored({ allowedRoots: [] }),
      validated({ allowedRoots: ["/home/bob"] }),
      workspaces,
    );
    expect(question).toBeNull();
  });

  it("affects every workspace when the department changes", () => {
    const question = connectionChangeQuestion(
      stored(),
      validated({ departmentId: "d2", allowedRoots: ["/srv"] }),
      workspaces,
    );
    expect(question?.changes).toEqual(["allowed_roots", "department"]);
    expect(question?.affectedWorkspaces).toHaveLength(4);
    expect(
      connectionChangeQuestion(
        stored(),
        validated({ departmentId: "d2" }),
        workspaces,
      )?.changes,
    ).toEqual(["department"]);
  });
});

describe("confirmedHostKeyLine", () => {
  const key = {
    algorithm: "ssh-ed25519",
    key: "AAAA",
    fingerprint: "SHA256:x",
  };

  it("returns the key line only for the exact fingerprint", () => {
    expect(confirmedHostKeyLine({ presentedHostKey: key }, "SHA256:x")).toBe(
      "ssh-ed25519 AAAA",
    );
    expect(
      confirmedHostKeyLine({ presentedHostKey: key }, "SHA256:y"),
    ).toBeNull();
    expect(
      confirmedHostKeyLine({ presentedHostKey: null }, "SHA256:x"),
    ).toBeNull();
  });
});
