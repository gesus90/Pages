import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { ConversationVoiceRecognition } from "./ConversationVoiceRecognition";

import type { WikiFileStore } from "@/backend/storage/WikiFileStore";
import type { Mock } from "vitest";
import type { ConversationVoiceRecognitionDependencies } from "./ConversationVoiceRecognition";
import type { ConversationTranscriptionOutcome } from "./ConversationTranscriber";
import type { StoredConversationVoiceFile } from "./ConversationVoiceStore";

const FILE: StoredConversationVoiceFile = {
  storageName: "voice-1",
  mimeType: "audio/wav",
  sizeBytes: 10,
  durationMs: 500,
};

const DECLARATION = { mimeType: "audio/wav", durationMs: 500 };

interface Setup {
  readonly recognition: ConversationVoiceRecognition;
  readonly discard: Mock<() => Promise<void>>;
  readonly open: Mock<(storageName: string) => void>;
  readonly transcribe: Mock<
    ConversationVoiceRecognitionDependencies["transcriber"]["transcribe"]
  >;
}

async function* noBytes(): AsyncGenerator<Uint8Array> {
  await Promise.resolve();
  yield new Uint8Array();
}

function setup(outcome: ConversationTranscriptionOutcome): Setup {
  const discard = vi.fn(() => Promise.resolve());
  const open = vi.fn<(storageName: string) => void>();
  const transcribe = vi.fn<
    ConversationVoiceRecognitionDependencies["transcriber"]["transcribe"]
  >((input) => {
    input.open();
    return Promise.resolve(outcome);
  });
  const recognition = new ConversationVoiceRecognition({
    voices: {
      declare: () => ({ format: "wav", durationMs: 500 }),
      store: () => Promise.resolve(FILE),
      discard,
    },
    files: { open: open as unknown as WikiFileStore["open"] },
    transcriber: { transcribe },
  });
  return { recognition, discard, open, transcribe };
}

it("returns the trimmed text, cut to the limit, and removes the audio", async () => {
  const { recognition, discard, open, transcribe } = setup({
    ok: true,
    text: "  héllo wörld ",
  });
  expect(await recognition.recognize(DECLARATION, noBytes(), 5)).toBe("héllo");
  expect(open).toHaveBeenCalledWith("voice-1");
  expect(transcribe).toHaveBeenCalledWith(
    expect.objectContaining({ mimeType: "audio/wav", sizeBytes: 10 }),
  );
  expect(discard).toHaveBeenCalledWith(FILE);
});

it("refuses an empty text or a failed recognition and still removes the audio", async () => {
  for (const outcome of [{ ok: true, text: "   " }, { ok: false }] as const) {
    const { recognition, discard } = setup(outcome);
    await expect(
      recognition.recognize(DECLARATION, noBytes(), 50),
    ).rejects.toThrow(ConversationError);
    expect(discard).toHaveBeenCalledWith(FILE);
  }
});
