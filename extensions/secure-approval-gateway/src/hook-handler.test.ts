import { describe, expect, it } from "vitest";
import { matchesHighRiskTool } from "./hook-handler.js";

describe("matchesHighRiskTool", () => {
  it("matches exact tool name", () => {
    expect(matchesHighRiskTool("exec_shell", ["exec_shell"])).toBe(true);
  });

  it("does not match different tool name", () => {
    expect(matchesHighRiskTool("read_file", ["exec_shell"])).toBe(false);
  });

  it("matches glob pattern with trailing wildcard", () => {
    expect(matchesHighRiskTool("dangerous_exec", ["dangerous_*"])).toBe(true);
    expect(matchesHighRiskTool("dangerous_delete", ["dangerous_*"])).toBe(true);
    expect(matchesHighRiskTool("safe_exec", ["dangerous_*"])).toBe(false);
  });

  it("matches glob pattern with leading wildcard", () => {
    expect(matchesHighRiskTool("some_exec", ["*_exec"])).toBe(true);
    expect(matchesHighRiskTool("some_read", ["*_exec"])).toBe(false);
  });

  it("matches glob pattern with middle wildcard", () => {
    expect(matchesHighRiskTool("file_dangerous_op", ["file_*_op"])).toBe(true);
    expect(matchesHighRiskTool("file_safe_read", ["file_*_op"])).toBe(false);
  });

  it("matches multiple patterns", () => {
    const patterns = ["exec_*", "delete_*", "admin_panel"];
    expect(matchesHighRiskTool("exec_shell", patterns)).toBe(true);
    expect(matchesHighRiskTool("delete_user", patterns)).toBe(true);
    expect(matchesHighRiskTool("admin_panel", patterns)).toBe(true);
    expect(matchesHighRiskTool("read_file", patterns)).toBe(false);
  });

  it("handles empty patterns", () => {
    expect(matchesHighRiskTool("any_tool", [])).toBe(false);
  });

  it("handles single star pattern (match everything)", () => {
    expect(matchesHighRiskTool("anything", ["*"])).toBe(true);
  });

  it("escapes regex special characters in pattern", () => {
    expect(matchesHighRiskTool("file.delete", ["file.delete"])).toBe(true);
    expect(matchesHighRiskTool("filexdelete", ["file.delete"])).toBe(false);
  });
});
