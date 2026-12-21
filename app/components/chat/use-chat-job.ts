import { useEffect, useRef, useState } from "react";

import { ChatClientError, chatApi, chatErrorCode } from "@/app/lib/chat-client";
import {
  readChatJobResult,
  readChatSendResult,
} from "@/app/lib/chat-job-client";
import { createRandomUuid } from "@/app/lib/random-uuid";

import {
  applyChatJobUpdate,
  isChatJobRunning,
  mergeFinishedChatJob,
  startChatLiveJob,
} from "./chat-job-state";

import type { Dispatch, SetStateAction } from "react";
import type { ChatJob, ChatJobUpdate } from "@/definition/ChatJob";
import type { ChatLiveJob } from "./chat-job-state";
import type { ChatView } from "./use-chat-uploads";

/** How long the panel waits between two reads of a running job's journal. */
const POLL_INTERVAL_MS = 800;
const POLL_RETRY_INTERVAL_MS = 3_000;

/** The Pica job of the open conversation, as the panel follows it. */
export interface ChatJobs {
  /** The newest job of the open conversation, while it runs or when it did not complete. */
  readonly live: ChatLiveJob | null;
  readonly isRunning: boolean;
  readonly isResuming: boolean;
  /** Continues only the interrupted job the person is looking at. */
  resume(): void;
  /** Follows a job that was just started; its journal is read from the start. */
  attach(job: ChatJob): void;
  /** Asks the server to stop the running job; closing the panel never does. */
  stop(): void;
}

interface ChatJobOptions {
  readonly isOpen: boolean;
  readonly view: ChatView;
  /** Reads the conversation again; must keep its identity between renders. */
  readonly reload: (sessionId: string) => Promise<void>;
  readonly setError: (code: string | null) => void;
}

/**
 * Whether the journal still has entries to read: until its end entry while
 * the job runs, and for an ended job until one read found no further page.
 */
function isPolling(live: ChatLiveJob | null): live is ChatLiveJob {
  return (
    live !== null &&
    live.ended === null &&
    (live.job.state === "running" ||
      !live.hasRead ||
      live.hasMore ||
      live.readError !== null)
  );
}

/** Reads the journal of a job after the cursor the panel applied last. */
async function readJournal(
  following: ChatLiveJob,
  signal: AbortSignal,
): Promise<ChatJobUpdate> {
  const { job, cursor } = following;
  const update = readChatJobResult(
    await chatApi(
      {
        intent: "job",
        sessionId: job.sessionId,
        jobId: job.id,
        after: cursor,
      },
      signal,
    ),
  );
  if (update === null) throw new ChatClientError("jobMissing");
  return update;
}

/** The job the panel shows: not one of another conversation, not a completed one. */
function shownJob(visible: ChatLiveJob | null): ChatLiveJob | null {
  return visible !== null && visible.ended?.state !== "completed"
    ? visible
    : null;
}

/**
 * Reads the journal of the followed job, page after page, then at an interval.
 * @param following - The job to read, or `null` to read nothing.
 * @param setLive - Receives each applied read.
 * @param reload - Reads the conversation again after a stored answer or the end.
 */
function useJournalReads(
  following: ChatLiveJob | null,
  setLive: Dispatch<SetStateAction<ChatLiveJob | null>>,
  reload: (sessionId: string) => Promise<void>,
): void {
  useEffect(() => {
    if (following === null) return undefined;
    const current: ChatLiveJob = following;
    let isCurrent = true;
    const controller = new AbortController();
    let isReading = false;
    async function read(): Promise<void> {
      if (isReading) return;
      isReading = true;
      try {
        const update = await readJournal(current, controller.signal);
        if (!isCurrent) return;
        const applied = applyChatJobUpdate(current, update);
        setLive((known) => (known === current ? applied.live : known));
        if (applied.needsReload) await reload(current.job.sessionId);
      } catch (failure: unknown) {
        if (!isCurrent) return;
        const readError = chatErrorCode(failure);
        setLive((known) =>
          known === current ? { ...current, hasMore: false, readError } : known,
        );
      }
    }
    const interval =
      current.readError === null ? POLL_INTERVAL_MS : POLL_RETRY_INTERVAL_MS;
    const retry = (): void => void read();
    const timer = setTimeout(retry, current.hasMore ? 0 : interval);
    window.addEventListener("online", retry);
    return () => {
      isCurrent = false;
      controller.abort();
      window.removeEventListener("online", retry);
      clearTimeout(timer);
    };
  }, [following, setLive, reload]);
}

/**
 * Follows the server-side Pica job of the open conversation.
 * @remarks
 * The job runs on the server; the panel only reads its journal after the last
 * applied entry, so leaving and returning shows the current state without a
 * gap or a repetition. A stale page leaves the last applied cursor intact.
 * A hidden panel stops reading and continues from its cursor when shown.
 */
export function useChatJob({
  isOpen,
  view,
  reload,
  setError,
}: ChatJobOptions): ChatJobs {
  const [live, setLive] = useState<ChatLiveJob | null>(null);
  const [namedId, setNamedId] = useState<string | null>(null);
  const [isResuming, setResuming] = useState(false);
  const resuming = useRef(false);
  const sessionId = view.session?.id ?? null;
  const latest = view.activity?.job ?? null;

  // A job the conversation names anew is followed unless it is the one followed already.
  if (latest !== null && latest.id !== namedId) {
    setNamedId(latest.id);
    if (live?.job.id !== latest.id)
      setLive(latest.state === "completed" ? null : startChatLiveJob(latest));
  }
  const synchronized = mergeFinishedChatJob(live, latest);
  if (synchronized !== live) setLive(synchronized);

  const visible = live?.job.sessionId === sessionId ? live : null;
  useJournalReads(
    isOpen && isPolling(visible) ? visible : null,
    setLive,
    reload,
  );

  function attach(job: ChatJob): void {
    setLive(startChatLiveJob(job));
  }

  async function resume(): Promise<void> {
    if (!visible || resuming.current) return;
    const { job, ended } = visible;
    if ((ended?.state ?? job.state) !== "interrupted") return;
    resuming.current = true;
    setResuming(true);
    setError(null);
    try {
      const sent = readChatSendResult(
        await chatApi({
          intent: "send",
          message: {
            sessionId: job.sessionId,
            resumeJobId: job.id,
            requestId: createRandomUuid(),
          },
        }),
      );
      if (sent.kind === "job")
        setLive((current) =>
          current?.job.id === job.id ? startChatLiveJob(sent.job.job) : current,
        );
    } catch (failure: unknown) {
      setError(chatErrorCode(failure));
    } finally {
      resuming.current = false;
      setResuming(false);
      await reload(job.sessionId);
    }
  }

  function stop(): void {
    if (visible === null) return;
    void chatApi({ intent: "stop", sessionId: visible.job.sessionId }).catch(
      (failure: unknown) => setError(chatErrorCode(failure)),
    );
  }

  return {
    live: shownJob(visible),
    isRunning: isChatJobRunning(visible),
    isResuming,
    resume: () => void resume(),
    attach,
    stop,
  };
}
