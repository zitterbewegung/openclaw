import { chmodSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveMasterKey } from "./key-management.js";

describe("resolveMasterKey", () => {
  const origEnv = { ...process.env };
  const tempFiles: string[] = [];

  afterEach(() => {
    process.env = { ...origEnv };
    tempFiles.length = 0;
  });

  it("reads key from env var", () => {
    process.env.SAG_TEST_KEY = "my-secret-key";
    const key = resolveMasterKey({
      keySource: "env",
      keyEnvVar: "SAG_TEST_KEY",
    });
    expect(key).toBe("my-secret-key");
  });

  it("trims whitespace from env var", () => {
    process.env.SAG_TEST_KEY = "  key-with-spaces  ";
    const key = resolveMasterKey({
      keySource: "env",
      keyEnvVar: "SAG_TEST_KEY",
    });
    expect(key).toBe("key-with-spaces");
  });

  it("throws when env var is missing", () => {
    delete process.env.SAG_MISSING_KEY;
    expect(() => resolveMasterKey({ keySource: "env", keyEnvVar: "SAG_MISSING_KEY" })).toThrow(
      "not set or empty",
    );
  });

  it("throws when env var is empty", () => {
    process.env.SAG_EMPTY_KEY = "";
    expect(() => resolveMasterKey({ keySource: "env", keyEnvVar: "SAG_EMPTY_KEY" })).toThrow(
      "not set or empty",
    );
  });

  it("reads key from file with correct permissions (0600)", () => {
    const keyFile = join(tmpdir(), `sag-test-key-${Date.now()}.txt`);
    writeFileSync(keyFile, "file-based-key\n", { mode: 0o600 });
    tempFiles.push(keyFile);
    const key = resolveMasterKey({
      keySource: "file",
      keyEnvVar: "unused",
      keyFilePath: keyFile,
    });
    expect(key).toBe("file-based-key");
  });

  it("throws when key file has insecure permissions", () => {
    const keyFile = join(tmpdir(), `sag-test-key-insecure-${Date.now()}.txt`);
    writeFileSync(keyFile, "insecure-key\n", { mode: 0o644 });
    tempFiles.push(keyFile);
    expect(() =>
      resolveMasterKey({
        keySource: "file",
        keyEnvVar: "unused",
        keyFilePath: keyFile,
      }),
    ).toThrow("insecure permissions");
  });

  it("throws when file is missing", () => {
    expect(() =>
      resolveMasterKey({
        keySource: "file",
        keyEnvVar: "unused",
        keyFilePath: "/nonexistent/path/key.txt",
      }),
    ).toThrow("Key file not found");
  });

  it("throws when keyFilePath is not set for file source", () => {
    expect(() => resolveMasterKey({ keySource: "file", keyEnvVar: "unused" })).toThrow(
      "keyFilePath must be set",
    );
  });

  it("throws for keychain source (not implemented)", () => {
    expect(() => resolveMasterKey({ keySource: "keychain", keyEnvVar: "unused" })).toThrow(
      "not yet implemented",
    );
  });
});
