import { releaseStream, routeToOutput } from "../audio-devices";

/** How long rendered words can still reach the microphone through the room. */
export const PLAYBACK_TAIL_SECONDS = 0.6;

/** Positions within a phrase that overlapped the microphone's recent audio. */
export interface AudiblePhrase {
  readonly text: string;
  readonly from: number;
  readonly to: number;
  readonly duration: number;
  /** Last overlapping sample on the audio context clock, including the sink delay. */
  readonly endedAt: number;
}

function audibleWords(phrase: AudiblePhrase): string {
  if (phrase.duration <= 0 || phrase.to <= phrase.from) return "";
  const first = (phrase.from / phrase.duration) * phrase.text.length;
  const last = (phrase.to / phrase.duration) * phrase.text.length;
  const words = [];
  // Synthesis provides phrase boundaries. Approximate the words in that
  // interval from media time, keeping both boundary words whole.
  for (const match of phrase.text.matchAll(/\S+/gu)) {
    if (match.index >= last) break;
    if (match.index + match[0].length > first) words.push(match[0]);
  }
  return words.join(" ");
}

interface RoutableAudioContext extends AudioContext {
  setSinkId(deviceId: string): Promise<void>;
}

function canRouteContext(
  context: AudioContext,
): context is RoutableAudioContext {
  return "setSinkId" in context && typeof context.setSinkId === "function";
}

async function localEchoCancellation(
  microphone: MediaStream,
): Promise<MediaTrackSettings["echoCancellation"]> {
  const track = microphone.getAudioTracks()[0];
  if (track === undefined) return undefined;
  let current: MediaTrackSettings["echoCancellation"];
  try {
    current = track.getSettings?.().echoCancellation;
    if (current === "all") return current;
    // A generic "true" may cancel only remote peers. Prefer local system
    // playback when this particular track explicitly supports that mode.
    if (!track.getCapabilities?.().echoCancellation?.includes("all"))
      return current;
    await track.applyConstraints({
      ...track.getConstraints(),
      echoCancellation: { exact: "all" },
    });
    return track.getSettings?.().echoCancellation;
  } catch {
    // The microphone and the rendered playback reference stay usable.
    return current;
  }
}

/** The speaker route and playback reference shared by both paths of one agent call. */
export class AgentCallOutput {
  public readonly context = new AudioContext({ latencyHint: "interactive" });
  /** Carries the rendered voice at its actual playback rate, on the microphone's clock. */
  public readonly input = this.context.createGain();
  private element: HTMLAudioElement | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private isClosed = false;
  private tail: { text: string; expiresAt: number }[] = [];

  /** Estimated device delay, or null when the active sink does not expose it. */
  public get outputLatencyMs(): number | null {
    const latency = this.context.outputLatency;
    if (this.element !== null || !Number.isFinite(latency)) return null;
    return latency * 1000;
  }

  /** Combines words currently audible with the tail of recently released sources. */
  public playbackText(phrases: readonly AudiblePhrase[]): string {
    this.expireTail();
    const words = this.tail.map((phrase) => phrase.text);
    return words.concat(phrases.map(audibleWords)).join(" ").trim();
  }

  /** Retains only the rendered fragment and only until its acoustic tail expires. */
  public rememberPlayback(phrases: readonly AudiblePhrase[]): void {
    this.expireTail();
    for (const phrase of phrases) {
      const text = audibleWords(phrase);
      if (text !== "")
        this.tail.push({
          text,
          expiresAt: phrase.endedAt + PLAYBACK_TAIL_SECONDS,
        });
    }
  }

  /** Opens the speaker route and reads the microphone's effective cancellation mode on it. */
  public async prepare(
    speakerId: string,
    microphone: MediaStream,
  ): Promise<void> {
    const route = await this.route(speakerId);
    if (this.isClosed) return;
    await this.context.resume();
    if (this.isClosed) return;
    await this.element?.play();
    if (this.isClosed) return;
    const echoCancellation = await localEchoCancellation(microphone);
    if (this.isClosed) return;
    console.info("[pages] agent call audio route", {
      route,
      playback: this.element === null ? "context" : "element",
      echoCancellation: echoCancellation ?? null,
      outputLatencyMs: this.outputLatencyMs,
    });
  }

  /** Releases the shared speaker route and its audio context at hangup. */
  public close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.input.disconnect();
    this.element?.pause();
    if (this.element !== null) this.element.srcObject = null;
    this.element = null;
    releaseStream(this.destination?.stream ?? null);
    this.destination = null;
    this.tail = [];
    void this.context.close();
  }

  private expireTail(): void {
    const now = this.context.currentTime;
    this.tail = this.tail.filter((phrase) => phrase.expiresAt > now);
  }

  private async route(speakerId: string): Promise<"default" | "selected"> {
    if (speakerId !== "") {
      if (await this.routeContext(speakerId)) return "selected";
      if (this.isClosed) return "default";
      const element = new Audio();
      if (await routeToOutput(element, speakerId)) {
        if (this.isClosed) return "default";
        this.destination = this.context.createMediaStreamDestination();
        this.input.connect(this.destination);
        this.element = element;
        element.srcObject = this.destination.stream;
        return "selected";
      }
    }
    if (!this.isClosed) this.input.connect(this.context.destination);
    return "default";
  }

  private async routeContext(speakerId: string): Promise<boolean> {
    if (!canRouteContext(this.context)) return false;
    try {
      await this.context.setSinkId(speakerId);
    } catch {
      // Some browsers offer the chosen output only on a media element.
      return false;
    }
    if (!this.isClosed) this.input.connect(this.context.destination);
    return true;
  }
}
