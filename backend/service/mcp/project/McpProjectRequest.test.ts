import { expect, it } from "vitest";

import {
  MAXIMUM_MCP_PROJECT_ICON_BYTES,
  McpProjectRequest,
} from "./McpProjectRequest";

function invalid(action: () => unknown): void {
  expect(action).toThrowError(
    expect.objectContaining({ code: "invalid_request" }),
  );
}

const gitHub = {
  repoUrl: "https://github.com/owner/repo",
  syncIssues: true,
  syncStatus: true,
  syncComments: false,
  syncPullRequests: false,
  syncCommits: false,
  syncDirection: "push",
  syncIntervalMinutes: 15,
};

it("reads the overview query", () => {
  expect(McpProjectRequest.overview(new URLSearchParams())).toEqual({
    isArchived: false,
  });
  expect(McpProjectRequest.overview(new URLSearchParams("archived=1"))).toEqual(
    { isArchived: true },
  );
  invalid(() => McpProjectRequest.overview(new URLSearchParams("archived=0")));
  invalid(() =>
    McpProjectRequest.overview(new URLSearchParams("archived=1&archived=1")),
  );
});

it("validates the creation body", () => {
  expect(McpProjectRequest.create({ name: " Name " })).toEqual({
    name: "Name",
  });
  invalid(() => McpProjectRequest.create({ name: "" }));
  invalid(() => McpProjectRequest.create({ name: "a", extra: 1 }));
});

it("validates a patch", () => {
  expect(
    McpProjectRequest.patch({ startDate: "2026-02-28", manager: null }),
  ).toEqual({ startDate: "2026-02-28", manager: null });
  invalid(() => McpProjectRequest.patch({}));
  invalid(() => McpProjectRequest.patch({ startDate: "2026-02-30" }));
  invalid(() => McpProjectRequest.patch({ startDate: "26-02-03" }));
});

it("validates member, goal and event bodies", () => {
  expect(McpProjectRequest.member({ role: "viewer" })).toEqual({
    role: "viewer",
  });
  expect(McpProjectRequest.goalCreate({ title: " Goal " })).toEqual({
    title: "Goal",
  });
  expect(McpProjectRequest.goalUpdate({ isDone: true })).toEqual({
    isDone: true,
  });
  expect(
    McpProjectRequest.eventCreate({
      title: "Kickoff",
      date: "2026-03-01",
      time: "09:30",
    }),
  ).toMatchObject({ time: "09:30" });
  invalid(() => McpProjectRequest.member({ role: "boss" }));
  invalid(() =>
    McpProjectRequest.eventCreate({
      title: "a",
      date: "2026-03-01",
      time: "25:00",
    }),
  );
});

it("validates the GitHub bodies", () => {
  expect(McpProjectRequest.gitHub(gitHub)).toEqual(gitHub);
  invalid(() =>
    McpProjectRequest.gitHub({ ...gitHub, syncIntervalMinutes: 7 }),
  );
  invalid(() => McpProjectRequest.gitHub({ ...gitHub, repoUrl: "http://x" }));
  expect(McpProjectRequest.gitHubSwitch({ syncEnabled: false })).toEqual({
    syncEnabled: false,
  });
  invalid(() => McpProjectRequest.gitHubSwitch({}));
});

it("validates the confirmation and the empty body", () => {
  expect(McpProjectRequest.confirmation({})).toEqual({});
  expect(McpProjectRequest.confirmation({ confirmed: true })).toEqual({
    confirmed: true,
  });
  invalid(() => McpProjectRequest.confirmation({ confirmed: false }));
  expect(McpProjectRequest.empty({})).toBeUndefined();
  invalid(() => McpProjectRequest.empty({ a: 1 }));
});

it("decodes an icon", () => {
  const icon = McpProjectRequest.icon({
    mimeType: "image/png",
    dataBase64: Buffer.from("png-bytes").toString("base64"),
  });

  expect(icon.mimeType).toBe("image/png");
  expect(icon.data.toString()).toBe("png-bytes");
});

it("rejects an icon with a wrong length, no bytes or too many bytes", () => {
  invalid(() =>
    McpProjectRequest.icon({ mimeType: "image/png", dataBase64: "abc" }),
  );
  invalid(() =>
    McpProjectRequest.icon({ mimeType: "image/png", dataBase64: "====" }),
  );
  invalid(() =>
    McpProjectRequest.icon({
      mimeType: "image/png",
      dataBase64: Buffer.alloc(MAXIMUM_MCP_PROJECT_ICON_BYTES + 1).toString(
        "base64",
      ),
    }),
  );
  invalid(() =>
    McpProjectRequest.icon({ mimeType: "image/gif", dataBase64: "AAAA" }),
  );
});
