# Secure Approval Gateway — STRIDE Threat Model

## Trust Boundaries

```
┌─────────────────────────────────────────────┐
│                OpenClaw Host                │
│  ┌────────────────────────────────────────┐ │
│  │       Approval Gateway Plugin         │ │
│  │  ┌──────────┐ ┌───────────────────┐   │ │
│  │  │ Hook     │ │ Request Manager   │   │ │
│  │  │ Handler  │ │ (OTC, State, Rate)│   │ │
│  │  └──────────┘ └───────────────────┘   │ │
│  │  ┌──────────┐ ┌───────────────────┐   │ │
│  │  │ Audit Log│ │ Signal Transport  │   │ │
│  │  │ (AES-GCM)│ │ (JSON-RPC)       │   │ │
│  │  └──────────┘ └───────────────────┘   │ │
│  └────────────────────────────────────────┘ │
│                                             │
│  ┌────────────────────────────────────────┐ │
│  │ TB1: signal-cli daemon (localhost)     │ │
│  └────────────────────────────────────────┘ │
└─────────────────────────────────────────────┘
              │ TB2: Network
              ▼
┌─────────────────────────────────────────────┐
│          Signal Service (external)          │
└─────────────────────────────────────────────┘
              │ TB3: E2E Encrypted Channel
              ▼
┌─────────────────────────────────────────────┐
│       Approver's Signal Client (phone)      │
└─────────────────────────────────────────────┘
```

## STRIDE Analysis

### S — Spoofing

| Threat                                           | Risk   | Mitigation                                                                                    |
| ------------------------------------------------ | ------ | --------------------------------------------------------------------------------------------- |
| Attacker sends approval from unauthorized number | High   | `allowedApproverNumbers` allowlist — only configured numbers accepted                         |
| Attacker replays intercepted approval            | Medium | OTC is single-use, tracked in replay set until request expiry                                 |
| Attacker guesses OTC                             | Low    | 6-digit code (900K possibilities), SHA-256 hashed, constant-time comparison, expires in 2 min |
| Attacker spoofs signal-cli SSE events            | Low    | signal-cli runs on localhost, TB1 boundary. Bind to 127.0.0.1                                 |

### T — Tampering

| Threat                                | Risk   | Mitigation                                                                       |
| ------------------------------------- | ------ | -------------------------------------------------------------------------------- |
| Attacker modifies audit log entries   | High   | SHA-256 hash chain — each entry references previous hash; tampering breaks chain |
| Attacker modifies log file on disk    | Medium | AES-256-GCM encryption — authenticated encryption detects any modification       |
| Attacker modifies approval in transit | Low    | Signal provides E2E encryption; signal-cli daemon on localhost                   |

### R — Repudiation

| Threat                                        | Risk   | Mitigation                                                         |
| --------------------------------------------- | ------ | ------------------------------------------------------------------ |
| Approver denies making a decision             | Medium | Full audit trail with sender number, timestamp, decision, OTC hash |
| Operator claims tool call was not intercepted | Low    | All interceptions logged with request creation event               |
| Chain of events is unclear                    | Low    | Sequential audit entries with monotonic sequence numbers           |

### I — Information Disclosure

| Threat                                | Risk   | Mitigation                                                                      |
| ------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| Audit log leaks tool parameters       | High   | `redactParams: true` by default — params not stored in audit or Signal messages |
| OTC exposed in audit log              | Medium | Only SHA-256 hash stored at rest, never plaintext                               |
| Master key leaked                     | High   | Key resolved from env/file at runtime, never stored in config or logs           |
| Audit log readable by other processes | Medium | AES-256-GCM encryption with scrypt key derivation per entry                     |

### D — Denial of Service

| Threat                               | Risk   | Mitigation                                                       |
| ------------------------------------ | ------ | ---------------------------------------------------------------- |
| Flood of approval requests           | Medium | Rate limiting: max pending (5), per-minute cap (10)              |
| Repeated denials to trigger cooldown | Low    | Cooldown is a defense mechanism, not an attack surface           |
| signal-cli daemon unavailable        | Medium | Transport failure returns null → fail closed (tool call blocked) |
| SSE connection drops                 | Low    | Automatic reconnection with exponential backoff                  |

### E — Elevation of Privilege

| Threat                                     | Risk   | Mitigation                                                                             |
| ------------------------------------------ | ------ | -------------------------------------------------------------------------------------- |
| Bypass approval by modifying config        | Medium | Config validation via Zod schema; enabled=false by default                             |
| Agent circumvents hook                     | Low    | Hook runs at priority 100 (early in chain); framework enforces hook results            |
| Approval for wrong tool                    | Low    | Request ID + tool name bound at creation; verified on reply                            |
| Race condition between expiry and approval | Low    | State machine enforces single terminal transition; expired requests cannot be approved |

## Residual Risks

1. **signal-cli daemon compromise**: If an attacker gains access to the signal-cli daemon process, they can send arbitrary messages. Mitigate by running signal-cli with minimal privileges and binding to localhost only.

2. **Key compromise**: If `SAG_MASTER_KEY` is leaked, all audit log entries can be decrypted. Mitigate with key rotation procedures and secure key storage (file permissions, HSM).

3. **Phone number takeover**: If an attacker takes over the approver's phone number (SIM swap), they can approve requests. Mitigate by using Signal's registration lock and monitoring for unexpected number changes.

4. **Timing attacks on OTC**: While constant-time comparison is used, network timing could theoretically leak information. Mitigated by the short expiry window and single-use nature of codes.
