import { expect, it, vi } from "vitest";

import { ConversationDecisionRepository } from "@/backend/database/repositories/conversation/ConversationDecisionRepository";
import { ConversationReplySettingsRepository } from "@/backend/database/repositories/conversation/ConversationReplySettingsRepository";
import { ConversationRepository } from "@/backend/database/repositories/conversation/ConversationRepository";
import { ConversationError } from "@/backend/error/ConversationError";
import { CONVERSATION_NO_RULE_OVERRIDES } from "@/definition/ConversationDecision";

import { ConversationAccounts } from "./ConversationDirectory";
import { ConversationReplySettingsService } from "./ConversationReplySettingsService";

import type { StoredDecisionListing } from "@/backend/database/repositories/conversation/ConversationDecisionRepository";
import type { ConversationRecord } from "@/backend/database/repositories/conversation/ConversationRepository";
import type {
  ConversationDecisionModelView,
  ConversationDecisionRules,
  ConversationReplySettings,
} from "@/definition/ConversationDecision";
import type { User } from "@/definition/User";

const DEFAULTS: ConversationDecisionRules = {
  answerThreshold: 60,
  responsibilityThreshold: 50,
  secondThreshold: 40,
  maximumResponders: 2,
};
const PERSON: User = {
  id: "u1",
  username: "ada",
  displayName: "Ada",
  role: "employee",
  isActive: true,
  mustChangePassword: false,
};
const NOW = "2026-02-03T04:05:06.000Z";

function record(kind: ConversationRecord["kind"]): ConversationRecord {
  return {
    id: "c1",
    kind,
    name: "Team",
    lastActivityAt: NOW,
    isMuted: false,
    unreadCount: 0,
  };
}

function idleDatabase(): {
  readonly query: ReturnType<typeof vi.fn<() => Promise<never[]>>>;
  readonly execute: ReturnType<typeof vi.fn<() => Promise<undefined>>>;
  readonly transaction: ReturnType<typeof vi.fn<() => Promise<never>>>;
} {
  return {
    query: vi.fn(async () => []),
    execute: vi.fn(async () => undefined),
    transaction: vi.fn(async () => {
      throw new Error("The database is not used.");
    }),
  };
}

function setup(
  options: {
    readonly kind?: ConversationRecord["kind"] | null;
    readonly stored?: ConversationReplySettings;
    readonly creator?: string | null;
    readonly status?: ConversationDecisionModelView["status"];
    readonly fallback?: "none" | "no_model" | "model_failed";
    readonly withClock?: boolean;
  } = {},
): {
  readonly service: ConversationReplySettingsService;
  readonly settings: ConversationReplySettingsRepository;
  readonly publish: ReturnType<typeof vi.fn>;
  readonly recent: ReturnType<typeof vi.fn>;
} {
  const kind = options.kind === undefined ? "group" : options.kind;
  const conversations = new ConversationRepository(idleDatabase());
  vi.spyOn(conversations, "findForMember").mockResolvedValue(
    kind === null ? null : record(kind),
  );
  vi.spyOn(conversations, "createdBy").mockResolvedValue(
    options.creator === undefined ? "u1" : options.creator,
  );
  const settings = new ConversationReplySettingsRepository(idleDatabase());
  vi.spyOn(settings, "find").mockResolvedValue(
    options.stored ?? {
      conversationId: "c1",
      mode: "decision",
      overrides: CONVERSATION_NO_RULE_OVERRIDES,
    },
  );
  vi.spyOn(settings, "save").mockResolvedValue(undefined);
  const decisions = new ConversationDecisionRepository(idleDatabase());
  vi.spyOn(decisions, "latestFallback").mockResolvedValue(
    options.fallback ?? "none",
  );
  const recent = vi.spyOn(decisions, "recent").mockResolvedValue([LISTING]);
  const publish = vi.fn();
  const service = new ConversationReplySettingsService({
    conversations,
    settings,
    decisions,
    instance: {
      rules: vi.fn(async () => DEFAULTS),
      modelView: vi.fn(async () => ({
        status: options.status ?? "ready",
        name: "model",
      })),
    },
    directory: {
      read: vi.fn(async () => new ConversationAccounts(new Map())),
    },
    publisher: { publish },
    ...(options.withClock === false ? {} : { now: () => new Date(NOW) }),
  });
  return { service, settings, publish, recent };
}

const LISTING: StoredDecisionListing = {
  messageId: "m1",
  conversationId: "c1",
  outcome: "nobody",
  fallback: "none",
  responderIds: [],
  model: null,
  answerProbability: null,
  choices: [],
  createdAt: NOW,
  text: "  hello \n world ",
};

const VALID_INPUT = {
  conversationId: "c1",
  mode: "mentions",
  rules: null,
};

it("refuses to read the settings of a conversation that is no group", async () => {
  for (const kind of [null, "direct"] as const) {
    const { service } = setup({ kind });

    await expect(service.read(PERSON, "c1")).rejects.toThrow(
      new ConversationError("not_found"),
    );
  }
  await expect(setup().service.read(PERSON, "bad id")).rejects.toThrow(
    new ConversationError("invalid"),
  );
});

it("reads the defaults for a manager and adds no hint for a ready model", async () => {
  const view = await setup().service.read(PERSON, "c1");

  expect(view).toEqual({
    conversationId: "c1",
    mode: "decision",
    rules: DEFAULTS,
    automaticRepliesPerOrigin: 8,
    defaults: DEFAULTS,
    isDefault: true,
    canManage: true,
    decisionModel: { status: "ready", name: "model" },
    hint: null,
  });
});

it("hints that the model failed, is missing or is unavailable", async () => {
  expect(
    (await setup({ fallback: "model_failed" }).service.read(PERSON, "c1")).hint,
  ).toBe("modelFailed");
  expect(
    (await setup({ status: "noModel" }).service.read(PERSON, "c1")).hint,
  ).toBe("noModel");
  expect(
    (await setup({ status: "modelUnavailable" }).service.read(PERSON, "c1"))
      .hint,
  ).toBe("modelUnavailable");
});

it("gives no hint to a member who does not manage or to a group in mentions mode", async () => {
  const member = await setup({
    creator: "u2",
    status: "noModel",
  }).service.read(PERSON, "c1");
  const mentions = await setup({
    status: "noModel",
    stored: {
      conversationId: "c1",
      mode: "mentions",
      overrides: { ...CONVERSATION_NO_RULE_OVERRIDES, answerThreshold: 70 },
    },
  }).service.read(PERSON, "c1");

  expect(member).toMatchObject({ canManage: false, hint: null });
  expect(mentions).toMatchObject({
    isDefault: false,
    hint: null,
    rules: { ...DEFAULTS, answerThreshold: 70 },
  });
});

it("saves the rules and the round limit and answers with the stored settings", async () => {
  const { service, settings, publish } = setup();

  const view = await service.save(PERSON, {
    ...VALID_INPUT,
    rules: {
      answerThreshold: 70,
      responsibilityThreshold: 55,
      secondThreshold: 45,
      maximumResponders: 3,
    },
    automaticRepliesPerOrigin: 4,
  });

  expect(settings.save).toHaveBeenCalledWith({
    settings: {
      conversationId: "c1",
      mode: "mentions",
      overrides: {
        answerThreshold: 70,
        responsibilityThreshold: 55,
        secondThreshold: 45,
        maximumResponders: 3,
      },
      automaticRepliesPerOrigin: 4,
    },
    updatedBy: "u1",
    updatedAt: NOW,
  });
  expect(publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "c1",
  });
  expect(view.conversationId).toBe("c1");
});

it("returns to the defaults and keeps the stored round limit", async () => {
  const { service, settings } = setup({ withClock: false });

  await service.save(PERSON, VALID_INPUT);

  expect(settings.save).toHaveBeenCalledWith(
    expect.objectContaining({
      settings: {
        conversationId: "c1",
        mode: "mentions",
        overrides: CONVERSATION_NO_RULE_OVERRIDES,
        automaticRepliesPerOrigin: 8,
      },
    }),
  );
});

it("refuses malformed input, members who do not manage and rules out of range", async () => {
  await expect(setup().service.save(PERSON, { mode: "x" })).rejects.toThrow(
    new ConversationError("invalid"),
  );
  await expect(
    setup({ creator: "u2" }).service.save(PERSON, VALID_INPUT),
  ).rejects.toThrow(new ConversationError("forbidden"));
  await expect(
    setup().service.save(PERSON, {
      ...VALID_INPUT,
      rules: {
        answerThreshold: 101,
        responsibilityThreshold: 50,
        secondThreshold: 40,
        maximumResponders: 2,
      },
    }),
  ).rejects.toThrow(new ConversationError("invalid"));
});

it("lists the newest decisions with shortened text", async () => {
  const { service, recent } = setup();

  const entries = await service.decisions(PERSON, "c1");

  expect(recent).toHaveBeenCalledWith("c1", 30);
  expect(entries).toEqual([
    expect.objectContaining({ messageId: "m1", text: "hello world" }),
  ]);
});

it("refuses to list the decisions of a conversation that is no group", async () => {
  await expect(
    setup({ kind: "direct" }).service.decisions(PERSON, "c1"),
  ).rejects.toThrow(new ConversationError("not_found"));
});
