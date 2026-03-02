import { describe, expect, it } from "vitest";
import { decodeContent, encodeContent } from "./content-codec.js";

describe("content-codec", () => {
  describe("encodeContent + decodeContent roundtrip", () => {
    it("encodes and decodes a simple text message", () => {
      const body = "Hello, world!";
      const timestamp = 1700000000000n;

      const encoded = encodeContent(body, timestamp);
      const decoded = decodeContent(encoded);

      expect(decoded).not.toBeNull();
      expect(decoded!.body).toBe(body);
      expect(decoded!.timestamp).toBe(timestamp);
    });

    it("handles empty body", () => {
      const encoded = encodeContent("", 0n);
      const decoded = decodeContent(encoded);

      expect(decoded).not.toBeNull();
      expect(decoded!.body).toBe("");
      expect(decoded!.timestamp).toBe(0n);
    });

    it("handles unicode text", () => {
      const body = "Approval required: 日本語テスト 🔐";
      const timestamp = 1700000000000n;

      const encoded = encodeContent(body, timestamp);
      const decoded = decodeContent(encoded);

      expect(decoded).not.toBeNull();
      expect(decoded!.body).toBe(body);
    });

    it("handles multi-line approval messages", () => {
      const body = [
        "[APPROVAL REQUIRED]",
        "Request: abc-123",
        "Tool: exec_shell",
        "Code: 483291",
      ].join("\n");
      const timestamp = 1700000000000n;

      const encoded = encodeContent(body, timestamp);
      const decoded = decodeContent(encoded);

      expect(decoded).not.toBeNull();
      expect(decoded!.body).toBe(body);
    });

    it("preserves large timestamps", () => {
      const timestamp = 9999999999999n;
      const encoded = encodeContent("test", timestamp);
      const decoded = decodeContent(encoded);

      expect(decoded!.timestamp).toBe(timestamp);
    });
  });

  describe("decodeContent edge cases", () => {
    it("returns null for empty data", () => {
      expect(decodeContent(new Uint8Array(0))).toBeNull();
    });

    it("returns null for data without a DataMessage", () => {
      // A protobuf with field 2 (not field 1) — unknown field
      const data = new Uint8Array([
        0x12, // field 2, wire type 2 (length-delimited)
        0x03, // length 3
        0x41,
        0x42,
        0x43, // "ABC"
      ]);
      expect(decodeContent(data)).toBeNull();
    });

    it("returns null when DataMessage has no body", () => {
      // Content with DataMessage containing only timestamp (field 5)
      // DataMessage: varint field 5 = (5 << 3 | 0) = 0x28, value = 1
      const innerData = new Uint8Array([0x28, 0x01]);
      // Content field 1 wrapping the inner data
      const data = new Uint8Array([0x0a, innerData.length, ...innerData]);
      expect(decodeContent(data)).toBeNull();
    });
  });

  describe("encodeContent output structure", () => {
    it("produces valid protobuf bytes", () => {
      const encoded = encodeContent("test", 42n);

      // First byte should be Content.dataMessage tag (field 1, wire type 2)
      expect(encoded[0]).toBe(0x0a);
      // Should be more than just the tag
      expect(encoded.length).toBeGreaterThan(2);
    });

    it("produces deterministic output", () => {
      const a = encodeContent("hello", 100n);
      const b = encodeContent("hello", 100n);

      expect(a).toEqual(b);
    });
  });
});
