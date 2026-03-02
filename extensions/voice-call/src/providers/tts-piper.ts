/**
 * Piper TTS Provider
 *
 * HTTP client to a local Piper/Mimic 3 TTS server for offline
 * text-to-speech synthesis. Produces telephony-ready audio:
 *
 * 1. POST text to /api/tts → receives WAV audio
 * 2. Strip WAV header, extract raw PCM + sample rate
 * 3. Resample to 8kHz via resamplePcmTo8k()
 * 4. Convert to mu-law via pcmToMulaw()
 *
 * This provides the same audio format expected by Twilio/telephony
 * providers (8kHz mono mu-law) without requiring any cloud TTS API.
 */

import { convertPcmToMulaw8k } from "../telephony-audio.js";

/** Configuration for Piper TTS */
export interface PiperTTSConfig {
  /** Base URL of the Piper HTTP server (default: http://localhost:59125) */
  serverUrl?: string;
  /** Voice name (default: en_US-lessac-medium) */
  voice?: string;
  /** Speech speed factor (default: 1.0; higher = faster) */
  lengthScale?: number;
  /** Request timeout in ms (default: 30000) */
  timeoutMs?: number;
}

/** Parsed WAV header info */
interface WavHeader {
  sampleRate: number;
  bitsPerSample: number;
  channels: number;
  dataOffset: number;
  dataLength: number;
}

const DEFAULT_SERVER_URL = "http://localhost:59125";
const DEFAULT_VOICE = "en_US-lessac-medium";
const DEFAULT_LENGTH_SCALE = 1.0;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Piper TTS provider for offline text-to-speech.
 */
export class PiperTTSProvider {
  readonly name = "piper";
  private readonly serverUrl: string;
  private readonly voice: string;
  private readonly lengthScale: number;
  private readonly timeoutMs: number;

  constructor(config?: PiperTTSConfig) {
    this.serverUrl = (config?.serverUrl ?? DEFAULT_SERVER_URL).replace(/\/+$/, "");
    this.voice = config?.voice ?? DEFAULT_VOICE;
    this.lengthScale = config?.lengthScale ?? DEFAULT_LENGTH_SCALE;
    this.timeoutMs = config?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Synthesize text to telephony-ready mu-law audio (8kHz mono).
   *
   * @param text Text to synthesize
   * @returns Buffer of mu-law encoded audio at 8kHz
   */
  async synthesizeForTelephony(text: string): Promise<Buffer> {
    const wavBuffer = await this.synthesizeRaw(text);
    const header = parseWavHeader(wavBuffer);

    // Extract raw PCM data (skip WAV header)
    const pcmData = wavBuffer.subarray(header.dataOffset, header.dataOffset + header.dataLength);

    // Convert to 8kHz mu-law for telephony
    return convertPcmToMulaw8k(pcmData, header.sampleRate);
  }

  /**
   * Synthesize text and return raw WAV buffer from Piper.
   */
  async synthesizeRaw(text: string): Promise<Buffer> {
    const url = new URL("/api/tts", this.serverUrl);
    url.searchParams.set("voice", this.voice);
    if (this.lengthScale !== DEFAULT_LENGTH_SCALE) {
      url.searchParams.set("lengthScale", this.lengthScale.toString());
    }

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: text,
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`Piper TTS error: ${response.status} ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }
}

/**
 * Parse a WAV file header to extract audio format info.
 *
 * Supports standard RIFF/WAVE format with PCM encoding.
 * Throws on invalid or non-PCM WAV files.
 */
export function parseWavHeader(buffer: Buffer): WavHeader {
  if (buffer.length < 44) {
    throw new Error("Buffer too small for WAV header");
  }

  const riff = buffer.toString("ascii", 0, 4);
  if (riff !== "RIFF") {
    throw new Error("Not a valid WAV file (missing RIFF header)");
  }

  const wave = buffer.toString("ascii", 8, 12);
  if (wave !== "WAVE") {
    throw new Error("Not a valid WAV file (missing WAVE identifier)");
  }

  // Find fmt and data chunks
  let offset = 12;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let channels = 0;
  let dataOffset = 0;
  let dataLength = 0;

  while (offset < buffer.length - 8) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);

    if (chunkId === "fmt ") {
      const audioFormat = buffer.readUInt16LE(offset + 8);
      if (audioFormat !== 1) {
        throw new Error(`Unsupported WAV format: ${audioFormat} (expected PCM=1)`);
      }
      channels = buffer.readUInt16LE(offset + 10);
      sampleRate = buffer.readUInt32LE(offset + 12);
      bitsPerSample = buffer.readUInt16LE(offset + 22);
    } else if (chunkId === "data") {
      dataOffset = offset + 8;
      dataLength = chunkSize;
      break;
    }

    offset += 8 + chunkSize;
    // Chunks must be word-aligned
    if (chunkSize % 2 !== 0) offset++;
  }

  if (sampleRate === 0 || dataOffset === 0) {
    throw new Error("Invalid WAV file: missing fmt or data chunk");
  }

  return { sampleRate, bitsPerSample, channels, dataOffset, dataLength };
}
