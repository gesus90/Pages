import {
  E2E_ACCOUNTS,
  E2E_AGENT,
  E2E_CALENDAR,
  E2E_CHAT,
  E2E_CLAUDE_READING,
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
  visible: E2E_PROJECTS.visible.name,
  hidden: E2E_PROJECTS.hidden.name,
};

const CALENDAR = {
  planning: E2E_CALENDAR.planning.title,
  standup: E2E_CALENDAR.standup.title,
  release: E2E_CALENDAR.releaseWindow.title,
  private: E2E_CALENDAR.private.title,
};

/** The plans shared with E2E Entwicklung and the plan group. */
const SHARED_PLANS = [
  E2E_PLANS.running.name,
  E2E_PLANS.blocked.name,
  E2E_PLANS.failed.name,
  E2E_PLANS.team.name,
  E2E_PLANS.fresh.name,
  E2E_PLANS.control.name,
];

/** The forecast of the Claude card as the Mobile payload carries it, unrounded. */
const CLAUDE_FORECAST = `"restAtResetPercent":${String(E2E_CLAUDE_READING.forecastRestPercent)}`;

const GROUP = E2E_CONVERSATIONS.group.name;

/**
 * What each account of the fixtures that may sign in is shared with.
 * @remarks
 * The administrator sees everything. E2E Anna and E2E Ben belong to E2E
 * Entwicklung and the plan group: the visible project, the shared plans and
 * the OpenRouter card; only E2E Anna has the Claude card. A direct chat is
 * named after the other member. E2E Wechsel may not sign in before the
 * password changed, so the probe checks the refusal instead.
 */
export const ACCOUNT_EXPECTATIONS: Readonly<
  Record<Exclude<E2eAccountKey, "userChange">, AccountExpectation>
> = {
  admin: {
    projects: { visible: [PROJECT.visible, PROJECT.hidden], hidden: [] },
    plans: { visible: [...SHARED_PLANS, E2E_PLANS.holder.name], hidden: [] },
    usage: {
      visible: [
        E2E_CONNECTIONS.claude.name,
        E2E_CONNECTIONS.openRouter.name,
        CLAUDE_FORECAST,
      ],
      hidden: [],
    },
    calendar: {
      visible: [
        CALENDAR.planning,
        CALENDAR.standup,
        CALENDAR.release,
        CALENDAR.private,
      ],
      hidden: [],
    },
    conversations: { visible: [GROUP], hidden: [E2E_AGENT.displayName] },
    chatHistory: "Notizen",
  },
  userA: {
    projects: { visible: [PROJECT.visible], hidden: [PROJECT.hidden] },
    plans: { visible: SHARED_PLANS, hidden: [E2E_PLANS.holder.name] },
    usage: {
      visible: [
        E2E_CONNECTIONS.claude.name,
        E2E_CONNECTIONS.openRouter.name,
        CLAUDE_FORECAST,
      ],
      hidden: [],
    },
    calendar: {
      visible: [CALENDAR.planning, CALENDAR.standup, CALENDAR.release],
      hidden: [CALENDAR.private],
    },
    conversations: {
      visible: [GROUP, E2E_ACCOUNTS.userB.displayName, E2E_AGENT.displayName],
      hidden: [],
    },
    chatHistory: "steht heute",
  },
  userB: {
    projects: { visible: [PROJECT.visible], hidden: [PROJECT.hidden] },
    plans: { visible: SHARED_PLANS, hidden: [E2E_PLANS.holder.name] },
    usage: {
      visible: [E2E_CONNECTIONS.openRouter.name],
      hidden: [E2E_CONNECTIONS.claude.name],
    },
    calendar: {
      visible: [CALENDAR.planning, CALENDAR.standup, CALENDAR.release],
      hidden: [CALENDAR.private],
    },
    conversations: {
      visible: [GROUP, E2E_ACCOUNTS.userA.displayName],
      hidden: [E2E_AGENT.displayName],
    },
    chatHistory: null,
  },
};

/** The accounts the probe signs in with, in this order. */
export const PROBED_ACCOUNT_KEYS: readonly Exclude<
  E2eAccountKey,
  "userChange"
>[] = ["admin", "userA", "userB"];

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
