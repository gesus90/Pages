import { describe, expect, it, vi } from "vitest";

import { WikiService } from "./WikiService";

import type { PermissionService } from "@/backend/auth/PermissionService";
import type { WikiFileStore } from "@/backend/storage/WikiFileStore";
import type { WikiRepository } from "@/backend/database/repositories/WikiRepository";
import type { ProjectService } from "@/backend/service/ProjectService";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => {
  type Recorder = Record<string, ReturnType<typeof vi.fn>>;
  const instances = new Map<string, Recorder>();

  /** Builds a class whose methods are cached spies that answer with their own name. */
  function recorder(name: string): new (...args: unknown[]) => object {
    return class {
      public constructor() {
        const methods: Recorder = {};
        instances.set(name, methods);
        return new Proxy(this, {
          get: (...parameters: [object, string | symbol]) => {
            const property = parameters[1];
            if (typeof property !== "string") return undefined;
            methods[property] ??= vi.fn(async () => `${name}.${property}`);
            return methods[property];
          },
        });
      }
    };
  }

  return { instances, recorder };
});

vi.mock("@/backend/database/CallTransaction", () => ({
  afterCallCommit: vi.fn(async (work: () => Promise<void>) => work()),
}));

vi.mock("./wiki/WikiAccess", () => ({
  WikiAccess: mocks.recorder("access"),
}));
vi.mock("./wiki/WikiAttachmentService", () => ({
  WikiAttachmentService: mocks.recorder("attachments"),
}));
vi.mock("./wiki/WikiCommentService", () => ({
  WikiCommentService: mocks.recorder("comments"),
}));
vi.mock("./wiki/WikiCoverService", () => ({
  WikiCoverService: mocks.recorder("covers"),
}));
vi.mock("./wiki/WikiFeedService", () => ({
  WikiFeedService: mocks.recorder("feed"),
}));
vi.mock("./wiki/WikiChoiceService", () => ({
  WikiChoiceService: mocks.recorder("choices"),
}));
vi.mock("./wiki/WikiMaintenanceService", () => ({
  WikiMaintenanceService: mocks.recorder("maintenance"),
}));
vi.mock("./wiki/WikiMoveService", () => ({
  WikiMoveService: mocks.recorder("moves"),
}));
vi.mock("./wiki/WikiPageService", () => ({
  WikiPageService: mocks.recorder("pages"),
}));
vi.mock("./wiki/WikiReadService", () => ({
  WikiReadService: mocks.recorder("reads"),
}));
vi.mock("./wiki/WikiSearchService", () => ({
  WikiSearchService: mocks.recorder("searches"),
}));
vi.mock("./wiki/WikiSettingsService", () => ({
  WikiSettingsService: mocks.recorder("settings"),
}));
vi.mock("./wiki/WikiTrashService", () => ({
  WikiTrashService: mocks.recorder("trash"),
}));
vi.mock("./wiki/WikiVersionService", () => ({
  WikiVersionService: mocks.recorder("versions"),
}));

const ACTOR = { id: "actor" } as unknown as User;

/** Builds the facade over recording sub-services. */
function createService(): WikiService {
  return new WikiService(
    {} as unknown as WikiRepository,
    {} as unknown as ProjectService,
    {} as unknown as PermissionService,
    {} as unknown as WikiFileStore,
  );
}

type Delegation = readonly [
  facade: string,
  args: readonly unknown[],
  service: string,
  method: string,
];

const DELEGATIONS: readonly Delegation[] = [
  ["read", [ACTOR, "p"], "reads", "read"],
  ["view", [ACTOR, "p"], "reads", "view"],
  ["canView", [ACTOR, "p"], "reads", "canView"],
  ["navigation", [ACTOR], "reads", "navigation"],
  ["home", [ACTOR], "reads", "home"],
  ["templates", [ACTOR], "reads", "templates"],
  ["setFavorite", [ACTOR, "p", true], "reads", "setFavorite"],
  ["setExpanded", [ACTOR, "p", true], "reads", "setExpanded"],
  ["anchorChoices", [ACTOR, "p"], "choices", "anchorChoices"],
  ["ownerCandidates", [ACTOR], "choices", "ownerCandidates"],
  ["search", [ACTOR, { query: "q" }], "searches", "search"],
  ["references", [ACTOR, "q"], "searches", "references"],
  ["linkTitles", [ACTOR, ["a"]], "searches", "linkTitles"],
  ["ticketSummaries", [ACTOR, ["K-1"]], "searches", "ticketSummaries"],
  ["backlinks", [ACTOR, "p"], "searches", "backlinks"],
  ["create", [ACTOR, { title: "t" }], "pages", "create"],
  ["update", [ACTOR, "p", { title: "t" }], "pages", "update"],
  ["duplicate", [ACTOR, "p", { withChildren: true }], "pages", "duplicate"],
  ["setAnchors", [ACTOR, "p", []], "pages", "setAnchors"],
  ["setCover", [ACTOR, "p", "c"], "covers", "setCover"],
  ["setCurrentUntil", [ACTOR, "p", null], "pages", "setCurrentUntil"],
  ["setOwner", [ACTOR, "p", "o"], "pages", "setOwner"],
  ["move", [ACTOR, "p", { parentId: null }], "moves", "move"],
  ["previewMove", [ACTOR, "p", { parentId: null }], "moves", "preview"],
  ["delete", [ACTOR, "p"], "trash", "delete"],
  ["previewDelete", [ACTOR, "p"], "trash", "previewDelete"],
  ["previewPurge", [ACTOR, "p"], "trash", "previewPurge"],
  ["listTrash", [ACTOR], "trash", "list"],
  ["restore", [ACTOR, "p"], "trash", "restore"],
  ["findPlaceholder", [ACTOR, "p"], "trash", "findPlaceholder"],
  ["listPlaceholders", [ACTOR, "o"], "trash", "listPlaceholders"],
  ["countPrivatePages", [ACTOR], "trash", "countPrivatePages"],
  ["listAllPlaceholders", [ACTOR], "trash", "listAllPlaceholders"],
  [
    "deletePrivateAsAdministrator",
    [ACTOR, "p"],
    "trash",
    "deletePrivateAsAdministrator",
  ],
  ["listVersions", [ACTOR, "p"], "versions", "list"],
  ["getVersion", [ACTOR, "p", "v"], "versions", "get"],
  ["restoreVersion", [ACTOR, "p", "v"], "pages", "restoreVersion"],
  ["updateSettings", [ACTOR, { a: 1 }], "settings", "update"],
  ["listComments", [ACTOR, "p"], "comments", "list"],
  ["getComment", [ACTOR, "c"], "comments", "get"],
  ["addComment", [ACTOR, "p", { body: "b" }], "comments", "add"],
  ["editComment", [ACTOR, "c", "b"], "comments", "edit"],
  ["removeComment", [ACTOR, "c"], "comments", "remove"],
  ["resolveComment", [ACTOR, "c", true], "comments", "resolve"],
  ["forMe", [ACTOR], "feed", "forMe"],
  ["markFeedRead", [ACTOR], "feed", "markRead"],
  ["uploadAttachment", [ACTOR, "p", { name: "f" }], "attachments", "upload"],
  ["listAttachments", [ACTOR, "p"], "attachments", "list"],
  ["openAttachment", [ACTOR, "a"], "attachments", "open"],
  ["removeAttachment", [ACTOR, "a"], "attachments", "remove"],
];

describe("WikiService", () => {
  it.each(DELEGATIONS)(
    "%s delegates to the responsible service",
    async (facade, args, service, method) => {
      const wiki = createService();
      const target = Reflect.get(wiki, facade) as (
        ...input: unknown[]
      ) => Promise<unknown>;

      const result = await target.apply(wiki, [...args]);

      expect(result).toBe(`${service}.${method}`);
      expect(mocks.instances.get(service)?.[method]).toHaveBeenCalledWith(
        ...args,
      );
    },
  );

  it("reads the settings and runs the maintenance without an actor", async () => {
    const wiki = createService();

    expect(await wiki.getSettings()).toBe("settings.get");
    expect(await wiki.runMaintenance()).toBe("maintenance.run");
  });

  it("removes the files of a purged page after the purge", async () => {
    const wiki = createService();
    await wiki.purge(ACTOR, "p");

    expect(mocks.instances.get("trash")?.purge).toHaveBeenCalledWith(
      ACTOR,
      "p",
    );
    expect(
      mocks.instances.get("attachments")?.removeFiles,
    ).toHaveBeenCalledWith("trash.purge");
  });
});
