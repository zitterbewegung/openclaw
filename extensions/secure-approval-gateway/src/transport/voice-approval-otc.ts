/**
 * OTC (One-Time Code) speech formatting and parsing utilities for voice approval.
 *
 * Converts between numeric OTC codes and their spoken-word equivalents for
 * use with STT/TTS in the interactive voice approval pipeline.
 */

const DIGIT_WORDS: Record<string, string> = {
  "0": "zero",
  "1": "one",
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine",
};

/** Reverse mapping: word → digit */
const WORD_TO_DIGIT: Record<string, string> = {};
for (const [digit, word] of Object.entries(DIGIT_WORDS)) {
  WORD_TO_DIGIT[word] = digit;
}
// Common STT variants
WORD_TO_DIGIT["oh"] = "0";
WORD_TO_DIGIT["o"] = "0";
WORD_TO_DIGIT["nought"] = "0";
WORD_TO_DIGIT["nil"] = "0";
WORD_TO_DIGIT["to"] = "2"; // common STT mishearing of "two"
WORD_TO_DIGIT["too"] = "2";
WORD_TO_DIGIT["for"] = "4"; // common STT mishearing of "four"
WORD_TO_DIGIT["fore"] = "4";
WORD_TO_DIGIT["ate"] = "8"; // common STT mishearing of "eight"
WORD_TO_DIGIT["won"] = "1"; // common STT mishearing of "one"

/**
 * Format an OTC code for TTS speech output.
 * "483291" → "four, eight, three, two, nine, one"
 */
export function formatOtcForSpeech(otc: string): string {
  return otc
    .split("")
    .map((d) => DIGIT_WORDS[d] ?? d)
    .join(", ");
}

/**
 * Parse a spoken OTC from STT transcript back to digits.
 * Handles: digit words, raw numbers, "oh"/"zero" variants, mixed formats.
 *
 * "four eight three two nine one" → "483291"
 * "4 8 3 2 9 1" → "483291"
 * "four eight three two nine oh" → "483290"
 * "483291" → "483291"
 */
export function parseSpokenOtc(spoken: string): string | null {
  const normalized = spoken.toLowerCase().trim();
  if (!normalized) return null;

  // Fast path: already a pure digit string of expected length
  if (/^\d{6}$/.test(normalized)) {
    return normalized;
  }

  // Tokenize on whitespace and commas
  const tokens = normalized.split(/[\s,]+/).filter(Boolean);
  const digits: string[] = [];

  for (const token of tokens) {
    // Single digit character
    if (/^\d$/.test(token)) {
      digits.push(token);
      continue;
    }

    // Multi-digit number — split into individual digits
    if (/^\d+$/.test(token)) {
      digits.push(...token.split(""));
      continue;
    }

    // Word → digit
    const digit = WORD_TO_DIGIT[token];
    if (digit !== undefined) {
      digits.push(digit);
      continue;
    }

    // Unknown token — skip (STT noise like "um", "uh")
  }

  if (digits.length !== 6) {
    return null;
  }

  return digits.join("");
}

/** Parsed voice decision result */
export type VoiceDecision = {
  decision: "approved" | "denied";
  otc: string;
};

/**
 * Parse a full voice approval/denial response from STT.
 *
 * Expected format: "approve <digits>" or "deny <digits>"
 *
 * "approve four eight three two nine one" → { decision: "approved", otc: "483291" }
 * "deny 4 8 3 2 9 1" → { decision: "denied", otc: "483291" }
 */
export function parseVoiceDecision(transcript: string): VoiceDecision | null {
  const normalized = transcript.toLowerCase().trim();
  if (!normalized) return null;

  // Extract action keyword
  const tokens = normalized.split(/[\s,]+/).filter(Boolean);
  if (tokens.length < 2) return null;

  const action = tokens[0]!;
  let decision: "approved" | "denied";

  if (isApproveWord(action)) {
    decision = "approved";
  } else if (isDenyWord(action)) {
    decision = "denied";
  } else {
    return null;
  }

  // Rest of tokens are the OTC
  const otcPart = tokens.slice(1).join(" ");
  const otc = parseSpokenOtc(otcPart);
  if (!otc) return null;

  return { decision, otc };
}

function isApproveWord(word: string): boolean {
  return ["approve", "approved", "accept", "yes", "confirm", "allow"].includes(word);
}

function isDenyWord(word: string): boolean {
  return ["deny", "denied", "reject", "no", "decline", "block"].includes(word);
}
