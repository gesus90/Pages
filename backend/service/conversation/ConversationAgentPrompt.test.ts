import { describe, expect, it } from "vitest";

import {
  CONVERSATION_AGENT_CONTEXT_CHARACTERS,
  CONVERSATION_AGENT_CONTEXT_MESSAGES,
} from "@/definition/Conversation";
import { ROLE } from "@/definition/Role";

import {
  CONVERSATION_ATTACHMENT_RULE,
  CONVERSATION_GROUP_HANDOFF_RULE,
  conversationAgentMessages,
  createConversationAgentPrompt,
} from "./ConversationAgentPrompt";
import { ConversationAccounts } from "./ConversationDirectory";

import type { StoredGroupContext } from "@/backend/database/repositories/conversation/ConversationGroupContextRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationReplyTrigger } from "@/definition/ConversationObserver";
import type { ConversationAttachment } from "@/definition/ConversationContent";
import type {
  ConversationAgentPromptInput,
  ConversationAgentPromptTrigger,
} from "./ConversationAgentPrompt";
import type { ConversationAccount } from "./ConversationDirectory";
import type { MessageContent } from "./content/ConversationMessageContent";

const CREATED_AT = "2026-01-01T10:20:30.000Z";

function accountOf(
  id: string,
  options: { isAgent?: boolean; isActive?: boolean; role?: string } = {},
): readonly [string, ConversationAccount] {
  const isAgent = options.isAgent ?? false;
  return [
    id,
    {
      user: {
        id,
        username: `user-${id}`,
        displayName: `Name ${id}`,
        role: ROLE.EMPLOYEE,
        isActive: options.isActive ?? true,
        mustChangePassword: false,
        isAgent,
      },
      participant: {
        id,
        kind: isAgent ? ("agent" as const) : ("human" as const),
        name: `Name ${id}`,
        color: null,
      },
      role: options.role ?? "",
      isAvailable: true,
    },
  ];
}

const accounts = new ConversationAccounts(
  new Map([
    accountOf("alice"),
    accountOf("self", { isAgent: true }),
    accountOf("peer", { isAgent: true, role: "Dev" }),
    accountOf("plain", { isAgent: true }),
    accountOf("sleeper", { isAgent: true, isActive: false }),
  ]),
);

function messageOf(
  sequence: number,
  overrides: Partial<StoredConversationMessage> = {},
): StoredConversationMessage {
  return {
    id: `m${String(sequence)}`,
    sequence,
    conversationId: "c1",
    senderId: "alice",
    clientMessageId: "x",
    text: `text ${String(sequence)}`,
    mentions: [],
    createdAt: CREATED_AT,
    voice: null,
    notice: null,
    ...overrides,
  };
}

function triggerOf(
  kind: ConversationReplyTrigger,
  overrides: Partial<ConversationAgentPromptTrigger> = {},
): ConversationAgentPromptTrigger {
  return {
    kind,
    reason: "",
    personId: "alice",
    originSequence: 3,
    ...overrides,
  };
}

function inputWith(
  overrides: Partial<ConversationAgentPromptInput> = {},
): ConversationAgentPromptInput {
  return {
    conversation: { id: "c1", kind: "group", name: "Team" },
    agentId: "self",
    newestFirst: [messageOf(3), messageOf(2), messageOf(1)],
    accounts,
    trigger: triggerOf("mention"),
    context: null,
    memberIds: ["alice", "self", "peer", "plain", "sleeper", "ghost"],
    ...overrides,
  };
}

function contextOf(
  overrides: Partial<StoredGroupContext> = {},
): StoredGroupContext {
  return {
    conversationId: "c1",
    summary: "The summary",
    decisions: [],
    openItems: [],
    responsibilities: [],
    sources: [],
    throughSequence: 1,
    hasExcerpts: false,
    status: "current",
    errorCode: null,
    revision: 1,
    updatedAt: null,
    attemptedAt: null,
    ...overrides,
  };
}

function attachmentOf(
  overrides: Partial<ConversationAttachment> = {},
): ConversationAttachment {
  const file: ConversationAttachment = {
    id: "f1",
    name: "plan.pdf",
    mimeType: "application/pdf",
    sizeBytes: 2048,
    kind: "pdf",
    url: "/files/f1",
    ...overrides,
  };
  return file;
}

function sequencesOf(messages: readonly StoredConversationMessage[]): number[] {
  return messages.map((message) => message.sequence);
}

describe("trigger and framing lines", () => {
  it("tells a direct conversation apart and adds no group parts", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({
        conversation: { id: "c1", kind: "direct", name: "" },
        trigger: triggerOf("direct"),
      }),
    );

    expect(prompt).toContain("in deiner Direktunterhaltung mit Name alice.");
    expect(prompt).not.toContain(CONVERSATION_GROUP_HANDOFF_RULE);
    expect(prompt).not.toContain("## Gruppenkontext");
    expect(prompt).toContain("## Letzte Nachrichten");
    expect(prompt).toContain(CONVERSATION_ATTACHMENT_RULE);
  });

  it("names the origin and an @ of the person in a group", () => {
    const prompt = createConversationAgentPrompt(inputWith());

    expect(prompt).toContain("in der Gruppe „Team“.");
    expect(prompt).toContain("Name alice hat dich dort mit @ erwähnt.");
    expect(prompt).toContain(
      "Die Runde gehört zur Nachricht #3 von Name alice.",
    );
    expect(prompt).not.toContain("kein Auftrag");
  });

  it("warns that a chosen agent has no extra rights", () => {
    for (const kind of ["context", "handoff", "fallback"] as const) {
      const prompt = createConversationAgentPrompt(
        inputWith({ trigger: triggerOf(kind, { reason: "Because" }) }),
      );

      expect(prompt).toContain("Diese Auswahl ist kein Auftrag");
    }
    expect(
      createConversationAgentPrompt(
        inputWith({ trigger: triggerOf("context", { reason: "Because" }) }),
      ),
    ).toContain("Grund: Because");
    expect(
      createConversationAgentPrompt(
        inputWith({ trigger: triggerOf("handoff", { reason: "Because" }) }),
      ),
    ).toContain("Ein anderer Agent der Gruppe hat dich hinzugezogen");
  });

  it("suggests the responsible agents for a fallback", () => {
    const withReason = createConversationAgentPrompt(
      inputWith({ trigger: triggerOf("fallback", { reason: "Ada, Bob" }) }),
    );
    const withoutReason = createConversationAgentPrompt(
      inputWith({ trigger: triggerOf("fallback", { reason: "  " }) }),
    );

    expect(withReason).toContain("Vermutlich zuständig wären: Ada, Bob.");
    expect(withoutReason).toContain(
      "Weise darauf hin, dass man einen Agent der Gruppe mit @Benutzername",
    );
  });

  it("says a direct trigger of a person wrote to the agent", () => {
    expect(
      createConversationAgentPrompt(
        inputWith({ trigger: triggerOf("direct") }),
      ),
    ).toContain("Name alice hat dir geschrieben.");
  });

  it("tells that another agent chose to send the last message", () => {
    for (const kind of ["direct", "mention"] as const) {
      const prompt = createConversationAgentPrompt(
        inputWith({ trigger: triggerOf(kind, { personId: "peer" }) }),
      );

      expect(prompt).toContain("Name peer ist ein anderer Agent");
    }
  });

  it("adds no agent note for a person, an unknown sender or another trigger", () => {
    const prompts = [
      createConversationAgentPrompt(inputWith()),
      createConversationAgentPrompt(
        inputWith({ trigger: triggerOf("mention", { personId: "ghost" }) }),
      ),
      createConversationAgentPrompt(
        inputWith({ trigger: triggerOf("context", { personId: "peer" }) }),
      ),
    ];

    for (const prompt of prompts)
      expect(prompt).not.toContain("ist ein anderer Agent und hat dir");
  });

  it("names the answered message when there is one", () => {
    const withAnswered = createConversationAgentPrompt(
      inputWith({ answeredMessage: messageOf(2) }),
    );

    expect(withAnswered).toContain("Diese Runde beantwortet Nachricht #2.");
    expect(createConversationAgentPrompt(inputWith())).not.toContain(
      "Diese Runde beantwortet",
    );
  });
});

describe("agents of the group", () => {
  it("lists the other active agents with their role", () => {
    const prompt = createConversationAgentPrompt(inputWith());

    expect(prompt).toContain(CONVERSATION_GROUP_HANDOFF_RULE);
    expect(prompt).toContain("- @user-peer (Name peer, Dev)");
    expect(prompt).toContain("- @user-plain (Name plain)");
    expect(prompt).not.toContain("@user-self");
    expect(prompt).not.toContain("@user-sleeper");
    expect(prompt).not.toContain("@user-alice");
  });

  it("omits the rule when no other agent is active", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({ memberIds: ["alice", "self", "sleeper"] }),
    );

    expect(prompt).not.toContain(CONVERSATION_GROUP_HANDOFF_RULE);
  });
});

describe("group context", () => {
  it("states that no valid summary exists", () => {
    expect(createConversationAgentPrompt(inputWith())).toContain(
      "## Gruppenkontext: keine gültige Zusammenfassung verfügbar",
    );
  });

  it("states a summary with its lists and excerpt note", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({
        context: contextOf({
          updatedAt: "2026-01-02T03:04:05.000Z",
          decisions: ["Decided"],
          openItems: ["Open"],
          responsibilities: ["Owner"],
          hasExcerpts: true,
          summary: "Bearer abcdefghijklmnop",
        }),
      }),
    );

    expect(prompt).toContain("(Stand: bis Nachricht #1, 2026-01-02 03:04;");
    expect(prompt).toContain("Entscheidungen:\n- Decided");
    expect(prompt).toContain("Offene Punkte:\n- Open");
    expect(prompt).toContain("Zuständigkeiten:\n- Owner");
    expect(prompt).toContain("Einige lange Nachrichten sind nur als Auszug");
    expect(prompt).not.toContain("abcdefghijklmnop");
    expect(prompt).toContain("## Nachrichten nach dem Stand #1");
  });

  it("states a summary without moment, lists or excerpts compactly", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({ context: contextOf() }),
    );

    expect(prompt).toContain("(Stand: bis Nachricht #1;");
    expect(prompt).not.toContain("Entscheidungen:");
    expect(prompt).not.toContain("Einige lange Nachrichten");
  });
});

describe("lines of a new session", () => {
  it("lists the messages oldest first with names, stamps and own marks", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({
        newestFirst: [
          messageOf(2, { senderId: "self", text: "  my answer " }),
          messageOf(1, { text: "" }),
        ],
      }),
    );

    expect(prompt.indexOf("#1 ")).toBeLessThan(prompt.indexOf("#2 "));
    expect(prompt).toContain("#1 [2026-01-01 10:20] Name alice: (leer)");
    expect(prompt).toContain("#2 [2026-01-01 10:20] Name self (du): my answer");
  });

  it("names an unrecognized voice message", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({
        newestFirst: [
          messageOf(1, {
            text: "",
            voice: {
              mimeType: "audio/wav",
              sizeBytes: 1,
              durationMs: 1,
              transcriptionState: "pending",
              storageName: "voice-1",
            },
          }),
        ],
      }),
    );

    expect(prompt).toContain("(Sprachnachricht ohne erkannten Text)");
  });
});

describe("window of a new session", () => {
  it("puts the answered message first and keeps it beyond the summary", () => {
    const answered = messageOf(1);
    const selected = conversationAgentMessages(
      inputWith({
        context: contextOf({ throughSequence: 5 }),
        answeredMessage: answered,
        newestFirst: [messageOf(7), messageOf(6), answered],
      }),
    );

    expect(sequencesOf(selected)).toEqual([7, 6, 1]);
  });

  it("skips notices and messages the summary contains", () => {
    const selected = conversationAgentMessages(
      inputWith({
        context: contextOf({ throughSequence: 2 }),
        newestFirst: [
          messageOf(5),
          messageOf(4, { notice: "agent_failed" }),
          messageOf(3),
          messageOf(2),
        ],
      }),
    );

    expect(sequencesOf(selected)).toEqual([5, 3]);
  });

  it("keeps the newest message even when it is long", () => {
    const selected = conversationAgentMessages(
      inputWith({
        newestFirst: [
          messageOf(3, { text: "a".repeat(7000) }),
          messageOf(2, { text: "b".repeat(7000) }),
          messageOf(1),
        ],
      }),
    );

    expect(sequencesOf(selected)).toEqual([3]);
  });

  it("takes at most the window of messages", () => {
    const many = Array.from(
      { length: CONVERSATION_AGENT_CONTEXT_MESSAGES + 5 },
      (_, index) => messageOf(100 - index, { text: "x" }),
    );

    expect(
      conversationAgentMessages(inputWith({ newestFirst: many })),
    ).toHaveLength(CONVERSATION_AGENT_CONTEXT_MESSAGES);
  });

  it("truncates a long line and marks it", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({
        newestFirst: [
          messageOf(1, {
            text: "z".repeat(CONVERSATION_AGENT_CONTEXT_CHARACTERS + 50),
          }),
        ],
      }),
    );

    expect(prompt).toContain(" [gekürzt]");
    expect(prompt).not.toContain(
      "z".repeat(CONVERSATION_AGENT_CONTEXT_CHARACTERS + 1),
    );
  });

  it("names the missing messages of a cut window in a group only", () => {
    const newestFirst = [
      messageOf(3, { text: "a".repeat(7000) }),
      messageOf(2, { text: "b".repeat(7000) }),
    ];
    const group = createConversationAgentPrompt(
      inputWith({ newestFirst, context: contextOf({ throughSequence: 0 }) }),
    );
    const direct = createConversationAgentPrompt(
      inputWith({
        newestFirst,
        conversation: { id: "c1", kind: "direct", name: "" },
      }),
    );

    expect(group).toContain("1 Nachrichten fehlen in diesem Ausschnitt");
    expect(group).toContain('conversationId "c1", afterSequence 0');
    expect(direct).not.toContain("fehlen in diesem Ausschnitt");
  });

  it("takes the pending count of the caller when it states one", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({ pendingMessages: 9 }),
    );

    expect(prompt).toContain("6 Nachrichten fehlen in diesem Ausschnitt");
  });
});

describe("attachments", () => {
  it("lists a file and a reference after their message", () => {
    const content = new Map<string, MessageContent>([
      [
        "m1",
        {
          links: [],
          attachments: [
            attachmentOf(),
            attachmentOf({
              id: "f2",
              name: "old.png",
              mimeType: "image/png",
              kind: "image",
              sizeBytes: 5,
              expiredAt: CREATED_AT,
            }),
          ],
          references: [
            {
              attachmentId: "f9",
              state: "available",
              name: "earlier.pdf",
              sourceMessageId: "m0",
              senderName: "Eva",
            },
          ],
        },
      ],
      ["m2", { links: [], attachments: [] }],
    ]);

    const prompt = createConversationAgentPrompt(
      inputWith({ newestFirst: [messageOf(2), messageOf(1)], content }),
    );

    expect(prompt).toContain(
      'Anhang von #1: "plan.pdf" · PDF · 2,0 KB · Kennung f1 (Daten',
    );
    expect(prompt).toContain(
      '"old.png" · Bild · 5 B · Kennung f2 · abgelaufen',
    );
    expect(prompt).toContain(
      'Verweis in #1 auf den Anhang "earlier.pdf" (Kennung f9) aus einer früheren Nachricht von Eva',
    );
  });
});

describe("continued session", () => {
  it("lists every message since the cursor and the answered one", () => {
    const answered = messageOf(2);
    const input = inputWith({
      afterSequence: 4,
      answeredMessage: answered,
      newestFirst: [messageOf(6), messageOf(5), messageOf(4), answered],
      context: contextOf(),
      pendingMessages: 50,
    });

    expect(sequencesOf(conversationAgentMessages(input))).toEqual([6, 5, 2]);
    const prompt = createConversationAgentPrompt(input);
    expect(prompt).toContain(
      "## Alle Nachrichten seit deiner letzten Runde (#4), älteste zuerst",
    );
    expect(prompt).not.toContain("## Gruppenkontext");
    expect(prompt).not.toContain("fehlen in diesem Ausschnitt");
  });

  it("filters without an answered message", () => {
    expect(
      sequencesOf(
        conversationAgentMessages(
          inputWith({
            afterSequence: 2,
            newestFirst: [messageOf(3), messageOf(1)],
          }),
        ),
      ),
    ).toEqual([3]);
  });
});

describe("inbox of a session that knows the chat", () => {
  it("lists only the messages after its position", () => {
    const input = inputWith({
      deliveredThrough: 1,
      trigger: triggerOf("mention", { personId: "peer" }),
      answeredMessage: messageOf(3),
      newestFirst: [
        messageOf(4),
        messageOf(3),
        messageOf(2, { notice: "agent_failed" }),
        messageOf(1),
      ],
    });

    expect(sequencesOf(conversationAgentMessages(input))).toEqual([3, 4]);
    const prompt = createConversationAgentPrompt(input);
    expect(prompt).toContain(
      "## Neue Nachrichten seit deinem letzten Stand (nach #1",
    );
    expect(prompt).toContain("Name peer ist ein anderer Agent");
    expect(prompt).toContain(CONVERSATION_ATTACHMENT_RULE);
    expect(prompt).not.toContain("## Gruppenkontext");
    expect(prompt).not.toContain("Davor liegen weitere Nachrichten");
  });

  it("points to chat_lesen when more arrived than a round carries", () => {
    const many = Array.from(
      { length: CONVERSATION_AGENT_CONTEXT_MESSAGES + 5 },
      (_, index) => messageOf(100 - index, { text: "x" }),
    );
    const input = inputWith({ deliveredThrough: 10, newestFirst: many });

    expect(conversationAgentMessages(input)).toHaveLength(
      CONVERSATION_AGENT_CONTEXT_MESSAGES,
    );
    expect(createConversationAgentPrompt(input)).toContain(
      "mit dem Werkzeug chat_lesen (ab 10)",
    );
  });

  it("cuts by characters but keeps the newest message", () => {
    const input = inputWith({
      deliveredThrough: 1,
      newestFirst: [
        messageOf(4, { text: "a".repeat(7000) }),
        messageOf(3, { text: "b".repeat(7000) }),
      ],
    });

    expect(sequencesOf(conversationAgentMessages(input))).toEqual([4]);
    expect(createConversationAgentPrompt(input)).toContain(
      "Davor liegen weitere Nachrichten",
    );
  });

  it("assumes older new messages when the page held only new ones", () => {
    const page = Array.from(
      { length: CONVERSATION_AGENT_CONTEXT_MESSAGES },
      (_, index) => messageOf(100 - index, { text: "x" }),
    );
    const prompt = createConversationAgentPrompt(
      inputWith({ deliveredThrough: 10, newestFirst: page }),
    );
    const seen = createConversationAgentPrompt(
      inputWith({
        deliveredThrough: 95,
        newestFirst: page,
      }),
    );

    expect(prompt).toContain("chat_lesen (ab 10)");
    expect(seen).not.toContain("chat_lesen");
  });

  it("does not use the inbox for a continued session", () => {
    const prompt = createConversationAgentPrompt(
      inputWith({ deliveredThrough: 2, afterSequence: 1 }),
    );

    expect(prompt).not.toContain("Neue Nachrichten seit deinem letzten Stand");
  });
});
