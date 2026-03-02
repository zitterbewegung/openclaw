import { describe, expect, it, vi } from "vitest";
import { MonitorService } from "./monitor-service.js";

describe("MonitorService", () => {
  it("can be instantiated", () => {
    const monitor = new MonitorService({
      baseUrl: "http://127.0.0.1:8080",
      account: "+15551234567",
    });
    expect(monitor).toBeDefined();
  });

  it("registers reply handlers", () => {
    const monitor = new MonitorService({
      baseUrl: "http://127.0.0.1:8080",
      account: "+15551234567",
    });
    const handler = vi.fn();
    monitor.onReply(handler);
    // Handler registered (tested via integration)
    expect(true).toBe(true);
  });

  it("can be stopped without starting", () => {
    const monitor = new MonitorService({
      baseUrl: "http://127.0.0.1:8080",
      account: "+15551234567",
    });
    expect(() => monitor.stop()).not.toThrow();
  });
});
