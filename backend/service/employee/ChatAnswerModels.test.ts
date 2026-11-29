import { expect, it, vi } from "vitest";

import { addAnswerDetails, addAnswerModels } from "./ChatAnswerModels";

import type { VirtualChatMessage } from "@/definition/VirtualChat";
import type { User } from "@/definition/User";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

function message(id: string, authorId: string | null): VirtualChatMessage {
  return { id, authorId, content: id, toolUses: [] };
}

const histories = {
  chat: [message("own", null), message("answer", "agent")],
};

it("adds nothing without stored models", async () => {
  const result = await addAnswerModels(undefined, histories);

  expect(result).toEqual(histories);
  expect(result).not.toBe(histories);
});

it("returns the histories when no model is stored", async () => {
  const forMessages = vi.fn(async () => new Map<string, string>());

  const result = await addAnswerModels(double({ forMessages }), histories);

  expect(forMessages).toHaveBeenCalledWith(["answer"]);
  expect(result).toEqual(histories);
});

it("adds the model to answers that have one", async () => {
  const forMessages = vi.fn(
    async () =>
      new Map([
        ["answer", "m-1"],
        ["own", "m-2"],
      ]),
  );
  const other = {
    ...histories,
    second: [message("plain", "agent")],
  };

  const result = await addAnswerModels(double({ forMessages }), other);

  expect(result.chat?.[0]).toEqual(message("own", null));
  expect(result.chat?.[1]).toEqual({
    ...message("answer", "agent"),
    answerModel: "m-1",
  });
  expect(result.second?.[0]).toEqual(message("plain", "agent"));
});

it("adds questions and models", async () => {
  const views = vi.fn(async () => new Map([["answer", { id: "q" }]]));
  const forMessages = vi.fn(async () => new Map([["answer", "m"]]));

  const result = await addAnswerDetails(
    { questions: double({ views }), answerModels: double({ forMessages }) },
    { id: "p" } as unknown as User,
    histories,
  );

  expect(result.chat?.[1]).toMatchObject({
    question: { id: "q" },
    answerModel: "m",
  });
});

it("adds no details without services", async () => {
  const result = await addAnswerDetails(
    {},
    { id: "p" } as unknown as User,
    histories,
  );

  expect(result).toEqual(histories);
});
