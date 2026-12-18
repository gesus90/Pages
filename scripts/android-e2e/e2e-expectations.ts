import {
  E2E_CALENDAR,
  E2E_CHAT,
  E2E_CONNECTIONS,
  E2E_CONVERSATIONS,
  E2E_PLANS,
  E2E_PROJECTS,
} from "./seed/e2e-fixtures";

import type { E2eAccountKey } from "./seed/e2e-fixtures";

/** Names an account must find, and names it must never find. */
export interface Visibility {
  readonly visible: readonly string[];
  readonly hidden: readonly string[];
}

/** What one account sees of each part of the test data. */
export interface AccountExpectation {
  readonly projects: Visibility;
  readonly plans: Visibility;
  readonly usage: Visibility;
  readonly calendar: Visibility;
  readonly conversations: Visibility;
  /** Text the Pica chat history of the account holds; `null` for no history. */
  readonly chatHistory: string | null;
}

const PROJECT = {
  platform: E2E_PROJECTS.platform.name,
  sales: E2E_PROJECTS.sales.name,
  internal: E2E_PROJECTS.internal.name,
};

const CALENDAR = {
  planning: E2E_CALENDAR.planning.title,
  standup: E2E_CALENDAR.standup.title,
  release: E2E_CALENDAR.releaseWindow.title,
  private: E2E_CALENDAR.private.title,
  sales: E2E_CALENDAR.salesVisit.title,
};

/**
 * What each account of the fixtures is shared with.
 * @remarks
 * The administrator sees everything. The user belongs to E2E Entwicklung and
 * the plan group: the project, the two shared plans, the Codex card and the
 * invitations of the series and the meeting. The reader belongs to E2E
 * Vertrieb: only its project and its appointment, no plan and no
 * conversation.
 */
export const ACCOUNT_EXPECTATIONS: Readonly<
  Record<E2eAccountKey, AccountExpectation>
> = {
  admin: {
    projects: {
      visible: [PROJECT.platform, PROJECT.sales, PROJECT.internal],
      hidden: [],
    },
    plans: {
      visible: [
        E2E_PLANS.shared.name,
        E2E_PLANS.adminOnly.name,
        E2E_PLANS.agentStep.name,
      ],
      hidden: [],
    },
    usage: {
      visible: [E2E_CONNECTIONS.codex.name, E2E_CONNECTIONS.claude.name],
      hidden: [],
    },
    calendar: {
      visible: [
        CALENDAR.planning,
        CALENDAR.standup,
        CALENDAR.release,
        CALENDAR.private,
        CALENDAR.sales,
      ],
      hidden: [],
    },
    conversations: { visible: [E2E_CONVERSATIONS.group.name], hidden: [] },
    chatHistory: "Notizen",
  },
  user: {
    projects: {
      visible: [PROJECT.platform],
      hidden: [PROJECT.sales, PROJECT.internal],
    },
    plans: {
      visible: [E2E_PLANS.shared.name, E2E_PLANS.agentStep.name],
      hidden: [E2E_PLANS.adminOnly.name],
    },
    usage: {
      visible: [E2E_CONNECTIONS.codex.name],
      hidden: [E2E_CONNECTIONS.claude.name],
    },
    calendar: {
      visible: [CALENDAR.planning, CALENDAR.standup, CALENDAR.release],
      hidden: [CALENDAR.private, CALENDAR.sales],
    },
    conversations: { visible: [E2E_CONVERSATIONS.group.name], hidden: [] },
    chatHistory: "Bild",
  },
  reader: {
    projects: {
      visible: [PROJECT.sales],
      hidden: [PROJECT.platform, PROJECT.internal],
    },
    plans: {
      visible: [],
      hidden: [
        E2E_PLANS.shared.name,
        E2E_PLANS.adminOnly.name,
        E2E_PLANS.agentStep.name,
      ],
    },
    usage: {
      visible: [E2E_CONNECTIONS.codex.name],
      hidden: [E2E_CONNECTIONS.claude.name],
    },
    calendar: {
      visible: [CALENDAR.sales],
      hidden: [
        CALENDAR.planning,
        CALENDAR.standup,
        CALENDAR.release,
        CALENDAR.private,
      ],
    },
    conversations: { visible: [], hidden: [E2E_CONVERSATIONS.group.name] },
    chatHistory: null,
  },
};

/** Every account of the fixtures, in the order the probe signs them in. */
export const ACCOUNT_KEYS: readonly E2eAccountKey[] = [
  "admin",
  "user",
  "reader",
];

/** The files the probe fetches through the entrance and what they must hold. */
export const SEEDED_FILES = {
  chatText: {
    id: E2E_CHAT.textAttachment.id,
    owner: "admin",
    bytes: Buffer.from(E2E_CHAT.textAttachment.text, "utf8"),
  },
  conversationImage: {
    id: E2E_CONVERSATIONS.groupImage.id,
    owner: "admin",
  },
} as const;
