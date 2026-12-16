import { describe, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import {
  describeHistoryPage,
  describeMessageChange,
  describeQuestionChange,
  lightenHistory,
  mobileAgentAnswer,
  mobileToolCalls,
  PICA_MOBILE_MAXIMUM_ANSWER_TOOLS,
} from "./PicaMobileAnswerDetails";

import type { ConversationMessage } from "@/definition/Conversation";
import type {
  LiveAnswerTool,
  StoredAgentAnswer,
} from "@/definition/ConversationLiveAnswer";
import type { PicaMobileConversationAnswer } from "@/definition/PicaMobileConversations";
import type { User } from "@/definition/User";
import type { PicaMobileAnswerSources } from "./PicaMobileAnswerDetails";

function stub<T>(value: unknown): T {
  return value as T;
}

const user = stub<User>({ id: "me" });
const tool: LiveAnswerTool = {
  callId: "c".repeat(200),
  name: "n".repeat(200),
  status: "completed",
  input: "private",
  output: "private",
  summary: "private",
  error: "private",
  isNative: true,
  startedAt: "start",
  endedAt: "end",
};
const answer: StoredAgentAnswer = {
  answerId: "a",
  durationMs: 7,
  tools: [tool],
};

function message(
  id: string,
  extra: Record<string, unknown> = {},
): ConversationMessage {
  return stub<ConversationMessage>({
    id,
    conversationId: "c1",
    sender: { kind: "agent" },
    ...extra,
  });
}

interface Held {
  readonly sources: PicaMobileAnswerSources;
  readonly reader: Record<"agentAnswer" | "message", ReturnType<typeof vi.fn>>;
  readonly views: ReturnType<typeof vi.fn>;
}

function held(): Held {
  const reader = {
    agentAnswer: vi.fn(async (): Promise<unknown> => answer),
    message: vi.fn(async (): Promise<unknown> => message("m")),
  };
  const views = vi.fn(async () => new Map([["m", { id: "q" }]]));
  return {
    sources: stub<PicaMobileAnswerSources>({
      reader,
      questions: { views },
    }),
    reader,
    views,
  };
}

describe("mobileToolCalls", () => {
  it("keeps name, status and times with bounded texts", () => {
    expect(mobileToolCalls([tool])).toEqual([
      {
        callId: "c".repeat(100),
        name: "n".repeat(100),
        status: "completed",
        isNative: true,
        startedAt: "start",
        endedAt: "end",
      },
    ]);
  });

  it("lists only the first calls and omits what a running call lacks", () => {
    const running: LiveAnswerTool = {
      callId: "c",
      name: "n",
      status: "running",
      startedAt: "start",
    };
    const calls = mobileToolCalls(
      Array.from(
        { length: PICA_MOBILE_MAXIMUM_ANSWER_TOOLS + 1 },
        () => running,
      ),
    );

    expect(calls).toHaveLength(PICA_MOBILE_MAXIMUM_ANSWER_TOOLS);
    expect(calls[0]).toEqual(running);
  });

  it("reduces the stored measurement", () => {
    const shown = mobileAgentAnswer(answer);

    expect(shown).toMatchObject({ answerId: "a", durationMs: 7 });
    expect(JSON.stringify(shown)).not.toContain("private");
  });
});

describe("describeHistoryPage", () => {
  it("gives agent messages their details and strips all others", async () => {
    const { sources, views } = held();
    const person = message("p", {
      sender: { kind: "person" },
      agentAnswer: answer,
      question: { id: "old" },
    });
    const hint = message("h", { notice: "failed", agentAnswer: answer });

    const page = await describeHistoryPage(
      sources,
      user,
      stub<Parameters<typeof describeHistoryPage>[2]>({
        messages: [
          message("m", { agentAnswer: answer }),
          message("n"),
          person,
          hint,
        ],
      }),
    );

    expect(views).toHaveBeenCalledWith(user, ["m", "n"]);
    expect(page.messages[0]).toMatchObject({
      question: { id: "q" },
      agentAnswer: { durationMs: 7 },
    });
    for (const plain of page.messages.slice(1)) {
      expect(plain).not.toHaveProperty("agentAnswer");
      expect(plain).not.toHaveProperty("question");
    }
    expect(JSON.stringify(page)).not.toContain("private");
  });
});

describe("describeMessageChange", () => {
  it("leaves a message of a person alone", async () => {
    const { sources, views } = held();
    const given = message("p", { sender: { kind: "person" } });

    expect(await describeMessageChange(sources, user, given)).toBe(given);
    expect(views).not.toHaveBeenCalled();
  });

  it("uses the carried details or reads the stored ones", async () => {
    const { sources, reader } = held();

    const carried = await describeMessageChange(
      sources,
      user,
      message("m", { agentAnswer: answer }),
    );
    expect(reader.agentAnswer).not.toHaveBeenCalled();
    const read = await describeMessageChange(sources, user, message("m"));

    expect(reader.agentAnswer).toHaveBeenCalledWith(user, "c1", "m");
    expect(read).toEqual(carried);
    expect(JSON.stringify(read)).not.toContain("private");
  });

  it("keeps the message when the account cannot read its details", async () => {
    const { sources, reader } = held();
    reader.agentAnswer.mockRejectedValue(new ConversationError("not_found"));
    const given = message("m");

    expect(await describeMessageChange(sources, user, given)).toBe(given);

    reader.agentAnswer.mockRejectedValue(new Error("down"));
    await expect(describeMessageChange(sources, user, given)).rejects.toThrow(
      "down",
    );
  });

  it("reads the message of a changed question card", async () => {
    const { sources, reader } = held();
    reader.agentAnswer.mockResolvedValue(null);

    const changed = await describeQuestionChange(sources, user, "m");

    expect(reader.message).toHaveBeenCalledWith(user, "m", {
      withAgentAnswers: true,
    });
    expect(changed).toMatchObject({ question: { id: "q" } });
    expect(changed).not.toHaveProperty("agentAnswer");
  });
});

describe("lightenHistory", () => {
  const page = stub<PicaMobileConversationAnswer>({
    type: "conversation_messages",
    payload: {
      messages: [
        message("m", { agentAnswer: answer, question: { id: "q" } }),
        message("n"),
      ],
    },
  });

  it("drops the tool calls first and all details after that", () => {
    expect(lightenHistory(page, "tools")).toMatchObject({
      payload: {
        messages: [
          {
            agentAnswer: { durationMs: 7, tools: [] },
            question: { id: "q" },
          },
          { id: "n" },
        ],
      },
    });
    const bare = JSON.stringify(lightenHistory(page, "details"));
    expect(bare).not.toContain("agentAnswer");
    expect(bare).not.toContain("question");
  });

  it("leaves other answers alone", () => {
    const other = stub<PicaMobileConversationAnswer>({
      type: "conversation_error",
      payload: {},
    });

    expect(lightenHistory(other, "tools")).toBe(other);
  });
});
