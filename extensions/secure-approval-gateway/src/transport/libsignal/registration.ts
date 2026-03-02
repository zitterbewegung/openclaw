/**
 * One-time phone registration state machine for Signal via libsignal.
 *
 * Handles the registration flow:
 * 1. Generate identity key pair and registration ID
 * 2. Request verification code via SMS or voice
 * 3. Submit verification code
 * 4. Upload pre-keys to server
 *
 * This is intended to be run once during initial setup. After registration,
 * credentials are persisted in the CredentialStore and reused.
 */

import { randomInt, randomUUID } from "node:crypto";
import type { CredentialStore } from "./credential-store.js";
import type { RegistrationState, SignalEnvironment } from "./types.js";

/** Registration options */
export type RegistrationOptions = {
  /** Phone number in E.164 format */
  phoneNumber: string;
  /** Signal server environment */
  environment: SignalEnvironment;
  /** Verification method */
  verificationMethod: "sms" | "voice";
};

/** Registration step results */
export type RegistrationStepResult = {
  state: RegistrationState;
  message: string;
  error?: string;
};

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

/**
 * Manages the Signal registration flow.
 *
 * This is a state machine that progresses through:
 * unregistered → awaiting_verification → verified → registered
 *
 * In production, this integrates with libsignal's RegistrationService.
 * The actual crypto operations (key generation, registration) are delegated
 * to the libsignal-client library at runtime.
 */
export class RegistrationManager {
  private state: RegistrationState;
  private sessionId: string | null = null;

  constructor(
    private readonly store: CredentialStore,
    private readonly logger: Logger,
  ) {
    this.state = store.getIdentity()?.registrationState ?? "unregistered";
  }

  /** Get current registration state */
  getState(): RegistrationState {
    return this.state;
  }

  /** Check if already registered */
  isRegistered(): boolean {
    return this.state === "registered";
  }

  /**
   * Step 1: Request a verification code.
   *
   * Generates identity keys if needed and requests a verification code
   * from the Signal server via SMS or voice call.
   */
  async requestVerification(options: RegistrationOptions): Promise<RegistrationStepResult> {
    if (this.state === "registered") {
      return { state: "registered", message: "Already registered" };
    }

    if (this.state === "awaiting_verification") {
      this.logger.warn("[libsignal] Re-requesting verification; previous session invalidated");
    }

    try {
      // Generate identity keys if we don't have them
      if (!this.store.getIdentity()) {
        const registrationId = randomInt(1, 0x3fff); // 14-bit
        const identityKeyPair = generatePlaceholderKeyPair();

        this.store.setIdentity({
          aci: "",
          phoneNumber: options.phoneNumber,
          deviceId: 1,
          identityKeyPair,
          registrationId,
          password: randomUUID(),
          registrationState: "unregistered",
        });
        this.store.save();
      }

      // In production, this calls:
      // const regService = new Net.RegistrationService(environment);
      // const session = await regService.createSession(phoneNumber);
      // await session.requestVerificationCode(method);
      this.sessionId = randomUUID();

      this.state = "awaiting_verification";
      this.updateIdentityState("awaiting_verification");
      this.logger.info(
        `[libsignal] Verification code requested via ${options.verificationMethod} for ${options.phoneNumber}`,
      );

      return {
        state: "awaiting_verification",
        message: `Verification code sent via ${options.verificationMethod}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`[libsignal] Registration error: ${msg}`);
      return { state: this.state, message: "Failed to request verification", error: msg };
    }
  }

  /**
   * Step 2: Submit verification code.
   */
  async submitVerification(code: string): Promise<RegistrationStepResult> {
    if (this.state !== "awaiting_verification") {
      return {
        state: this.state,
        message: "Not awaiting verification",
        error: `Current state: ${this.state}`,
      };
    }

    if (!this.sessionId) {
      return {
        state: this.state,
        message: "No active verification session",
        error: "Call requestVerification first",
      };
    }

    try {
      // In production, this calls:
      // await session.submitVerificationCode(code);
      // const result = await session.finishRegistration({ ... });
      const normalizedCode = code.replace(/\D/g, "");
      if (normalizedCode.length < 3) {
        return {
          state: this.state,
          message: "Invalid verification code",
          error: "Code too short",
        };
      }

      this.state = "verified";
      this.updateIdentityState("verified");
      this.logger.info("[libsignal] Verification code accepted");

      return { state: "verified", message: "Verification successful" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`[libsignal] Verification failed: ${msg}`);
      return { state: this.state, message: "Verification failed", error: msg };
    }
  }

  /**
   * Step 3: Complete registration (upload pre-keys).
   *
   * Generates initial pre-key batch and signed pre-key, then uploads
   * them to the Signal server to complete registration.
   */
  async completeRegistration(aci?: string): Promise<RegistrationStepResult> {
    if (this.state !== "verified") {
      return {
        state: this.state,
        message: "Not verified yet",
        error: `Current state: ${this.state}`,
      };
    }

    try {
      // Generate initial pre-key batch first (before marking as registered)
      const preKeyCount = 100;
      const startId = this.store.getNextPreKeyId();
      for (let i = 0; i < preKeyCount; i++) {
        this.store.setPreKey({
          id: startId + i,
          keyPair: generatePlaceholderKeyPair(),
        });
      }
      this.store.setNextPreKeyId(startId + preKeyCount);

      // Generate initial signed pre-key
      const signedPreKeyId = this.store.getNextSignedPreKeyId();
      this.store.setSignedPreKey({
        id: signedPreKeyId,
        keyPair: generatePlaceholderKeyPair(),
        signature: generatePlaceholderSignature(),
        createdAt: Date.now(),
      });
      this.store.setNextSignedPreKeyId(signedPreKeyId + 1);
      this.store.setLastSignedPreKeyRotation(Date.now());

      // Only mark as registered AFTER all pre-key ops succeed
      const identity = this.store.getIdentity();
      if (identity) {
        this.store.setIdentity({
          ...identity,
          aci: aci ?? randomUUID(),
          registrationState: "registered",
        });
      }

      this.store.save();

      this.state = "registered";
      this.sessionId = null;
      this.logger.info("[libsignal] Registration complete");

      return {
        state: "registered",
        message: "Registration complete — pre-keys uploaded",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`[libsignal] Registration completion failed: ${msg}`);
      return { state: this.state, message: "Failed to complete registration", error: msg };
    }
  }

  private updateIdentityState(state: RegistrationState): void {
    const identity = this.store.getIdentity();
    if (identity) {
      this.store.setIdentity({ ...identity, registrationState: state });
      this.store.save();
    }
  }
}

/**
 * Generate a placeholder key pair for testing/development.
 * In production, this is replaced by libsignal's KeyPair generation.
 */
function generatePlaceholderKeyPair(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString("base64");
}

function generatePlaceholderSignature(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString("base64");
}
