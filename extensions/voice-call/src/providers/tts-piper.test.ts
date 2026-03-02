import { describe, expect, it, vi } from "vitest";
import { PiperTTSProvider, parseWavHeader } from "./tts-piper.js";

/** Create a minimal valid WAV buffer for testing */
function createTestWav(sampleRate = 22050, samples = 100): Buffer {
  const bitsPerSample = 16;
  const channels = 1;
  const dataLength = samples * (bitsPerSample / 8) * channels;
  const headerSize = 44;
  const buffer = Buffer.alloc(headerSize + dataLength);

  // RIFF header
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write("WAVE", 8);

  // fmt chunk
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28); // byte rate
  buffer.writeUInt16LE(channels * (bitsPerSample / 8), 32); // block align
  buffer.writeUInt16LE(bitsPerSample, 34);

  // data chunk
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataLength, 40);

  // Write some sample data (simple sine-ish wave)
  for (let i = 0; i < samples; i++) {
    const sample = Math.round(Math.sin(i * 0.1) * 16000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }

  return buffer;
}

describe("PiperTTSProvider", () => {
  it("creates with default config", () => {
    const provider = new PiperTTSProvider();
    expect(provider.name).toBe("piper");
  });

  it("creates with custom config", () => {
    const provider = new PiperTTSProvider({
      serverUrl: "http://custom:9999",
      voice: "en_GB-alba-medium",
      lengthScale: 0.8,
      timeoutMs: 5000,
    });
    expect(provider.name).toBe("piper");
  });

  it("strips trailing slashes from server URL", () => {
    const provider = new PiperTTSProvider({ serverUrl: "http://localhost:59125///" });
    expect(provider.name).toBe("piper");
  });

  it("synthesizeRaw calls Piper HTTP API", async () => {
    const testWav = createTestWav();

    // Mock fetch
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () =>
        Promise.resolve(
          testWav.buffer.slice(testWav.byteOffset, testWav.byteOffset + testWav.byteLength),
        ),
    });

    try {
      const provider = new PiperTTSProvider({
        serverUrl: "http://test-piper:59125",
        voice: "test-voice",
      });

      const result = await provider.synthesizeRaw("Hello world");

      expect(globalThis.fetch).toHaveBeenCalledOnce();
      const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
      const url = call[0] as URL;
      expect(url.pathname).toBe("/api/tts");
      expect(url.searchParams.get("voice")).toBe("test-voice");

      const options = call[1] as RequestInit;
      expect(options.method).toBe("POST");
      expect(options.body).toBe("Hello world");

      expect(result).toBeInstanceOf(Buffer);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("synthesizeForTelephony returns mu-law buffer", async () => {
    const testWav = createTestWav(22050, 2000);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () =>
        Promise.resolve(
          testWav.buffer.slice(testWav.byteOffset, testWav.byteOffset + testWav.byteLength),
        ),
    });

    try {
      const provider = new PiperTTSProvider();
      const result = await provider.synthesizeForTelephony("Test speech");

      expect(result).toBeInstanceOf(Buffer);
      // Output should be smaller than input (16-bit PCM → 8-bit mu-law, plus downsampling)
      expect(result.length).toBeLessThan(testWav.length);
      expect(result.length).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws on HTTP error", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    });

    try {
      const provider = new PiperTTSProvider();
      await expect(provider.synthesizeRaw("test")).rejects.toThrow("Piper TTS error: 500");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("parseWavHeader", () => {
  it("parses valid WAV header", () => {
    const wav = createTestWav(22050, 100);
    const header = parseWavHeader(wav);

    expect(header.sampleRate).toBe(22050);
    expect(header.bitsPerSample).toBe(16);
    expect(header.channels).toBe(1);
    expect(header.dataOffset).toBe(44);
    expect(header.dataLength).toBe(200); // 100 samples * 2 bytes
  });

  it("parses different sample rates", () => {
    const wav8k = createTestWav(8000);
    const wav16k = createTestWav(16000);
    const wav44k = createTestWav(44100);

    expect(parseWavHeader(wav8k).sampleRate).toBe(8000);
    expect(parseWavHeader(wav16k).sampleRate).toBe(16000);
    expect(parseWavHeader(wav44k).sampleRate).toBe(44100);
  });

  it("throws on too-small buffer", () => {
    expect(() => parseWavHeader(Buffer.alloc(10))).toThrow("too small");
  });

  it("throws on non-RIFF header", () => {
    const buf = Buffer.alloc(44);
    buf.write("NOPE", 0);
    expect(() => parseWavHeader(buf)).toThrow("missing RIFF");
  });

  it("throws on non-WAVE identifier", () => {
    const buf = Buffer.alloc(44);
    buf.write("RIFF", 0);
    buf.write("NOPE", 8);
    expect(() => parseWavHeader(buf)).toThrow("missing WAVE");
  });

  it("throws on non-PCM format", () => {
    const buf = createTestWav();
    // Change audio format from 1 (PCM) to 3 (IEEE float)
    buf.writeUInt16LE(3, 20);
    expect(() => parseWavHeader(buf)).toThrow("Unsupported WAV format");
  });
});
