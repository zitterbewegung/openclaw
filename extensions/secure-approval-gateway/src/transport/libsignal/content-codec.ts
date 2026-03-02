/**
 * Minimal Signal Content/DataMessage protobuf codec.
 *
 * Encodes and decodes only the fields needed for text messaging:
 * - Content.dataMessage (field 1)
 * - DataMessage.body (field 1)
 * - DataMessage.timestamp (field 5)
 *
 * Uses manual protobuf encoding/decoding to avoid pulling in the full
 * protobufjs library for just two fields. Wire format reference:
 * https://protobuf.dev/programming-guides/encoding/
 */

/** Decoded text message from a Signal Content protobuf */
export type DecodedDataMessage = {
  body: string;
  timestamp: bigint;
};

// Protobuf wire types
const WIRE_VARINT = 0;
const WIRE_LENGTH_DELIMITED = 2;

// Field tags
const CONTENT_DATA_MESSAGE_TAG = (1 << 3) | WIRE_LENGTH_DELIMITED; // field 1, LEN
const DATA_MESSAGE_BODY_TAG = (1 << 3) | WIRE_LENGTH_DELIMITED; // field 1, LEN
const DATA_MESSAGE_TIMESTAMP_TAG = (5 << 3) | WIRE_VARINT; // field 5, VARINT

/**
 * Encode a text message as a Signal Content protobuf.
 *
 * Produces: Content { dataMessage: DataMessage { body, timestamp } }
 */
export function encodeContent(body: string, timestamp: bigint): Uint8Array {
  const dataMessage = encodeDataMessage(body, timestamp);
  return encodeLengthDelimited(CONTENT_DATA_MESSAGE_TAG, dataMessage);
}

/**
 * Decode a Signal Content protobuf into a text message.
 * Returns null if no DataMessage with a body is found.
 */
export function decodeContent(data: Uint8Array): DecodedDataMessage | null {
  const reader = new ProtoReader(data);

  while (reader.hasMore()) {
    const tag = reader.readVarint();
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 0x7n);

    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      // Content.dataMessage
      const nested = reader.readBytes();
      return decodeDataMessage(nested);
    }

    // Skip unknown fields
    reader.skipField(wireType);
  }

  return null;
}

function encodeDataMessage(body: string, timestamp: bigint): Uint8Array {
  const bodyBytes = new TextEncoder().encode(body);
  const bodyField = encodeLengthDelimited(DATA_MESSAGE_BODY_TAG, bodyBytes);
  const timestampField = encodeVarintField(DATA_MESSAGE_TIMESTAMP_TAG, timestamp);

  const result = new Uint8Array(bodyField.length + timestampField.length);
  result.set(bodyField, 0);
  result.set(timestampField, bodyField.length);
  return result;
}

function decodeDataMessage(data: Uint8Array): DecodedDataMessage | null {
  const reader = new ProtoReader(data);
  let body: string | undefined;
  let timestamp = 0n;

  while (reader.hasMore()) {
    const tag = reader.readVarint();
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 0x7n);

    if (fieldNumber === 1 && wireType === WIRE_LENGTH_DELIMITED) {
      // DataMessage.body
      const bytes = reader.readBytes();
      body = new TextDecoder().decode(bytes);
    } else if (fieldNumber === 5 && wireType === WIRE_VARINT) {
      // DataMessage.timestamp
      timestamp = reader.readVarint();
    } else {
      reader.skipField(wireType);
    }
  }

  if (body === undefined) {
    return null;
  }

  return { body, timestamp };
}

function encodeLengthDelimited(tag: number, payload: Uint8Array): Uint8Array {
  const tagBytes = encodeVarint(BigInt(tag));
  const lenBytes = encodeVarint(BigInt(payload.length));
  const result = new Uint8Array(tagBytes.length + lenBytes.length + payload.length);
  result.set(tagBytes, 0);
  result.set(lenBytes, tagBytes.length);
  result.set(payload, tagBytes.length + lenBytes.length);
  return result;
}

function encodeVarintField(tag: number, value: bigint): Uint8Array {
  const tagBytes = encodeVarint(BigInt(tag));
  const valueBytes = encodeVarint(value);
  const result = new Uint8Array(tagBytes.length + valueBytes.length);
  result.set(tagBytes, 0);
  result.set(valueBytes, tagBytes.length);
  return result;
}

function encodeVarint(value: bigint): Uint8Array {
  const bytes: number[] = [];
  let v = value;
  while (v > 0x7fn) {
    bytes.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  bytes.push(Number(v & 0x7fn));
  return new Uint8Array(bytes);
}

/** Simple protobuf reader for sequential field parsing */
class ProtoReader {
  private offset = 0;

  constructor(private readonly data: Uint8Array) {}

  hasMore(): boolean {
    return this.offset < this.data.length;
  }

  readVarint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.offset < this.data.length) {
      const byte = this.data[this.offset++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7n;
      if (shift > 63n) {
        throw new Error("Varint too long");
      }
    }
    throw new Error("Unexpected end of data while reading varint");
  }

  readBytes(): Uint8Array {
    const rawLength = this.readVarint();
    if (rawLength > BigInt(this.data.length)) {
      throw new Error("Field length exceeds buffer size");
    }
    const length = Number(rawLength);
    if (this.offset + length > this.data.length) {
      throw new Error("Unexpected end of data while reading bytes");
    }
    const result = this.data.slice(this.offset, this.offset + length);
    this.offset += length;
    return result;
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case WIRE_VARINT:
        this.readVarint();
        break;
      case 1: // 64-bit
        if (this.offset + 8 > this.data.length) {
          throw new Error("Unexpected end of data in 64-bit field");
        }
        this.offset += 8;
        break;
      case WIRE_LENGTH_DELIMITED:
        this.readBytes();
        break;
      case 5: // 32-bit
        if (this.offset + 4 > this.data.length) {
          throw new Error("Unexpected end of data in 32-bit field");
        }
        this.offset += 4;
        break;
      default:
        throw new Error(`Unknown wire type: ${wireType}`);
    }
  }
}
