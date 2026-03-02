import { readFileSync, statSync } from "node:fs";
import type { ApprovalGatewayConfig } from "../types.js";

/** M-1 fix: Validate key file is not world/group-readable. */
function validateKeyFilePermissions(filePath: string): void {
  try {
    const stat = statSync(filePath);
    // mode & 0o077 checks group and other read/write/exec bits
    if (stat.mode & 0o077) {
      const octal = (stat.mode & 0o777).toString(8);
      throw new Error(
        `Key file ${filePath} has insecure permissions (${octal}). ` + "Run: chmod 600 " + filePath,
      );
    }
  } catch (err) {
    // Re-throw our own errors; ignore stat failures (ENOENT handled later)
    if (err instanceof Error && err.message.includes("insecure permissions")) {
      throw err;
    }
  }
}

/**
 * Resolve the master encryption key from the configured source.
 * Throws if key cannot be resolved — fail closed.
 */
export function resolveMasterKey(config: ApprovalGatewayConfig["encryption"]): string {
  switch (config.keySource) {
    case "env": {
      const key = process.env[config.keyEnvVar];
      if (!key || key.trim().length === 0) {
        throw new Error(
          `Master key env var ${config.keyEnvVar} is not set or empty. ` +
            "Set it to a strong passphrase (32+ chars recommended).",
        );
      }
      return key.trim();
    }
    case "file": {
      if (!config.keyFilePath) {
        throw new Error("encryption.keyFilePath must be set when keySource is 'file'");
      }
      // Validate permissions before reading
      validateKeyFilePermissions(config.keyFilePath);
      try {
        const key = readFileSync(config.keyFilePath, "utf8").trim();
        if (key.length === 0) {
          throw new Error(`Key file ${config.keyFilePath} is empty`);
        }
        return key;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`Key file not found: ${config.keyFilePath}`);
        }
        throw err;
      }
    }
    case "keychain":
      // Placeholder for OS keychain integration (macOS Keychain, libsecret, etc.)
      throw new Error("Keychain key source is not yet implemented. Use 'env' or 'file' instead.");
    default:
      throw new Error(`Unknown key source: ${config.keySource as string}`);
  }
}
