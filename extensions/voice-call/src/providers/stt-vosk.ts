/**
 * Vosk STT Provider
 *
 * Offline speech-to-text using the Vosk library with:
 * - mu-law 8kHz audio input (converted to PCM internally)
 * - Streaming recognition with partial and final transcripts
 * - Energy-based VAD (Vosk has no built-in server-side VAD)
 * - Same RealtimeSTTSession interface as OpenAI Realtime STT
 *
 * Vosk is loaded as an optional dependency. If not installed,
 * createSession() will throw with a helpful error message.
 */

import type { RealtimeSTTSession } from "./stt-openai-realtime.js";

/** Configuration for Vosk STT */
export interface VoskSTTConfig {
  /** Path to extracted Vosk model directory */
  modelPath: string;
  /** Sample rate for recognition (default: 8000 for telephony) */
  sampleRate?: number;
  /** Energy threshold for VAD (0-1, default: 0.02) */
  vadEnergyThreshold?: number;
  /** Silence duration in ms before considering speech ended (default: 800) */
  silenceDurationMs?: number;
}

/** mu-law to 16-bit linear PCM conversion (single sample) */
function mulawToLinear(mulaw: number): number {
  mulaw = ~mulaw & 0xff;
  const sign = mulaw & 0x80;
  const exponent = (mulaw >> 4) & 0x07;
  const mantissa = mulaw & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  return sign ? -sample : sample;
}

/** Convert mu-law buffer to 16-bit PCM (little-endian) */
function mulawBufferToPcm(mulaw: Buffer): Buffer {
  const pcm = Buffer.alloc(mulaw.length * 2);
  for (let i = 0; i < mulaw.length; i++) {
    const sample = mulawToLinear(mulaw[i]!);
    pcm.writeInt16LE(sample, i * 2);
  }
  return pcm;
}

/** Calculate RMS energy of PCM samples (for VAD) */
function calculateEnergy(pcm: Buffer): number {
  const samples = pcm.length / 2;
  if (samples === 0) return 0;

  let sumSquares = 0;
  for (let i = 0; i < samples; i++) {
    const sample = pcm.readInt16LE(i * 2) / 32768;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples);
}

/**
 * Provider factory for Vosk STT sessions.
 */
export class VoskSTTProvider {
  readonly name = "vosk";
  private modelPath: string;
  private sampleRate: number;
  private vadEnergyThreshold: number;
  private silenceDurationMs: number;

  constructor(config: VoskSTTConfig) {
    if (!config.modelPath) {
      throw new Error("Vosk model path is required");
    }
    this.modelPath = config.modelPath;
    this.sampleRate = config.sampleRate || 8000;
    this.vadEnergyThreshold = config.vadEnergyThreshold || 0.02;
    this.silenceDurationMs = config.silenceDurationMs || 800;
  }

  /**
   * Create a new Vosk recognition session.
   */
  createSession(): RealtimeSTTSession {
    return new VoskSTTSession(
      this.modelPath,
      this.sampleRate,
      this.vadEnergyThreshold,
      this.silenceDurationMs,
    );
  }
}

/**
 * Vosk-based streaming STT session.
 *
 * Audio is fed in mu-law format, converted to PCM internally,
 * and passed to Vosk's streaming recognizer.
 */
class VoskSTTSession implements RealtimeSTTSession {
  private recognizer: VoskRecognizer | null = null;
  private model: VoskModel | null = null;
  private connected = false;
  private closed = false;

  private onTranscriptCallback: ((transcript: string) => void) | null = null;
  private onPartialCallback: ((partial: string) => void) | null = null;
  private onSpeechStartCallback: (() => void) | null = null;

  // VAD state
  private inSpeech = false;
  private silenceStart = 0;

  constructor(
    private readonly modelPath: string,
    private readonly sampleRate: number,
    private readonly vadEnergyThreshold: number,
    private readonly silenceDurationMs: number,
  ) {}

  async connect(): Promise<void> {
    if (this.closed) throw new Error("Session is closed");

    try {
      // Dynamic import — vosk is an optional dependency
      // @ts-expect-error vosk is an optional peer dependency
      const vosk = await import("vosk");

      vosk.setLogLevel(-1); // Suppress Vosk's own logging

      this.model = new vosk.Model(this.modelPath) as VoskModel;
      this.recognizer = new vosk.Recognizer({
        model: this.model,
        sampleRate: this.sampleRate,
      }) as VoskRecognizer;

      this.connected = true;
    } catch (err) {
      if (isModuleNotFoundError(err)) {
        throw new Error(
          "Vosk is not installed. Install it with: npm install vosk\n" +
            "Also download a model from https://alphacephei.com/vosk/models",
        );
      }
      throw err;
    }
  }

  sendAudio(muLawData: Buffer): void {
    if (!this.connected || !this.recognizer) return;

    // Convert mu-law to PCM
    const pcm = mulawBufferToPcm(muLawData);

    // Energy-based VAD
    const energy = calculateEnergy(pcm);
    const now = Date.now();

    if (energy > this.vadEnergyThreshold) {
      if (!this.inSpeech) {
        this.inSpeech = true;
        this.onSpeechStartCallback?.();
      }
      this.silenceStart = 0;
    } else if (this.inSpeech) {
      if (this.silenceStart === 0) {
        this.silenceStart = now;
      } else if (now - this.silenceStart >= this.silenceDurationMs) {
        // End of speech detected
        this.inSpeech = false;
        this.silenceStart = 0;

        // Get final result
        const result = this.recognizer.finalResult();
        if (result?.text) {
          this.onTranscriptCallback?.(result.text);
        }
        return;
      }
    }

    // Feed audio to recognizer
    const hasPartial = this.recognizer.acceptWaveform(pcm);
    if (hasPartial) {
      const result = this.recognizer.result();
      if (result?.text) {
        this.onTranscriptCallback?.(result.text);
      }
    } else {
      const partial = this.recognizer.partialResult();
      if (partial?.partial) {
        this.onPartialCallback?.(partial.partial);
      }
    }
  }

  onPartial(callback: (partial: string) => void): void {
    this.onPartialCallback = callback;
  }

  onTranscript(callback: (transcript: string) => void): void {
    this.onTranscriptCallback = callback;
  }

  onSpeechStart(callback: () => void): void {
    this.onSpeechStartCallback = callback;
  }

  async waitForTranscript(timeoutMs = 30000): Promise<string> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.onTranscriptCallback = null;
        reject(new Error("Transcript timeout"));
      }, timeoutMs);

      this.onTranscriptCallback = (transcript) => {
        clearTimeout(timeout);
        this.onTranscriptCallback = null;
        resolve(transcript);
      };
    });
  }

  close(): void {
    this.closed = true;
    this.connected = false;

    if (this.recognizer) {
      this.recognizer.free();
      this.recognizer = null;
    }
    if (this.model) {
      this.model.free();
      this.model = null;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }
}

function isModuleNotFoundError(err: unknown): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    (err as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND"
  );
}

// Vosk type stubs (since vosk is an optional dependency)
interface VoskModel {
  free(): void;
}

interface VoskRecognizer {
  acceptWaveform(data: Buffer): boolean;
  result(): { text?: string } | null;
  partialResult(): { partial?: string } | null;
  finalResult(): { text?: string } | null;
  free(): void;
}
