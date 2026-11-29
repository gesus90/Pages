import { expect, it, vi } from "vitest";

import {
  ConversationObserverRouting,
  observerContextBlock,
} from "./ConversationObserverRouting";

import type { Mock } from "vitest";
import type {
  ConversationObserverRoutingDependencies,
  ConversationRoutingRequest,
} from "./ConversationObserverRouting";
import type { ConversationAccounts } from "./ConversationDirectory";
import type { StoredGroupContext } from "@/backend/database/repositories/conversation/ConversationGroupContextRepository";
import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function messageOf(
  sequence: number,
  text: string,
  notice: string | null = null,
): StoredConversationMessage {
  return doubleOf<StoredConversationMessage>({
    id: `m${String(sequence)}`,
    sequence,
    senderId: "p",
    createdAt: "2026-03-04T05:06:07.000Z",
    text,
    notice,
    voice: null,
  });
}

const accounts = doubleOf<ConversationAccounts>({
  participant: () => ({ id: "p", kind: "human", name: "Pia", color: null }),
});

const request: ConversationRoutingRequest = {
  conversation: { id: "c1", name: "Team" },
  triggerMessageId: "m3",
  personId: "p",
  candidates: [{ id: "a1", name: "Ada", username: "ada", role: "" }],
  maximum: 2,
  handoff: null,
  accounts,
};

type Dependencies = ConversationObserverRoutingDependencies;
type PromptContext = Awaited<
  ReturnType<Dependencies["contexts"]["promptContext"]>
>;

interface Harness {
  readonly routing: ConversationObserverRouting;
  readonly messages: {
    readonly find: Mock<Dependencies["messages"]["find"]>;
    readonly history: Mock<Dependencies["messages"]["history"]>;
  };
  readonly model: Mock<Dependencies["model"]["ask"]>;
}

function setup(
  options: {
    judged?: StoredConversationMessage | null;
    newestFirst?: StoredConversationMessage[];
    context?: StoredGroupContext | null;
    answer?: string;
  } = {},
): Harness {
  const messages = {
    find: vi.fn<Dependencies["messages"]["find"]>(async () =>
      "judged" in options ? (options.judged ?? null) : messageOf(3, "judged"),
    ),
    history: vi.fn<Dependencies["messages"]["history"]>(
      async () => options.newestFirst ?? [],
    ),
  };
  const model = vi.fn<Dependencies["model"]["ask"]>(
    async () => options.answer ?? '{"agents":[]}',
  );
  const routing = new ConversationObserverRouting({
    messages,
    contexts: {
      promptContext: vi.fn<Dependencies["contexts"]["promptContext"]>(
        async () =>
          doubleOf<PromptContext>({ context: options.context ?? null }),
      ),
    },
    model: { ask: model },
  });
  return { routing, messages, model };
}

it("maps the stored context for a prompt", () => {
  const stored = doubleOf<StoredGroupContext>({
    summary: "s",
    decisions: ["d"],
    openItems: ["o"],
    responsibilities: ["r"],
    throughSequence: 4,
    updatedAt: "t",
    status: "current",
  });

  expect(observerContextBlock(null)).toBeNull();
  expect(observerContextBlock(stored)).toEqual({
    summary: "s",
    decisions: ["d"],
    openItems: ["o"],
    responsibilities: ["r"],
    throughSequence: 4,
    updatedAt: "t",
  });
});

it("asks the observer once with the history oldest first", async () => {
  const { routing, messages, model } = setup({
    newestFirst: [
      messageOf(3, "newest"),
      messageOf(2, "notice", "joined"),
      messageOf(1, "oldest"),
    ],
    answer: '{"agents":[{"id":"a1","reason":"fits"}]}',
  });

  const choice = await routing.choose(request);

  expect(choice).toEqual([{ agentId: "a1", reason: "fits" }]);
  expect(messages.history).toHaveBeenCalledWith("c1", 4, 20);
  expect(model).toHaveBeenCalledTimes(1);
  const asked = model.mock.calls[0]?.[0];
  expect(asked).toMatchObject({
    conversationId: "c1",
    personIds: ["p"],
    trigger: "m3",
    material: { kind: "routing" },
  });
  const prompt = asked?.prompt.prompt ?? "";
  expect(prompt.indexOf("oldest")).toBeLessThan(prompt.indexOf("newest"));
  expect(prompt).not.toContain("notice");
});

it("reads the stored context and a handoff into the material", async () => {
  const stored = doubleOf<StoredGroupContext>({
    summary: "stored",
    decisions: [],
    openItems: [],
    responsibilities: [],
    throughSequence: 2,
    updatedAt: null,
  });
  const { routing, model } = setup({ context: stored });

  await routing.choose({
    ...request,
    handoff: { personName: "Pia", agentName: "Ada" },
  });

  expect(model.mock.calls[0]?.[0]?.prompt.prompt).toContain("stored");
  expect(model.mock.calls[0]?.[0]?.prompt.instructions).toContain("Ada");
});

it("asks without history when the judged message is gone", async () => {
  const { routing, messages, model } = setup({ judged: null });

  await routing.choose(request);

  expect(messages.history).not.toHaveBeenCalled();
  expect(model).toHaveBeenCalledTimes(1);
});

it("drops older messages once the character limit is passed", async () => {
  const { routing, model } = setup({
    newestFirst: [messageOf(3, "n".repeat(12_000)), messageOf(2, "older")],
  });

  await routing.choose(request);

  const prompt = model.mock.calls[0]?.[0]?.prompt.prompt ?? "";
  expect(prompt).toContain("#3");
  expect(prompt).not.toContain("#2");
});

it("rejects an answer naming an unknown agent", async () => {
  const { routing } = setup({
    answer: '{"agents":[{"id":"zz","reason":"x"}]}',
  });

  await expect(routing.choose(request)).rejects.toThrow(
    "observer_output_invalid",
  );
});
