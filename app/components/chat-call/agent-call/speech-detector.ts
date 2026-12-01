import {
  encodeWav,
  joinSamples,
  resampleTo16k,
} from "@/app/components/settings/agents/speech-settings/wav-recording";

import type { AgentCallOutput } from "./agent-call-output";

/** How an utterance of the streaming detector ended. */
export interface SpeechEnding {
  /** When the speech ended, on the clock of `performance.now()`. */
  readonly endedAt: number;
  /** How many of the blocks sent last belong to the closing pause. */
  readonly trailingBlocks: number;
  /** `false` when the utterance was shorter than a word or muted, so nothing may come of it. */
  readonly isKept: boolean;
}

/** What the detector tells about the voice of the person. */
export interface SpeechDetectorEvents {
  /** Whether a new utterance would interrupt a pending or playing answer. */
  readonly hasAnswer: () => boolean;
  /** Words being rendered near the current microphone block. */
  readonly playbackText: () => string;
  /** Reads a short sample without opening a new conversation turn. */
  readonly recognizeInterruption: (
    audio: Blob,
    signal: AbortSignal,
  ) => Promise<string | null>;
  /** The first loud microphone block, on the performance clock, including confirmation time. */
  readonly onSpeechStart: (onset: number) => void;
  /** The person finished an utterance of real speech: a 16 kHz WAV file and when the speech ended. */
  readonly onUtterance?: (audio: Blob, endedAt: number) => void;
  /** Streaming: one block of the running utterance as 16-bit samples at 16 kHz, from its start on. */
  readonly onBlock?: (samples: Int16Array) => void;
  /** Streaming: the person has paused; `trailingBlocks` of the blocks sent are this pause. */
  readonly onPause?: (trailingBlocks: number) => void;
  /** Streaming: the utterance is over. */
  readonly onEnd?: (ending: SpeechEnding) => void;
  /** The person's input level, from 0 to 1, for the display. */
  readonly onLevel?: (level: number) => void;
}

const BLOCK_SIZE = 2048;

/** The level below which nothing counts as speech, whatever the room sounds like. */
const MINIMUM_THRESHOLD = 0.015;

/** How much louder than the background a block has to be. */
const NOISE_FACTOR = 3;

/** How long the person has to be quiet before the utterance is over, in milliseconds. */
const END_SILENCE_MS = 600;

/** The speech it takes to start an utterance, in milliseconds; a click is shorter. */
const START_SPEECH_MS = 90;

/** Start retaining a possible short command before the first vowel is over. */
const CANDIDATE_START_MS = 60;
const FIRST_PROBE_MS = 400;
const NEXT_PROBE_MS = 650;
const PROBE_PAUSE_MS = 100;
const PROBE_WINDOW_MS = 1_800;

/**
 * The shortest stretch of speech that is sent, in milliseconds. A short “Ja”
 * must arrive; the server rejects coughs, clicks and hesitation sounds by
 * their signal and their transcript.
 */
const MINIMUM_UTTERANCE_MS = 200;

/** The longest utterance; a longer one is cut here and sent. */
const MAXIMUM_UTTERANCE_MS = 30_000;

/** The sound before the first loud block that is kept, in milliseconds. */
const PREROLL_MS = 300;

/** The quiet after which recognition may start before the end is certain, in milliseconds. */
const PAUSE_HINT_MS = 200;

/** Covers output buffering, the acoustic path and the microphone's capture delay. */
const ECHO_HISTORY_SECONDS = 0.5;

/** Limit work on the audio callback while accounting for several reflections. */
const ECHO_PATHS = 8;

/** Minimum fraction of microphone power a playback match must explain. */
const MINIMUM_ECHO_POWER_SHARE = 0.12;

/** Residual-to-microphone RMS ratio used after subtracting matching playback. */
const ECHO_RESIDUAL_RATIO = 0.18;

/** Turns a block of the microphone into 16-bit samples at 16 kHz. */
function pcmBlockOf(block: Float32Array, sampleRate: number): Int16Array {
  const samples = resampleTo16k(block, sampleRate);
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    pcm[index] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return pcm;
}

/** The root mean square level of one mono audio block. */
function levelOf(block: Float32Array): number {
  let sum = 0;
  for (const sample of block) sum += sample * sample;
  return Math.sqrt(sum / block.length);
}

// Average before decimating so the delay search follows the speech band.
function averageGroups(
  samples: Float32Array,
  groups: Float32Array,
  stride: number,
): void {
  for (let group = 0; group < groups.length; group += 1) {
    let sum = 0;
    const start = group * stride;
    for (let index = start; index < start + stride; index += 1)
      sum += samples[index];
    groups[group] = sum / stride;
  }
}

interface EchoMatch {
  readonly start: number;
  readonly bassGain: number;
  readonly trebleGain: number;
  readonly energy: number;
}

function coarseMatchStart(
  microphone: Float32Array,
  history: Float32Array,
  cumulativeEnergy: Float64Array,
): number {
  let bestEnergy = 0;
  let bestStart = 0;
  for (let start = 0; start <= history.length - microphone.length; start += 1) {
    const energy =
      cumulativeEnergy[start + microphone.length] - cumulativeEnergy[start];
    if (energy <= 1e-12) continue;
    let dot = 0;
    for (let index = 0; index < microphone.length; index += 1)
      dot += history[start + index] * microphone[index];
    const matched = (dot * dot) / energy;
    if (matched > bestEnergy) {
      bestStart = start;
      bestEnergy = matched;
    }
  }
  return bestStart;
}

/** Removes delayed copies of the rendered voice before detection and pre-roll. */
class PlaybackEchoFilter {
  private readonly history: Float32Array;
  private readonly bass: Float32Array;
  private readonly bassWeight: number;
  private readonly coarseHistory: Float32Array;
  private readonly cumulativeEnergy: Float64Array;
  private readonly coarseBlock: Float32Array;
  private readonly stride: number;
  private readonly prediction = new Float32Array(BLOCK_SIZE);
  private roomPaths: EchoMatch[] = [];
  private remainingSamples = 0;

  public constructor(sampleRate: number) {
    this.stride = 2 ** Math.max(0, Math.ceil(Math.log2(sampleRate / 4_000)));
    const groups = Math.ceil((sampleRate * ECHO_HISTORY_SECONDS) / this.stride);
    this.history = new Float32Array(groups * this.stride + BLOCK_SIZE);
    this.bass = new Float32Array(this.history.length);
    this.bassWeight = 1 - Math.exp((-2 * Math.PI * 1_500) / sampleRate);
    this.coarseHistory = new Float32Array(this.history.length / this.stride);
    this.cumulativeEnergy = new Float64Array(this.coarseHistory.length + 1);
    this.coarseBlock = new Float32Array(BLOCK_SIZE / this.stride);
  }

  /** Whether the rendered signal can still reach the microphone. */
  public get hasPlayback(): boolean {
    return this.remainingSamples > 0;
  }

  /** Subtracts matching playback in place, including its tail after a stop. */
  public subtract(microphone: Float32Array, playback: Float32Array): void {
    if (playback.some((sample) => sample !== 0))
      this.remainingSamples = this.history.length;
    if (this.remainingSamples <= 0) return;
    this.remainingSamples -= BLOCK_SIZE;
    this.remember(playback);

    const originalLevel = levelOf(microphone);
    if (originalLevel === 0) return;
    const scale = this.subtractRoom(microphone, originalLevel);
    let level = levelOf(microphone);
    const matches: EchoMatch[] = [];
    for (let path = 0; path < ECHO_PATHS; path += 1) {
      if (level <= originalLevel * ECHO_RESIDUAL_RATIO) break;
      const match = this.match(microphone);
      // Ignore incidental similarities between two independent voices.
      if (match.energy < MINIMUM_ECHO_POWER_SHARE * level * level * BLOCK_SIZE)
        break;
      matches.push(match);
      this.mix(microphone, match, -1);
      level = levelOf(microphone);
    }
    if (matches.length > 0 && level < originalLevel * 0.45)
      this.rememberRoom(scale, matches);
    // When the known room response matches and reflections consume almost
    // the entire search budget, allow for the remaining diffuse echo.
    const hasReverberation = scale > 0 && matches.length >= ECHO_PATHS - 1;
    const residualRatio = hasReverberation ? 0.32 : ECHO_RESIDUAL_RATIO;
    if (level <= originalLevel * residualRatio) microphone.fill(0);
  }

  // Reuse the measured room response only as far as it predicts this block.
  // A new voice can then survive even if it is much quieter than the echo.
  private subtractRoom(microphone: Float32Array, level: number): number {
    if (this.roomPaths.length === 0) return 0;
    this.prediction.fill(0);
    for (const path of this.roomPaths) this.mix(this.prediction, path, 1);
    let dot = 0;
    let energy = 0;
    for (let index = 0; index < microphone.length; index += 1) {
      const sample = this.prediction[index];
      dot += sample * microphone[index];
      energy += sample * sample;
    }
    const scale = energy > 0 ? dot / energy : 0;
    const minimumEnergy = MINIMUM_ECHO_POWER_SHARE * level * level * BLOCK_SIZE;
    if (scale <= 0 || dot * scale < minimumEnergy) return 0;
    for (let index = 0; index < microphone.length; index += 1)
      microphone[index] -= scale * this.prediction[index];
    return scale;
  }

  private rememberRoom(scale: number, matches: EchoMatch[]): void {
    const retained =
      scale > 0
        ? this.roomPaths.map((path) => ({
            ...path,
            bassGain: path.bassGain * scale,
            trebleGain: path.trebleGain * scale,
            energy: path.energy * scale * scale,
          }))
        : [];
    for (const match of matches) {
      const prior = retained.find((path) => path.start === match.start);
      if (prior === undefined) retained.push({ ...match });
      else {
        prior.bassGain += match.bassGain;
        prior.trebleGain += match.trebleGain;
        prior.energy += match.energy;
      }
    }
    this.roomPaths = retained
      .sort((left, right) => right.energy - left.energy)
      .slice(0, ECHO_PATHS * 2);
  }

  private mix(block: Float32Array, match: EchoMatch, scale: number): void {
    for (let index = 0; index < block.length; index += 1) {
      const at = match.start + index;
      const bass = this.bass[at];
      const treble = this.history[at] - bass;
      block[index] +=
        scale * (match.bassGain * bass + match.trebleGain * treble);
    }
  }

  private remember(playback: Float32Array): void {
    const start = this.history.length - BLOCK_SIZE;
    this.history.copyWithin(0, BLOCK_SIZE);
    this.history.set(playback, start);
    this.bass.copyWithin(0, BLOCK_SIZE);
    let bass = this.bass[start - 1];
    for (let index = 0; index < playback.length; index += 1) {
      bass += this.bassWeight * (playback[index] - bass);
      this.bass[start + index] = bass;
    }
    this.coarseHistory.copyWithin(0, this.coarseBlock.length);
    averageGroups(playback, this.coarseBlock, this.stride);
    this.coarseHistory.set(
      this.coarseBlock,
      this.coarseHistory.length - this.coarseBlock.length,
    );
    for (let index = 0; index < this.coarseHistory.length; index += 1) {
      const sample = this.coarseHistory[index];
      this.cumulativeEnergy[index + 1] =
        this.cumulativeEnergy[index] + sample * sample;
    }
  }

  private match(microphone: Float32Array): EchoMatch {
    averageGroups(microphone, this.coarseBlock, this.stride);
    const coarse = coarseMatchStart(
      this.coarseBlock,
      this.coarseHistory,
      this.cumulativeEnergy,
    );
    const center = coarse * this.stride;
    const first = Math.max(0, center - this.stride);
    const last = Math.min(
      this.history.length - BLOCK_SIZE,
      center + this.stride,
    );
    let best = this.matchAt(microphone, first);
    for (let start = first + 1; start <= last; start += 1) {
      const match = this.matchAt(microphone, start);
      if (match.energy > best.energy) best = match;
    }
    return best;
  }

  // Fit two band gains by least squares. A speaker and a room can colour the
  // same voice quite differently from its digital playback reference.
  private matchAt(microphone: Float32Array, start: number): EchoMatch {
    let bassPower = 1e-10;
    let treblePower = 1e-10;
    let cross = 0;
    let bassDot = 0;
    let trebleDot = 0;
    for (let index = 0; index < microphone.length; index += 1) {
      const bass = this.bass[start + index];
      const treble = this.history[start + index] - bass;
      bassPower += bass * bass;
      treblePower += treble * treble;
      cross += bass * treble;
      bassDot += bass * microphone[index];
      trebleDot += treble * microphone[index];
    }
    const determinant = bassPower * treblePower - cross * cross;
    const bassGain = (treblePower * bassDot - cross * trebleDot) / determinant;
    const trebleGain = (bassPower * trebleDot - cross * bassDot) / determinant;
    return {
      start,
      bassGain,
      trebleGain,
      energy: bassGain * bassDot + trebleGain * trebleDot,
    };
  }
}

interface InterruptionCandidate {
  readonly controller: AbortController;
  /** One snapshot per block, taken while it could be heard on the speaker. */
  readonly references: string[];
  checkedBlocks: number;
  checkedSpeechMs: number;
  isChecking: boolean;
}

function normalizedWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .normalize("NFKC")
    .match(/[\p{L}\p{N}]+/gu);
  return (words ?? []).map((word) => (word === "stopp" ? "stop" : word));
}

// The player reports overlapping windows. Join them before comparing a
// transcript that spans a word or phrase boundary.
function isPlaybackText(text: string, references: readonly string[]): boolean {
  const heard = normalizedWords(text);
  if (heard.length === 0) return true;
  const words: string[] = [];
  let previous = "";
  for (const reference of references) {
    if (previous === reference) continue;
    previous = reference;
    const next = normalizedWords(reference);
    let overlap = Math.min(words.length, next.length);
    while (
      overlap > 0 &&
      !next
        .slice(0, overlap)
        .every((word, index) => words[words.length - overlap + index] === word)
    )
      overlap -= 1;
    words.push(...next.slice(overlap));
  }
  return ` ${words.join(" ")} `.includes(` ${heard.join(" ")} `);
}

/**
 * Captures echo-filtered utterances and preserves their onsets across both
 * call transports. During an answer or its acoustic tail, only a recognition
 * probe is sent until its transcript contains words distinct from playback.
 */
export class SpeechDetector {
  private events: SpeechDetectorEvents;
  private readonly context: AudioContext;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly playback: GainNode;
  private readonly inputs: ChannelMergerNode;
  private readonly echo: PlaybackEchoFilter;
  private readonly processor: ScriptProcessorNode;
  private readonly blockMs: number;
  private readonly preroll: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  private background = MINIMUM_THRESHOLD / NOISE_FACTOR;
  private loudMs = 0;
  private quietMs = 0;
  private speechMs = 0;
  private isSpeaking = false;
  private isPauseTold = false;
  private quietBlocks = 0;
  private isMuted = false;
  private candidate: InterruptionCandidate | null = null;
  private needsConfirmation = false;
  private isConfirmed = false;
  private onset = 0;
  private lastVoicedAt = 0;
  private isClosed = false;

  public constructor(
    stream: MediaStream,
    events: SpeechDetectorEvents,
    output: AgentCallOutput,
  ) {
    this.events = events;
    this.context = output.context;
    this.blockMs = (BLOCK_SIZE / this.context.sampleRate) * 1000;
    this.source = this.context.createMediaStreamSource(stream);
    this.playback = output.input;
    this.inputs = this.context.createChannelMerger(2);
    this.echo = new PlaybackEchoFilter(this.context.sampleRate);
    this.processor = this.context.createScriptProcessor(BLOCK_SIZE, 2, 1);
    this.processor.onaudioprocess = (event) => {
      const microphone = new Float32Array(event.inputBuffer.getChannelData(0));
      this.echo.subtract(microphone, event.inputBuffer.getChannelData(1));
      this.handleBlock(microphone);
    };
    this.source.connect(this.inputs, 0, 0);
    this.playback.connect(this.inputs, 0, 1);
    this.inputs.connect(this.processor);
    // A processor only runs while it is connected to the output; its output stays silent.
    this.processor.connect(this.context.destination);
  }

  /** Drops the unfinished recording and keeps the room and playback history for the new listener. */
  public changeListener(events: SpeechDetectorEvents): void {
    this.drop();
    this.events = events;
  }

  /**
   * Mutes or unmutes the detector.
   * @param isMuted - Whether nothing the microphone hears may be sent.
   */
  public setMuted(isMuted: boolean): void {
    this.isMuted = isMuted;
    if (isMuted) this.drop();
  }

  /** A manual stop supersedes an unconfirmed microphone candidate. */
  public discardCandidate(): void {
    if (!this.isSpeaking || this.candidate !== null) this.reset();
  }

  /** Stops listening and drops what was recorded. */
  public close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.processor.onaudioprocess = null;
    this.source.disconnect();
    this.playback.disconnect(this.inputs);
    this.inputs.disconnect();
    this.processor.disconnect();
    this.drop();
  }

  private handleBlock(block: Float32Array): void {
    if (this.isClosed) return;
    if (this.isMuted) {
      this.events.onLevel?.(0);
      return;
    }
    const level = levelOf(block);
    this.events.onLevel?.(Math.min(1, level * 8));
    const threshold = Math.max(
      MINIMUM_THRESHOLD,
      this.background * NOISE_FACTOR,
    );
    if (!this.isSpeaking) {
      this.listenForOnset(block, level, threshold);
      return;
    }
    this.record(block, level >= threshold);
  }

  private listenForOnset(
    block: Float32Array,
    level: number,
    threshold: number,
  ): void {
    this.rememberPreroll(block);
    if (level < threshold) {
      this.loudMs = 0;
      this.needsConfirmation = false;
      this.background = this.background * 0.95 + level * 0.05;
      return;
    }
    this.needsConfirmation ||=
      this.events.hasAnswer() ||
      this.echo.hasPlayback ||
      this.events.playbackText() !== "";
    if (this.loudMs === 0) this.onset = performance.now() - this.blockMs;
    this.loudMs += this.blockMs;
    const required = this.needsConfirmation
      ? CANDIDATE_START_MS
      : START_SPEECH_MS;
    if (this.loudMs < required) return;
    this.isSpeaking = true;
    this.lastVoicedAt = performance.now();
    this.speechMs = this.loudMs;
    this.utterance = this.preroll.splice(0);
    if (this.needsConfirmation) {
      const playback = this.events.playbackText();
      this.candidate = {
        controller: new AbortController(),
        references: this.utterance.map(() => playback),
        checkedBlocks: 0,
        checkedSpeechMs: 0,
        isChecking: false,
      };
    } else this.publishStart();
  }

  private record(block: Float32Array, isVoiced: boolean): void {
    // Once the end is known, wait for an outstanding recognition without
    // extending the recording with silence or growing its buffer indefinitely.
    if (this.utterance.length * this.blockMs >= MAXIMUM_UTTERANCE_MS) return;
    if (!isVoiced && this.quietMs >= END_SILENCE_MS) return;
    this.utterance.push(block);
    if (this.candidate === null) this.stream(block);
    else this.candidate.references.push(this.events.playbackText());
    if (isVoiced) {
      this.lastVoicedAt = performance.now();
      this.speechMs += this.blockMs;
      this.quietMs = 0;
      this.quietBlocks = 0;
      this.isPauseTold = false;
    } else {
      this.quietMs += this.blockMs;
      this.quietBlocks += 1;
    }
    this.advance();
  }

  private advance(): void {
    const isEnded =
      this.quietMs >= END_SILENCE_MS ||
      this.utterance.length * this.blockMs >= MAXIMUM_UTTERANCE_MS;
    const candidate = this.candidate;
    if (candidate === null) {
      this.reportPause();
      if (isEnded) this.finish();
      return;
    }
    if (candidate.isChecking) return;
    const voicedEnd = this.utterance.length - this.quietBlocks;
    const interval =
      candidate.checkedBlocks === 0 ? FIRST_PROBE_MS : NEXT_PROBE_MS;
    const isDue =
      this.speechMs - candidate.checkedSpeechMs >= interval ||
      this.quietMs >= PROBE_PAUSE_MS ||
      isEnded;
    if (isDue && voicedEnd > candidate.checkedBlocks) {
      void this.checkCandidate(candidate, voicedEnd);
    } else if (isEnded) this.reset();
  }

  private async checkCandidate(
    candidate: InterruptionCandidate,
    voicedEnd: number,
  ): Promise<void> {
    candidate.isChecking = true;
    candidate.checkedBlocks = voicedEnd;
    candidate.checkedSpeechMs = this.speechMs;
    const windowBlocks = Math.floor(PROBE_WINDOW_MS / this.blockMs);
    const end = Math.min(
      this.utterance.length,
      voicedEnd + Math.ceil(PROBE_PAUSE_MS / this.blockMs),
    );
    const start = Math.max(0, end - windowBlocks);
    const refs = candidate.references.slice(start, end);
    const audio = this.wave(this.utterance.slice(start, end));
    const text = await this.events.recognizeInterruption(
      audio,
      candidate.controller.signal,
    );
    if (candidate !== this.candidate) return;
    candidate.isChecking = false;
    if (text !== null && !isPlaybackText(text, refs)) {
      this.candidate = null;
      this.isConfirmed = true;
      this.publishStart();
    } else if (text !== null) {
      // A prefix recognized as the agent must not later become part of the
      // user's message. Keep a short overlap for an onset at the boundary.
      const overlap = Math.ceil(CANDIDATE_START_MS / this.blockMs);
      const trim = Math.max(0, voicedEnd - overlap);
      this.utterance.splice(0, trim);
      candidate.references.splice(0, trim);
      candidate.checkedBlocks -= trim;
      const keptMs = (this.utterance.length - this.quietBlocks) * this.blockMs;
      this.onset = Math.max(this.onset, this.lastVoicedAt - keptMs);
    }
    this.advance();
  }

  private wave(blocks: readonly Float32Array[]): Blob {
    const samples = resampleTo16k(joinSamples(blocks), this.context.sampleRate);
    return encodeWav(samples);
  }

  private publishStart(): void {
    this.events.onSpeechStart(this.onset);
    for (const kept of this.utterance) this.stream(kept);
  }

  private reportPause(): void {
    if (this.isPauseTold || this.quietMs < PAUSE_HINT_MS) return;
    if (!this.isConfirmed && this.speechMs < MINIMUM_UTTERANCE_MS) return;
    this.isPauseTold = true;
    this.events.onPause?.(this.quietBlocks);
  }

  private stream(block: Float32Array): void {
    this.events.onBlock?.(pcmBlockOf(block, this.context.sampleRate));
  }

  private rememberPreroll(block: Float32Array): void {
    this.preroll.push(block);
    const kept = Math.ceil(PREROLL_MS / this.blockMs);
    while (this.preroll.length > kept) this.preroll.shift();
  }

  private finish(): void {
    const isLongEnough =
      this.isConfirmed || this.speechMs >= MINIMUM_UTTERANCE_MS;
    const blocks = this.utterance;
    const endedAt = this.lastVoicedAt;
    const trailingBlocks = this.quietBlocks;
    this.reset();
    this.events.onEnd?.({ endedAt, trailingBlocks, isKept: isLongEnough });
    if (!isLongEnough || this.events.onUtterance === undefined) return;
    this.events.onUtterance(this.wave(blocks), endedAt);
  }

  // A running utterance that is thrown away still tells its end, so a stream is closed.
  private drop(): void {
    const wasSpeaking = this.isSpeaking && this.candidate === null;
    this.reset();
    if (wasSpeaking)
      this.events.onEnd?.({
        endedAt: performance.now(),
        trailingBlocks: 0,
        isKept: false,
      });
  }

  private reset(): void {
    this.candidate?.controller.abort();
    this.candidate = null;
    this.needsConfirmation = false;
    this.isConfirmed = false;
    this.utterance = [];
    this.preroll.length = 0;
    this.loudMs = 0;
    this.quietMs = 0;
    this.speechMs = 0;
    this.quietBlocks = 0;
    this.isPauseTold = false;
    this.isSpeaking = false;
  }
}
