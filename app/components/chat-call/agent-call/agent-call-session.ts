import { readAudioPreferences } from "../audio-preferences";
import {
  MicrophoneError,
  openMicrophone,
  releaseStream,
} from "../audio-devices";

import {
  fetchAgentCallReadiness,
  recognizeInterruption,
  reportSpokenAnswer,
  streamAgentTurn,
} from "./agent-call-api";
import { AgentCallOutput } from "./agent-call-output";
import { AgentLiveCall } from "./agent-live-call";
import { AgentVoicePlayer } from "./agent-voice-player";
import { SpeechDetector } from "./speech-detector";

import type {
  AgentCallEvent,
  AgentCallFailure,
  AgentCallPath,
  AgentCallReadiness,
} from "@/definition/AgentCall";
import type { CallMicrophoneState } from "../call-audio-session";
import type { PlaybackGap } from "./agent-stream-player";
import type { SpeechDetectorEvents } from "./speech-detector";

/** What the call does now, for the bar. */
export type AgentCallActivity =
  "connecting" | "listening" | "thinking" | "speaking";

/** The times of one answer, from the end of the person's speech, in milliseconds. */
export interface AgentCallLatency {
  readonly turn: number;
  /** The path the turn ran on; the buffered path when it is not named. */
  readonly transport?: "live" | "buffered";
  /** Whether an earlier turn of the call had already run, so connections were warm. */
  readonly isWarm?: boolean;
  /** From the end of speech to the first preliminary transcript; negative before the end. */
  readonly firstPartialMs?: number | null;
  /** From the end of speech to the first audio block that was sent; negative before the end. */
  readonly firstBlockMs?: number;
  /** From the end of speech to the moment the end was detected and the audio sent. */
  readonly detectionMs: number;
  /** From the end of speech to the recognized text. */
  readonly transcriptMs: number | null;
  /** From the end of speech to the first sentence that can be spoken. */
  readonly firstSentenceMs: number | null;
  /** From the end of speech to the first audio block that arrived; live path only. */
  readonly firstAudioMs?: number | null;
  /** From the end of speech to the first audible sound of the agent. */
  readonly audibleMs: number | null;
  /** What the server measured from the complete recording. */
  readonly server: {
    readonly transcriptMs: number | null;
    readonly firstSentenceMs: number | null;
    readonly firstAudioMs: number | null;
    readonly answerMs: number | null;
  } | null;
}

/** How fast an interruption silenced the agent. */
export interface AgentCallInterruption {
  readonly turn: number;
  /** From voice onset or click through stopping the player, plus the reported output delay. */
  readonly stopMs: number;
  /** The device delay included in stopMs, or null when the browser cannot report it. */
  readonly outputLatencyMs: number | null;
  readonly heardCharacters: number;
}

/** The path each step of the call runs on. */
export interface AgentCallPaths {
  readonly recognition: AgentCallPath;
  readonly synthesis: AgentCallPath;
}

/** What the bar shows about a running call with an agent. */
export interface AgentCallState {
  readonly callId: string;
  readonly agentId: string;
  readonly microphone: CallMicrophoneState;
  readonly activity: AgentCallActivity;
  /** The step that failed; the call goes on unless it could not start. */
  readonly failure: AgentCallFailure | null;
  /** Whether the call has ended because it could not start. */
  readonly isFailedToStart: boolean;
  /** The saved voice is not offered by the model; the first voice speaks. */
  readonly isVoiceMissing: boolean;
  readonly latencies: readonly AgentCallLatency[];
  /** How recognition and voice run; `null` until the call has started. */
  readonly paths: AgentCallPaths | null;
  /** The preliminary transcript of the running utterance; live path only. */
  readonly partial: string | null;
  /** The silent stretches inside answers; live path only. */
  readonly gaps: readonly PlaybackGap[];
  readonly interruptions: readonly AgentCallInterruption[];
}

const KEPT_INTERRUPTION_MEASUREMENTS = 200;

const BUFFERED_PATHS: AgentCallPaths = {
  recognition: "buffered",
  synthesis: "buffered",
};

/** The running answer of one turn. */
interface RunningTurn {
  readonly number: number;
  readonly controller: AbortController;
  readonly endedAt: number;
  readonly sentAt: number;
  hasSentence: boolean;
  /** The server finished the answer; only the playback may still run. */
  isDone: boolean;
  transcriptAt: number | null;
  firstSentenceAt: number | null;
  audibleAt: number | null;
  server: AgentCallLatency["server"];
}

/**
 * A voice call with an agent in the browser.
 * @remarks
 * The microphone opens only when the call starts. Where the chosen
 * recognition offers preliminary transcripts, the call runs live
 * ({@link AgentLiveCall}); otherwise, and when the live connection cannot be
 * opened, it runs buffered as described here. The speech detector cuts
 * out each utterance on the device; only a finished utterance is sent, so
 * silence, noise and a muted microphone send nothing. The answer arrives
 * sentence by sentence and plays while the rest is written. Speaking while
 * the agent answers stops the playback and the answer, and tells the server
 * how much was heard.
 */
export class AgentCallSession {
  private state: AgentCallState;
  private readonly onChange: (state: AgentCallState) => void;
  private stream: MediaStream | null = null;
  private output: AgentCallOutput | null = null;
  private detector: SpeechDetector | null = null;
  private player: AgentVoicePlayer | null = null;
  private running: RunningTurn | null = null;
  private live: AgentLiveCall | null = null;
  private turnNumber = 0;
  private isClosed = false;

  public constructor(
    agentId: string,
    onChange: (state: AgentCallState) => void,
  ) {
    this.onChange = onChange;
    this.state = {
      callId: crypto.randomUUID(),
      agentId,
      microphone: "on",
      activity: "connecting",
      failure: null,
      isFailedToStart: false,
      isVoiceMissing: false,
      latencies: [],
      paths: null,
      partial: null,
      gaps: [],
      interruptions: [],
    };
  }

  /** Checks what the call needs, opens the microphone and starts to listen. */
  public async start(): Promise<void> {
    this.update({});
    const readiness = await fetchAgentCallReadiness(this.state.agentId);
    if (this.isClosed) return;
    if (readiness === null) return this.failToStart("agent_unavailable");
    if (readiness.recognition !== "ready")
      return this.failToStart("recognition_not_configured");
    if (readiness.synthesis !== "ready")
      return this.failToStart("synthesis_not_configured");
    try {
      this.stream = await openMicrophone(
        readAudioPreferences().microphone?.id ?? "",
        "all",
      );
    } catch (error: unknown) {
      this.update({
        microphone:
          error instanceof MicrophoneError ? error.failure : "unavailable",
        activity: "listening",
        isVoiceMissing: readiness.isVoiceMissing,
      });
      return;
    }
    if (this.isClosed) return releaseStream(this.stream);
    await this.startListening(this.stream, readiness);
  }

  /**
   * Mutes or unmutes the microphone; a muted call sends nothing.
   * @param isMuted - Whether the voice must stay silent.
   */
  public setMuted(isMuted: boolean): void {
    if (this.stream === null) return;
    for (const track of this.stream.getAudioTracks()) track.enabled = !isMuted;
    this.detector?.setMuted(isMuted);
    this.live?.setMuted(isMuted);
    this.update({ microphone: isMuted ? "muted" : "on" });
  }

  /** Stops the current reply on request, keeping the call ready for the next utterance. */
  public interruptPlayback(): void {
    if (this.isClosed || this.state.activity !== "speaking") return;
    if (this.live !== null) return this.live.interruptPlayback();
    this.detector?.discardCandidate();
    this.interrupt(performance.now());
  }

  /** Hangs up: stops the playback and the answer and releases the microphone. */
  public close(): void {
    if (this.isClosed) return;
    this.interrupt();
    this.isClosed = true;
    this.live?.close();
    this.live = null;
    this.detector?.close();
    this.detector = null;
    this.output?.close();
    this.output = null;
    releaseStream(this.stream);
    this.stream = null;
  }

  private async startListening(
    stream: MediaStream,
    readiness: AgentCallReadiness,
  ): Promise<void> {
    try {
      const output = new AgentCallOutput();
      this.output = output;
      await output.prepare(readAudioPreferences().speaker?.id ?? "", stream);
      if (this.isClosed) return;
      const isLive = await this.listenLive(stream, readiness, output);
      if (this.isClosed) return;
      if (!isLive) this.listen(stream, output);
      this.update({
        activity: "listening",
        isVoiceMissing: readiness.isVoiceMissing,
        paths: isLive
          ? {
              recognition: readiness.recognitionPath,
              synthesis: readiness.synthesisPath,
            }
          : BUFFERED_PATHS,
      });
    } catch {
      if (this.isClosed) return;
      this.close();
      this.failToStart("synthesis_failed");
    }
  }

  // The live path needs the streaming recognition and its connection; it reports whether it runs.
  private async listenLive(
    stream: MediaStream,
    readiness: AgentCallReadiness,
    output: AgentCallOutput,
  ): Promise<boolean> {
    if (
      readiness.recognitionPath !== "streaming" ||
      typeof WebSocket === "undefined"
    )
      return false;
    const live = new AgentLiveCall({
      agentId: this.state.agentId,
      callId: this.state.callId,
      output,
      update: (change) => this.update(change),
      read: () => this.state,
      onInterruption: (turn, heard, onset) =>
        this.noteInterruption(turn, heard, onset),
      onLost: (lastTurn, detector) => this.fallBack(lastTurn, detector),
    });
    this.live = live;
    const isLive = await live.start(stream);
    if (!isLive && this.live === live) this.live = null;
    return isLive;
  }

  // A live connection that came not back leaves the call on the buffered path.
  private fallBack(lastTurn: number, detector: SpeechDetector): void {
    this.live = null;
    // The buffered turns go on counting, so no turn of the call is taken for one before it.
    this.turnNumber = Math.max(this.turnNumber, lastTurn);
    if (this.isClosed || this.stream === null || this.output === null)
      return detector.close();
    console.warn("Pages continues the call buffered.");
    this.listen(this.stream, this.output, detector);
    this.update({
      activity: "listening",
      partial: null,
      paths: BUFFERED_PATHS,
    });
  }

  private listen(
    stream: MediaStream,
    output: AgentCallOutput,
    detector?: SpeechDetector,
  ): void {
    this.player = new AgentVoicePlayer(output, {
      onAudible: () => this.handleAudible(),
      onIdle: () => this.handleIdle(),
    });
    const events: SpeechDetectorEvents = {
      hasAnswer: () => this.running !== null,
      playbackText: () => this.player?.playbackText() ?? "",
      recognizeInterruption: (audio, signal) =>
        recognizeInterruption(this.state.agentId, audio, signal),
      onSpeechStart: (onset) => this.interrupt(onset),
      onUtterance: (audio, endedAt) => this.send(audio, endedAt),
    };
    detector?.changeListener(events);
    this.detector = detector ?? new SpeechDetector(stream, events, output);
  }

  private send(audio: Blob, endedAt: number): void {
    if (this.isClosed) return;
    this.turnNumber += 1;
    const turn: RunningTurn = {
      number: this.turnNumber,
      controller: new AbortController(),
      endedAt,
      sentAt: performance.now(),
      hasSentence: false,
      isDone: false,
      transcriptAt: null,
      firstSentenceAt: null,
      audibleAt: null,
      server: null,
    };
    this.running = turn;
    this.player?.startAnswer();
    this.update({ activity: "thinking", failure: null });
    void streamAgentTurn({
      agentId: this.state.agentId,
      callId: this.state.callId,
      turn: turn.number,
      audio,
      signal: turn.controller.signal,
      onEvent: (event) => this.handleEvent(turn, event),
    });
  }

  private handleEvent(turn: RunningTurn, event: AgentCallEvent): void {
    if (this.isClosed || this.running !== turn) return;
    if (event.type === "transcript") turn.transcriptAt = performance.now();
    if (event.type === "silent" || event.type === "duplicate")
      this.finishTurn(turn, "listening");
    if (event.type === "failed") this.failTurn(turn, event.code);
    if (event.type === "sentence") {
      turn.hasSentence = true;
      turn.firstSentenceAt ??= performance.now();
      this.player?.enqueue(event);
      this.update({ activity: "speaking" });
    }
    if (event.type === "done") {
      turn.server = event.timings;
      turn.isDone = true;
      const isPlaying = this.player?.isPlaying === true;
      if (!isPlaying) this.running = null;
      this.update({ activity: isPlaying ? "speaking" : "listening" });
    }
  }

  private finishTurn(turn: RunningTurn, activity: AgentCallActivity): void {
    if (this.running === turn && !turn.hasSentence) this.running = null;
    this.update({ activity });
  }

  private failTurn(turn: RunningTurn, code: AgentCallFailure): void {
    turn.isDone = true;
    const isPlaying = this.player?.isPlaying === true;
    if (this.running === turn && !isPlaying) this.running = null;
    this.update({
      activity: isPlaying ? "speaking" : "listening",
      failure: code,
    });
  }

  private handleAudible(): void {
    const turn = this.running;
    if (turn === null || turn.audibleAt !== null) return;
    turn.audibleAt = performance.now();
    const since = (at: number | null): number | null =>
      at === null ? null : Math.round(at - turn.endedAt);
    const latency: AgentCallLatency = {
      turn: turn.number,
      transport: "buffered",
      isWarm: turn.number > 1,
      detectionMs: Math.round(turn.sentAt - turn.endedAt),
      transcriptMs: since(turn.transcriptAt),
      firstSentenceMs: since(turn.firstSentenceAt),
      audibleMs: since(turn.audibleAt),
      server: turn.server,
    };
    console.info("[pages] agent call latency", latency);
    this.update({ latencies: [...this.state.latencies, latency] });
  }

  private handleIdle(): void {
    if (this.running?.isDone === true) this.running = null;
    // Between two sentences of a running answer the voice is only waiting for the next one.
    if (this.running !== null) return;
    if (this.state.activity === "speaking")
      this.update({ activity: "listening" });
  }

  /** Stops what the agent says and writes, because the person speaks or hangs up. */
  private interrupt(onset?: number): void {
    const turn = this.running;
    const player = this.player;
    if (turn === null && player?.isPlaying !== true) return;
    this.running = null;
    const heard = player?.stop() ?? 0;
    if (turn === null) return;
    turn.controller.abort();
    if (turn.hasSentence) {
      if (onset !== undefined) this.noteInterruption(turn.number, heard, onset);
      void reportSpokenAnswer({
        agentId: this.state.agentId,
        callId: this.state.callId,
        turn: turn.number,
        spokenCharacters: heard,
      });
    }
    if (!this.isClosed) this.update({ activity: "listening" });
  }

  private noteInterruption(
    turn: number,
    heardCharacters: number,
    onset: number,
  ): void {
    const outputLatencyMs = this.output?.outputLatencyMs ?? null;
    const interruption: AgentCallInterruption = {
      turn,
      heardCharacters,
      outputLatencyMs,
      stopMs: Math.round(performance.now() - onset + (outputLatencyMs ?? 0)),
    };
    console.info("[pages] agent call interruption", interruption);
    this.update({
      interruptions: [...this.state.interruptions, interruption].slice(
        -KEPT_INTERRUPTION_MEASUREMENTS,
      ),
    });
  }

  private failToStart(code: AgentCallFailure): void {
    this.update({
      failure: code,
      isFailedToStart: true,
      activity: "listening",
    });
  }

  private update(change: Partial<AgentCallState>): void {
    this.state = { ...this.state, ...change };
    this.onChange(this.state);
  }
}
