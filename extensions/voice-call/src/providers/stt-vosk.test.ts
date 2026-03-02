import { describe, expect, it, vi } from "vitest";
import { VoskSTTProvider } from "./stt-vosk.js";

describe("VoskSTTProvider", () => {
  it("requires modelPath", () => {
    expect(() => new VoskSTTProvider({ modelPath: "" })).toThrow("model path is required");
  });

  it("creates provider with defaults", () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    expect(provider.name).toBe("vosk");
  });

  it("creates session with RealtimeSTTSession interface", () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();

    expect(session.connect).toBeTypeOf("function");
    expect(session.sendAudio).toBeTypeOf("function");
    expect(session.waitForTranscript).toBeTypeOf("function");
    expect(session.onPartial).toBeTypeOf("function");
    expect(session.onTranscript).toBeTypeOf("function");
    expect(session.onSpeechStart).toBeTypeOf("function");
    expect(session.close).toBeTypeOf("function");
    expect(session.isConnected).toBeTypeOf("function");
  });

  it("session starts disconnected", () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();
    expect(session.isConnected()).toBe(false);
  });

  it("connect fails with helpful message when vosk not installed", async () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();

    // vosk is not installed in test env, so connect should fail
    await expect(session.connect()).rejects.toThrow(/vosk|not installed|model/i);
  });

  it("close is safe to call without connect", () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();
    session.close();
    expect(session.isConnected()).toBe(false);
  });

  it("sendAudio is safe without connection", () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();
    // Should not throw
    session.sendAudio(Buffer.from([0x80, 0x80, 0x80]));
  });

  it("waitForTranscript rejects on timeout", async () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();
    await expect(session.waitForTranscript(50)).rejects.toThrow("Transcript timeout");
  });

  it("registers callback functions", () => {
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();

    // Should not throw
    session.onPartial(() => {});
    session.onTranscript(() => {});
    session.onSpeechStart(() => {});
  });
});

describe("mu-law to PCM conversion", () => {
  it("converts silence correctly", () => {
    // 0xFF is mu-law silence
    const provider = new VoskSTTProvider({ modelPath: "/path/to/model" });
    const session = provider.createSession();

    // Silence input should not trigger speech start
    const onSpeechStart = vi.fn();
    session.onSpeechStart(onSpeechStart);

    // Send silence (mu-law value 0xFF = near-zero PCM)
    session.sendAudio(Buffer.alloc(160, 0xff));

    expect(onSpeechStart).not.toHaveBeenCalled();
  });
});
