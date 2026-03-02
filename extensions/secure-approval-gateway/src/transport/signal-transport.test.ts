import { describe, expect, it } from "vitest";
import { parseReply } from "./signal-cli-transport.js";

describe("parseReply", () => {
  it("parses APPROVE reply", () => {
    const reply = parseReply(
      "APPROVE a1b2c3d4-e5f6-7890-abcd-ef1234567890 123456",
      "+15551234567",
      1000,
    );
    expect(reply).toEqual({
      sender: "+15551234567",
      decision: "approved",
      requestId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      otc: "123456",
      timestamp: 1000,
    });
  });

  it("parses DENY reply", () => {
    const reply = parseReply(
      "DENY a1b2c3d4-e5f6-7890-abcd-ef1234567890 654321",
      "+15559876543",
      2000,
    );
    expect(reply).toEqual({
      sender: "+15559876543",
      decision: "denied",
      requestId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      otc: "654321",
      timestamp: 2000,
    });
  });

  it("is case insensitive for action", () => {
    const reply = parseReply(
      "approve a1b2c3d4-e5f6-7890-abcd-ef1234567890 111111",
      "+15551234567",
      1000,
    );
    expect(reply).not.toBeNull();
    expect(reply!.decision).toBe("approved");
  });

  it("trims whitespace", () => {
    const reply = parseReply(
      "  APPROVE a1b2c3d4-e5f6-7890-abcd-ef1234567890 999999  ",
      "+15551234567",
      1000,
    );
    expect(reply).not.toBeNull();
    expect(reply!.otc).toBe("999999");
  });

  it("returns null for non-matching messages", () => {
    expect(parseReply("hello", "+15551234567", 1000)).toBeNull();
    expect(parseReply("APPROVE", "+15551234567", 1000)).toBeNull();
    expect(parseReply("APPROVE req-id", "+15551234567", 1000)).toBeNull();
    expect(parseReply("APPROVE req-id 12345", "+15551234567", 1000)).toBeNull(); // 5 digits
    expect(parseReply("APPROVE req-id 1234567", "+15551234567", 1000)).toBeNull(); // 7 digits
    expect(
      parseReply("MAYBE a1b2c3d4-e5f6-7890-abcd-ef1234567890 123456", "+15551234567", 1000),
    ).toBeNull();
  });

  it("returns null for empty message", () => {
    expect(parseReply("", "+15551234567", 1000)).toBeNull();
  });
});
