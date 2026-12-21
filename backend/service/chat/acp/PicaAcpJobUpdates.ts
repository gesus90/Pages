import { notePicaNativeTool } from "./PicaAcpNativeToolRecord";
import { PicaAcpUpdates } from "./PicaAcpUpdates";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaAcpAnswerOutput } from "./PicaAcpAnswerOutput";
import type { PicaAcpCredential } from "./PicaAcpCredential";
import type { PicaAcpJobDependencies } from "./PicaAcpJobDependencies";
import type { PicaAcpJobSpecification } from "./PicaAcpJobSpecification";
import type { PicaAcpJournal } from "./PicaAcpJournal";
import type { PicaAcpPrompt } from "./PicaAcpPrompt";
import type { PicaAcpThreadWatch } from "./PicaAcpThreadWatch";
import type { PicaAcpUsage } from "./PicaAcpUsage";

/** What the update stream of a Pica job writes to. */
export interface PicaAcpJobUpdateTarget {
  readonly specification: PicaAcpJobSpecification;
  readonly dependencies: Pick<PicaAcpJobDependencies, "liveAnswer" | "recipes">;
  readonly credential: PicaAcpCredential;
  readonly prompt: PicaAcpPrompt;
  readonly journal: PicaAcpJournal;
  readonly usage: PicaAcpUsage;
  readonly thread: PicaAcpThreadWatch;
  readonly answerOutput: PicaAcpAnswerOutput;
  readonly notedNativeCalls: Set<string>;
  readonly context: () => RuntimeExecutionContext;
  readonly onSteering: (canSteer: boolean) => void;
  readonly onPromptEnded: (turn: number) => void;
}

/** Builds the update listener for one Pica ACP job. */
export function createPicaAcpUpdates(
  target: PicaAcpJobUpdateTarget,
): PicaAcpUpdates {
  const { specification, dependencies, credential } = target;
  const hasNativeTools =
    specification.run.runner.isManagedPicaCodex === true ||
    specification.run.options.access === "yolo";
  return new PicaAcpUpdates(
    {
      activity: () => target.journal.noteActivity(),
      picaCodex: {
        catalog: () => credential.catalog(target.context().signal),
        capture: () => credential.capture(target.context()),
      },
      ...(specification.agent.connection.provider === "claude_code"
        ? { picaHelper: () => credential.helperPath() }
        : {}),
      steering: (supported, capabilities) => {
        // Codex can start another turn itself on a late steer. Only Pages may choose its access.
        const canSteer =
          supported && !specification.run.runner.isManagedPicaCodex;
        target.prompt.negotiated(capabilities);
        target.onSteering(canSteer);
        target.journal.note({ kind: "capabilities", canSteer });
      },
      text: (turn, isReset, delta) => target.journal.text(turn, isReset, delta),
      thought: (turn, delta) => dependencies.liveAnswer?.thought(turn, delta),
      context: (context, cost) => target.usage.recordContext(context, cost),
      compaction: (compaction) =>
        target.journal.note({ kind: "compaction", ...compaction }),
      promptEnded: (turn, tokens) => {
        target.onPromptEnded(turn);
        if (credential.boundTurn === turn) credential.revoke();
        target.usage.recordTokens(turn, tokens);
      },
      threadStatus: (isActive) => target.thread.observe(isActive),
      content: (turn, block) => target.answerOutput.take(turn, block),
      closed: () => target.thread.close(),
      // Record built-in tools for both Codex access levels and for employees with host tools.
      ...(hasNativeTools
        ? {
            nativeTool: (event) => {
              target.journal.note({ kind: "tool", ...event });
              notePicaNativeTool(
                event,
                target.notedNativeCalls,
                dependencies.recipes,
              );
            },
          }
        : {}),
    },
    specification.run.runner,
  );
}
