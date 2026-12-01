import type { AgentCallSilenceReason } from "@/definition/AgentCall";

/** What a recording holds of speech. */
export interface UtteranceFacts {
  readonly durationMs: number;
  /** How long the signal was clearly above the background level, in milliseconds. */
  readonly activeMs: number;
  readonly peak: number;
  /**
   * How long the signal repeated like a voice and stood out from the quiet
   * part of the recording, in milliseconds. Fans, hum, clicks and coughs
   * hardly count.
   */
  readonly voicedMs: number;
}

const FRAME_MS = 20;

/** The level of a frame, from 0 to 1, from which it counts as sound. */
const ACTIVE_LEVEL = 0.012;

/** The shortest sound that can be a word. */
const MINIMUM_ACTIVE_MS = 200;

/** A clipped but clearly recognized “stop” may have a much shorter vowel. */
const MINIMUM_STOP_MS = 120;

/** The peak below which a recording is a line without a voice. */
const MINIMUM_PEAK = 0.02;

/** A frame this much louder than the quiet part of the recording can be a voice; a steady fan or hum cannot. */
const VOICED_FLOOR_FACTOR = 2;

/** The share of the quietest frames that describes the background of a recording. */
const FLOOR_SHARE = 0.2;

/** The voicing analysis keeps the band of pitch and first formant, so 8 kHz suffice. */
const ANALYSIS_RATE = 8_000;

const LOWEST_PITCH_HZ = 60;
const HIGHEST_PITCH_HZ = 400;
const HIGH_PASS_HZ = 120;
const LOW_PASS_HZ = 900;
const VOICING_WINDOW_MS = 30;

/** The normalized autocorrelation from which a frame repeats like a vowel; noise, clicks and coughs stay below. */
const VOICING_CORRELATION = 0.45;

/** How far the repetition has to drop between pitch periods. */
const VOICING_CONTRAST = 0.6;

/** A lag reaching this share of the best correlation counts as a period. */
const PERIOD_SHARE = 0.9;

/** The pitch below which a voice always has harmonics in the analysis band. */
const LOW_VOICE_HZ = 120;

/** At half its period a pure tone correlates near -1, a voice with harmonics clearly above. */
const PURE_TONE_CORRELATION = -0.8;

/** The fewest neighbouring frames of one voice that count; a vowel lasts longer. */
const MINIMUM_VOICED_FRAMES = 3;

/** How far the pitch may move from one frame to the next within one voice. */
const PITCH_STEP = 1.25;

/** The voiced time every recognized syllable needs at least, in milliseconds. */
const VOICED_MS_PER_SYLLABLE = 40;

/** Long texts ask for no more voiced time than this many syllables need. */
const MAXIMUM_CHECKED_SYLLABLES = 6;

/**
 * Hesitation sounds such as “äh”, “ähm”, “hm” and “mhhh”. An affirmative
 * “mhm” or “mh-hm” and a negating “äh-äh” are answers and stay out.
 */
const FILLER_WORD =
  /^(?:ä+h*m*|ae+h+m*|e+h+m*|e+m+|e+r+m+|ö+h*m*|oe+h+m*|a+h+m+|u+h+m*|u+m+|h+m+|m+h*)$/u;

/** Texts a recognizer invents for silence or music; they are no speech. */
const INVENTED_TEXT =
  /^(?:untertitel\b|subtitles?\s+by\b|thanks?\s+for\s+watching|vielen\s+dank\s+f[üu]rs\s+zuschauen|danke\s+f[üu]rs\s+zuschauen)/iu;

/** Stage directions such as "[typing] (cough)" can also carry trailing punctuation. */
const SOUND_DESCRIPTIONS =
  /^(?:(?:\[[^\]\r\n]{1,40}\]|\([^()\r\n]{1,40}\)|\*[^*\r\n]{1,40}\*|♪[^♪\r\n]{0,40}♪)[\s.!?,…]*)+$/u;

interface WavSamples {
  readonly sampleRate: number;
  readonly samples: Int16Array;
}

/** The band-limited signal the voicing analysis reads. */
interface VoicingSignal {
  readonly rate: number;
  readonly samples: Float32Array;
}

function readWavSamples(audio: Buffer): WavSamples | null {
  if (
    audio.length < 44 ||
    audio.toString("latin1", 0, 4) !== "RIFF" ||
    audio.toString("latin1", 8, 12) !== "WAVE"
  )
    return null;
  let sampleRate = 0;
  let isPcm16 = false;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const id = audio.toString("latin1", offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= audio.length) {
      sampleRate = audio.readUInt32LE(body + 4);
      isPcm16 =
        audio.readUInt16LE(body) === 1 &&
        audio.readUInt16LE(body + 2) === 1 &&
        audio.readUInt16LE(body + 14) === 16;
    }
    if (id === "data") {
      if (!isPcm16 || sampleRate === 0) return null;
      const available = audio.length - body;
      const bytes = Math.min(size === 0 ? available : size, available);
      const count = Math.floor(bytes / 2);
      const samples = new Int16Array(count);
      for (let index = 0; index < count; index += 1)
        samples[index] = audio.readInt16LE(body + index * 2);
      return { sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

// Keep the pitch harmonics and the first formant. Rumble and hiss, and the
// ringing of a key click, would otherwise look periodic.
function voicingSignalOf(wav: WavSamples): VoicingSignal {
  const step = Math.max(1, Math.floor(wav.sampleRate / ANALYSIS_RATE));
  const highPass = Math.exp((-2 * Math.PI * HIGH_PASS_HZ) / wav.sampleRate);
  const lowPass = 1 - Math.exp((-2 * Math.PI * LOW_PASS_HZ) / wav.sampleRate);
  const samples = new Float32Array(Math.floor(wav.samples.length / step));
  let previousInput = 0;
  let previousHighPassed = 0;
  let highPassed = 0;
  let secondHighPassed = 0;
  let firstPole = 0;
  let secondPole = 0;
  for (let index = 0; index < samples.length * step; index += 1) {
    const input = wav.samples[index] / 32768;
    highPassed = highPass * (highPassed + input - previousInput);
    previousInput = input;
    secondHighPassed =
      highPass * (secondHighPassed + highPassed - previousHighPassed);
    previousHighPassed = highPassed;
    firstPole += lowPass * (secondHighPassed - firstPole);
    secondPole += lowPass * (firstPole - secondPole);
    if (index % step === step - 1) samples[(index + 1) / step - 1] = secondPole;
  }
  return { rate: wav.sampleRate / step, samples };
}

function correlationAt(
  samples: Float32Array,
  start: number,
  lag: number,
  length: number,
): number {
  let cross = 0;
  let headPower = 0;
  let tailPower = 0;
  for (let index = start; index < start + length; index += 1) {
    const head = samples[index];
    const tail = samples[index + lag];
    cross += head * tail;
    headPower += head * head;
    tailPower += tail * tail;
  }
  // Normalized by the mean power of both windows, a transient whose lagged
  // window holds little energy cannot reach a high value.
  const power = headPower + tailPower;
  return power > 1e-12 ? (2 * cross) / power : 0;
}

// The shortest lag that nearly matches the best one is the period; its
// multiples repeat as well and would make the pitch jump between octaves.
function periodIndexOf(correlations: readonly number[], best: number): number {
  let index = correlations.findIndex(
    (correlation) => correlation >= best * PERIOD_SHARE,
  );
  while (
    index + 1 < correlations.length &&
    correlations[index + 1] > correlations[index]
  )
    index += 1;
  return index;
}

/**
 * The pitch period, in samples of the analysis signal, at which the window
 * starting at `seconds` repeats like a vowel, or `null`. A decaying click or
 * thump resembles itself at every lag; only a voice also drops between its
 * periods, so a flat curve gives `null`.
 */
function pitchLagAt(signal: VoicingSignal, seconds: number): number | null {
  const start = Math.floor(seconds * signal.rate);
  const length = Math.round((signal.rate * VOICING_WINDOW_MS) / 1000);
  const shortest = Math.max(2, Math.ceil(signal.rate / HIGHEST_PITCH_HZ));
  const longest = Math.min(
    Math.floor(signal.rate / LOWEST_PITCH_HZ),
    signal.samples.length - start - length,
  );
  const correlations: number[] = [];
  for (let lag = shortest; lag <= longest; lag += 1)
    correlations.push(correlationAt(signal.samples, start, lag, length));
  const best = Math.max(0, ...correlations);
  const lowest = Math.min(1, ...correlations);
  if (best < VOICING_CORRELATION || best - lowest < VOICING_CONTRAST)
    return null;
  const lag = shortest + periodIndexOf(correlations, best);
  // Below this pitch a voice always brings harmonics into the band, while
  // the boom of a door is a pure tone, the opposite of itself half a period
  // later. Higher voices may sound almost pure in a closed vowel.
  if (lag < signal.rate / LOW_VOICE_HZ) return lag;
  const half = correlationAt(
    signal.samples,
    start,
    Math.round(lag / 2),
    length,
  );
  return half > PURE_TONE_CORRELATION ? lag : null;
}

/**
 * Whether two pitch periods of neighbouring frames belong to one voice. A
 * period found at twice or half its length is still the same voice.
 */
function isSamePitch(lag: number, previous: number | null): boolean {
  if (previous === null) return false;
  return [0.5, 1, 2].some((octave) => {
    const ratio = lag / (previous * octave);
    return ratio >= 1 / PITCH_STEP && ratio <= PITCH_STEP;
  });
}

function frameLevelsOf(wav: WavSamples, frame: number): number[] {
  const levels: number[] = [];
  for (let start = 0; start < wav.samples.length; start += frame) {
    const end = Math.min(wav.samples.length, start + frame);
    let sum = 0;
    for (let index = start; index < end; index += 1) {
      const level = wav.samples[index] / 32768;
      sum += level * level;
    }
    levels.push(Math.sqrt(sum / (end - start)));
  }
  return levels;
}

// Count only runs of frames with a steady pitch. A vowel lasts several
// frames, while noise repeats by chance in single frames at random periods.
function voicedMsOf(
  wav: WavSamples,
  frame: number,
  levels: readonly number[],
): number {
  const sorted = [...levels].sort((left, right) => left - right);
  const background = sorted[Math.floor(sorted.length * FLOOR_SHARE)] ?? 0;
  const loudEnough = Math.max(ACTIVE_LEVEL, background * VOICED_FLOOR_FACTOR);
  const signal = voicingSignalOf(wav);
  let voicedFrames = 0;
  let run = 0;
  let previousLag: number | null = null;
  levels.forEach((level, index) => {
    const lag =
      level < loudEnough
        ? null
        : pitchLagAt(signal, (index * frame) / wav.sampleRate);
    if (lag === null) run = 0;
    else run = isSamePitch(lag, previousLag) ? run + 1 : 1;
    if (run === MINIMUM_VOICED_FRAMES) voicedFrames += run;
    else if (run > MINIMUM_VOICED_FRAMES) voicedFrames += 1;
    previousLag = lag;
  });
  return voicedFrames * FRAME_MS;
}

/**
 * Measures how much sound and voice a mono 16-bit WAV recording holds.
 * @param audio - The recording.
 * @returns Duration, sound time, voiced time and peak, or `null` for any
 * other format.
 */
export function measureUtterance(audio: Buffer): UtteranceFacts | null {
  const wav = readWavSamples(audio);
  if (wav === null) return null;
  const frame = Math.max(1, Math.floor((wav.sampleRate * FRAME_MS) / 1000));
  const levels = frameLevelsOf(wav, frame);
  let peak = 0;
  for (const sample of wav.samples)
    peak = Math.max(peak, Math.abs(sample) / 32768);
  return {
    durationMs: Math.round((wav.samples.length * 1000) / wav.sampleRate),
    activeMs: levels.filter((level) => level >= ACTIVE_LEVEL).length * FRAME_MS,
    peak,
    voicedMs: voicedMsOf(wav, frame, levels),
  };
}

/**
 * Whether a recording is too quiet or too short to hold speech, so that no
 * provider has to be asked.
 * @param facts - What {@link measureUtterance} read.
 */
export function isSilentUtterance(facts: UtteranceFacts): boolean {
  return facts.activeMs < MINIMUM_STOP_MS || facts.peak < MINIMUM_PEAK;
}

// Hyphenated answers such as “mh-hm” stay one word.
function spokenWordsOf(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+(?:[-‐][\p{L}\p{N}]+)*/gu) ?? []
  );
}

function isFiller(word: string): boolean {
  return FILLER_WORD.test(word);
}

function syllablesOf(text: string): number {
  const lower = text.normalize("NFKC").toLowerCase();
  const vowels = lower.match(/[aeiouyäöüàáâãåæéèêëíìîïóòôõøœúùû]+/gu);
  const numbers = lower.match(/\p{N}+/gu);
  return Math.max(1, (vowels?.length ?? 0) + (numbers?.length ?? 0));
}

function isSoundDescription(text: string): boolean {
  if (/^[[(*♪].*[\])*♪]$/u.test(text) && text.length <= 40) return true;
  return SOUND_DESCRIPTIONS.test(text);
}

// A recognizer turns a cough, a bump or the hiss of an empty room into
// plausible words such as “Thank you”. The words themselves stay allowed;
// the recording has to hold the voiced sound they take to speak.
function isVoicedEnough(
  text: string,
  words: readonly string[],
  facts: UtteranceFacts,
): boolean {
  const meant = words.filter((word) => !isFiller(word));
  const isStop = meant.length === 1 && /^stopp?$/u.test(meant[0] ?? "");
  if (!isStop && facts.activeMs < MINIMUM_ACTIVE_MS) return false;
  const syllables = Math.min(MAXIMUM_CHECKED_SYLLABLES, syllablesOf(text));
  return facts.voicedMs >= syllables * VOICED_MS_PER_SYLLABLE;
}

/**
 * Tells why a recognized text is no request to the agent.
 * @param text - What the recognition returned.
 * @param facts - The measured input when judging a complete recording.
 * @returns `empty` without a letter or digit, `noise` for a sound the
 * recognizer described in brackets or invented for silence, for nothing but
 * hesitation sounds such as “äh” or “mhhh”, and for words the recording holds
 * too little voice for, `null` for speech.
 * @remarks
 * A sentence that only starts with a hesitation sound stays whole.
 */
export function noiseReasonOf(
  text: string,
  facts?: UtteranceFacts,
): AgentCallSilenceReason | null {
  const trimmed = text.trim();
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return "empty";
  if (isSoundDescription(trimmed) || INVENTED_TEXT.test(trimmed))
    return "noise";
  const words = spokenWordsOf(trimmed);
  if (words.every(isFiller)) return "noise";
  if (facts !== undefined && !isVoicedEnough(trimmed, words, facts))
    return "noise";
  return null;
}
