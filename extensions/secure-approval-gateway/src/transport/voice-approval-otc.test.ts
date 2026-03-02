import { describe, expect, it } from "vitest";
import { formatOtcForSpeech, parseSpokenOtc, parseVoiceDecision } from "./voice-approval-otc.js";

describe("formatOtcForSpeech", () => {
  it("formats a 6-digit OTC as comma-separated words", () => {
    expect(formatOtcForSpeech("483291")).toBe("four, eight, three, two, nine, one");
  });

  it("handles all digits", () => {
    expect(formatOtcForSpeech("0123456789")).toBe(
      "zero, one, two, three, four, five, six, seven, eight, nine",
    );
  });

  it("handles repeated digits", () => {
    expect(formatOtcForSpeech("111111")).toBe("one, one, one, one, one, one");
  });
});

describe("parseSpokenOtc", () => {
  it("parses digit words", () => {
    expect(parseSpokenOtc("four eight three two nine one")).toBe("483291");
  });

  it("parses raw digit string", () => {
    expect(parseSpokenOtc("483291")).toBe("483291");
  });

  it("parses space-separated digits", () => {
    expect(parseSpokenOtc("4 8 3 2 9 1")).toBe("483291");
  });

  it("handles 'oh' as zero", () => {
    expect(parseSpokenOtc("four eight three two nine oh")).toBe("483290");
  });

  it("handles 'o' as zero", () => {
    expect(parseSpokenOtc("one o two o three o")).toBe("102030");
  });

  it("handles mixed words and digits", () => {
    expect(parseSpokenOtc("four 8 three 2 nine 1")).toBe("483291");
  });

  it("handles comma-separated words", () => {
    expect(parseSpokenOtc("four, eight, three, two, nine, one")).toBe("483291");
  });

  it("handles multi-digit token", () => {
    expect(parseSpokenOtc("48 32 91")).toBe("483291");
  });

  it("ignores STT noise words", () => {
    expect(parseSpokenOtc("um four eight uh three two nine one")).toBe("483291");
  });

  it("handles common STT misheard words", () => {
    expect(parseSpokenOtc("won to three for five six")).toBe("123456");
  });

  it("returns null for wrong digit count", () => {
    expect(parseSpokenOtc("one two three")).toBeNull();
    expect(parseSpokenOtc("one two three four five six seven")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(parseSpokenOtc("")).toBeNull();
  });

  it("returns null for whitespace only", () => {
    expect(parseSpokenOtc("   ")).toBeNull();
  });

  it("is case insensitive", () => {
    expect(parseSpokenOtc("Four Eight Three Two Nine One")).toBe("483291");
  });
});

describe("parseVoiceDecision", () => {
  it("parses approve with digit words", () => {
    const result = parseVoiceDecision("approve four eight three two nine one");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("parses deny with digit words", () => {
    const result = parseVoiceDecision("deny four eight three two nine one");
    expect(result).toEqual({ decision: "denied", otc: "483291" });
  });

  it("parses approve with digits", () => {
    const result = parseVoiceDecision("approve 4 8 3 2 9 1");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("handles 'approved' keyword", () => {
    const result = parseVoiceDecision("approved four eight three two nine one");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("handles 'yes' as approve", () => {
    const result = parseVoiceDecision("yes four eight three two nine one");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("handles 'confirm' as approve", () => {
    const result = parseVoiceDecision("confirm four eight three two nine one");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("handles 'reject' as deny", () => {
    const result = parseVoiceDecision("reject four eight three two nine one");
    expect(result).toEqual({ decision: "denied", otc: "483291" });
  });

  it("handles 'no' as deny", () => {
    const result = parseVoiceDecision("no four eight three two nine one");
    expect(result).toEqual({ decision: "denied", otc: "483291" });
  });

  it("handles 'block' as deny", () => {
    const result = parseVoiceDecision("block four eight three two nine one");
    expect(result).toEqual({ decision: "denied", otc: "483291" });
  });

  it("is case insensitive", () => {
    const result = parseVoiceDecision("APPROVE Four Eight Three Two Nine One");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("returns null for unknown action", () => {
    expect(parseVoiceDecision("maybe four eight three two nine one")).toBeNull();
  });

  it("returns null for missing OTC", () => {
    expect(parseVoiceDecision("approve")).toBeNull();
  });

  it("returns null for wrong OTC length", () => {
    expect(parseVoiceDecision("approve one two three")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(parseVoiceDecision("")).toBeNull();
  });

  it("handles comma-separated OTC", () => {
    const result = parseVoiceDecision("approve four, eight, three, two, nine, one");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });

  it("handles multi-digit OTC token", () => {
    const result = parseVoiceDecision("approve 483291");
    expect(result).toEqual({ decision: "approved", otc: "483291" });
  });
});
