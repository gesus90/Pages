import { describe, expect, it, vi } from "vitest";

import { ProjectManagementDeniedError } from "@/backend/error/ProjectErrors";

import { hashIntegrationToken } from "./ProjectService";
import {
  ACTOR,
  createProjectServiceFixture,
} from "./ProjectServiceTestFixture";

const state = vi.hoisted(() => ({
  account: { userId: "actor-1" },
  canWrite: true,
}));

vi.mock("./management/ManagementMembershipPolicy", () => ({
  requireManagementMembershipChange: vi.fn(),
}));
vi.mock("./project/ProjectAccessService", () => ({
  ProjectAccessService: vi.fn(function () {
    return {
      account: async () => state.account,
      canWrite: async () => state.canWrite,
      getById: async () => ({ id: "p1" }),
      scope: async () => ({
        visibility: { departmentIds: null, projectIds: null },
      }),
    };
  }),
}));
vi.mock("./project/ProjectCreationService", () => ({
  ProjectCreationService: vi.fn(function () {
    return {};
  }),
}));
vi.mock("./project/ProjectGoalService", () => ({
  ProjectGoalService: vi.fn(function () {
    return {};
  }),
}));
vi.mock("./project/ProjectManagementService", () => ({
  ProjectManagementService: vi.fn(function () {
    return {};
  }),
}));
vi.mock("./project/ProjectTemplateService", () => ({
  ProjectTemplateService: vi.fn(function () {
    return {};
  }),
}));

const EVENT = {
  description: " Notes ",
  eventDate: "2026-01-02",
  eventTime: " ",
  title: " Kickoff ",
  type: "",
};

describe("ProjectService members", () => {
  it("adds, changes and removes members and records activity", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;

    await service.addMember(ACTOR, "p1", "target-1", "member");
    await service.addMember(ACTOR, "p1", "unknown", "member");
    await service.updateMemberRole(ACTOR, "p1", "target-1", "member");
    await service.removeMember(ACTOR, "p1", "target-1");

    expect(repository.addMember).toHaveBeenCalledTimes(2);
    expect(repository.updateMemberRole).toHaveBeenCalledWith(
      "p1",
      "target-1",
      "member",
    );
    expect(repository.removeMember).toHaveBeenCalledWith("p1", "target-1");
    expect(repository.insertActivity).toHaveBeenCalledTimes(4);
  });

  it("rejects unsupported roles and missing write access", async () => {
    const { service } = createProjectServiceFixture();
    state.canWrite = true;

    await expect(
      service.addMember(ACTOR, "p1", "u", "boss" as never),
    ).rejects.toThrow("Unsupported project role.");
    await expect(
      service.updateMemberRole(ACTOR, "p1", "u", "boss" as never),
    ).rejects.toThrow("Unsupported project role.");
    state.canWrite = false;
    await expect(service.removeMember(ACTOR, "p1", "u")).rejects.toBeInstanceOf(
      ProjectManagementDeniedError,
    );
  });
});

describe("ProjectService tags and events", () => {
  it("cleans and de-duplicates tags", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;
    const many = Array.from({ length: 30 }, (_, index) => `t${index}`);

    await service.setTags(ACTOR, "p1", [" a ", "a", "", "x".repeat(50)]);
    await service.setTags(ACTOR, "p1", many);

    expect(repository.setTags).toHaveBeenNthCalledWith(1, "p1", [
      "a",
      "x".repeat(40),
    ]);
    expect(repository.setTags.mock.calls[1]?.[1]).toHaveLength(20);
  });

  it("creates, updates and archives events and notifies the listener", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;
    const listener = vi.fn();
    service.onDatesChanged(listener);
    repository.findEvents.mockResolvedValue([{ id: "e1" }]);

    await service.createEvent(ACTOR, "p1", EVENT);
    await service.createEvent(ACTOR, "p1", {
      ...EVENT,
      eventTime: "10:00",
      type: " meeting ",
    });
    await service.updateEvent(ACTOR, "p1", "e1", EVENT);
    await service.archiveEvent(ACTOR, "p1", "e1");

    expect(repository.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        description: "Notes",
        eventTime: null,
        title: "Kickoff",
        type: "general",
      }),
    );
    expect(repository.insertEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventTime: "10:00", type: "meeting" }),
    );
    expect(repository.updateEvent).toHaveBeenCalledWith(
      "e1",
      expect.objectContaining({ title: "Kickoff" }),
    );
    expect(repository.archiveEvent).toHaveBeenCalledWith("e1");
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("works without a listener and rejects unknown events", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;
    repository.findEvents.mockResolvedValue([]);

    await service.createEvent(ACTOR, "p1", EVENT);
    await expect(
      service.updateEvent(ACTOR, "p1", "missing", EVENT),
    ).rejects.toBeInstanceOf(ProjectManagementDeniedError);
    await expect(
      service.archiveEvent(ACTOR, "p1", "missing"),
    ).rejects.toBeInstanceOf(ProjectManagementDeniedError);
  });
});

describe("ProjectService GitHub integration", () => {
  const input = {
    repoUrl: " https://github.com/user/pages.git ",
    syncComments: true,
    syncCommits: false,
    syncDirection: "push" as const,
    syncIntervalMinutes: 15 as const,
    syncIssues: true,
    syncPullRequests: false,
    syncStatus: true,
    token: " secret ",
  };

  it("stores only the hash and the encrypted token", async () => {
    const { repository, service } = createProjectServiceFixture(
      Buffer.alloc(32, 1),
    );
    state.canWrite = true;
    repository.findIntegration.mockResolvedValue({ repoUrl: "r" });

    await expect(service.saveIntegration(ACTOR, "p1", input)).resolves.toEqual({
      repoUrl: "r",
    });

    const stored = repository.upsertIntegration.mock.calls[0]?.[1] as {
      tokenEncrypted: string;
    };
    expect(stored).toMatchObject({
      repoName: "user/pages",
      repoUrl: "https://github.com/user/pages.git",
      tokenHash: hashIntegrationToken("secret"),
    });
    expect(stored.tokenEncrypted).not.toContain("secret");
  });

  it("keeps the stored secret for an empty token and accepts an empty address", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;

    await service.saveIntegration(ACTOR, "p1", {
      ...input,
      repoUrl: "",
      token: "",
    });

    expect(repository.upsertIntegration.mock.calls[0]?.[1]).toMatchObject({
      repoName: null,
      tokenEncrypted: null,
      tokenHash: null,
    });
  });

  it("rejects bad addresses, intervals and a missing server key", async () => {
    const { service } = createProjectServiceFixture();
    state.canWrite = true;

    await expect(
      service.saveIntegration(ACTOR, "p1", { ...input, repoUrl: "http://x" }),
    ).rejects.toThrow("Repository address must look like");
    await expect(
      service.saveIntegration(ACTOR, "p1", {
        ...input,
        syncIntervalMinutes: 7 as never,
      }),
    ).rejects.toThrow("Sync interval must be");
    await expect(service.saveIntegration(ACTOR, "p1", input)).rejects.toThrow(
      "not configured on this server",
    );
  });

  it("switches synchronization only for an existing integration", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;

    repository.findIntegration.mockResolvedValueOnce(null);
    await expect(
      service.setIntegrationSyncEnabled(ACTOR, "p1", true),
    ).resolves.toBeNull();
    expect(repository.setIntegrationSyncEnabled).not.toHaveBeenCalled();

    repository.findIntegration.mockResolvedValue({ repoUrl: "r" });
    await service.setIntegrationSyncEnabled(ACTOR, "p1", true);
    await service.setIntegrationSyncEnabled(ACTOR, "p1", false);
    expect(repository.insertActivity).toHaveBeenCalledTimes(2);
    expect(repository.insertActivity.mock.calls[1]?.[0].message).toContain(
      "off",
    );
  });

  it("disconnects the integration", async () => {
    const { repository, service } = createProjectServiceFixture();
    state.canWrite = true;

    await service.disconnectIntegration(ACTOR, "p1");

    expect(repository.deleteIntegration).toHaveBeenCalledWith("p1");
    expect(repository.insertActivity).toHaveBeenCalledTimes(1);
  });
});
