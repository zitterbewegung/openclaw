import { parseReply } from "./transport/signal-cli-transport.js";
import type { SignalReply } from "./transport/types.js";

type MonitorConfig = {
  baseUrl: string;
  account: string;
};

type SseEvent = {
  event?: string;
  data?: string;
  id?: string;
};

export type ReplyHandler = (reply: SignalReply) => void;

/**
 * SSE monitor that listens for Signal message events and extracts
 * approval/denial replies.
 */
export class MonitorService {
  private readonly config: MonitorConfig;
  private abortController: AbortController | null = null;
  private handlers: ReplyHandler[] = [];

  constructor(config: MonitorConfig) {
    this.config = config;
  }

  onReply(handler: ReplyHandler): void {
    this.handlers.push(handler);
  }

  /**
   * MED-4 fix: Fire-and-forget the SSE loop so start() returns promptly
   * and doesn't block the service lifecycle.
   */
  async start(): Promise<void> {
    this.abortController = new AbortController();
    // Do not await — the loop runs in the background until stop() is called
    this.runLoop().catch(() => {});
  }

  stop(): void {
    this.abortController?.abort();
    this.abortController = null;
  }

  private async runLoop(): Promise<void> {
    const baseUrl = this.config.baseUrl.replace(/\/+$/, "");
    const url = new URL(`${baseUrl}/api/v1/events`);
    url.searchParams.set("account", this.config.account);

    let reconnectDelay = 1000;
    const maxDelay = 10_000;

    while (!this.abortController?.signal.aborted) {
      try {
        const res = await fetch(url, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: this.abortController?.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE connect failed (${res.status})`);
        }

        reconnectDelay = 1000;
        await this.processStream(res.body);
      } catch (err) {
        if (this.abortController?.signal.aborted) return;

        // Exponential backoff with jitter
        const jitter = reconnectDelay * 0.2 * Math.random();
        await this.sleep(reconnectDelay + jitter);
        reconnectDelay = Math.min(reconnectDelay * 2, maxDelay);
      }
    }
  }

  private async processStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent: SseEvent = {};

    const flushEvent = () => {
      if (currentEvent.data) {
        this.handleSseEvent(currentEvent);
      }
      currentEvent = {};
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      let lineEnd = buffer.indexOf("\n");

      while (lineEnd !== -1) {
        let line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);

        if (line === "") {
          flushEvent();
        } else if (!line.startsWith(":")) {
          const colonIdx = line.indexOf(":");
          if (colonIdx > 0) {
            const field = line.slice(0, colonIdx).trim();
            const rawValue = line.slice(colonIdx + 1);
            const val = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
            if (field === "event") currentEvent.event = val;
            else if (field === "data")
              currentEvent.data = currentEvent.data ? `${currentEvent.data}\n${val}` : val;
            else if (field === "id") currentEvent.id = val;
          }
        }

        lineEnd = buffer.indexOf("\n");
      }
    }
    flushEvent();
  }

  private handleSseEvent(event: SseEvent): void {
    if (!event.data) return;

    try {
      const parsed = JSON.parse(event.data) as {
        envelope?: {
          dataMessage?: { message?: string; timestamp?: number };
          sourceNumber?: string;
          source?: string;
        };
      };

      const envelope = parsed.envelope;
      if (!envelope?.dataMessage?.message) return;

      const sender = envelope.sourceNumber ?? envelope.source ?? "";
      const timestamp = envelope.dataMessage.timestamp ?? Date.now();
      const reply = parseReply(envelope.dataMessage.message, sender, timestamp);

      if (reply) {
        for (const handler of this.handlers) {
          handler(reply);
        }
      }
    } catch {
      // Ignore malformed events
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.abortController?.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
}
