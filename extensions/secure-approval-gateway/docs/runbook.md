# Secure Approval Gateway — Operations Runbook

## Initial Setup

### 1. Set up Signal identity (separate from personal)

```bash
# Register a dedicated Signal account for the gateway
# Use a separate phone number from your personal Signal
signal-cli -u +1GATEWAY_NUMBER register
signal-cli -u +1GATEWAY_NUMBER verify CODE

# Start signal-cli as a daemon
signal-cli -u +1GATEWAY_NUMBER daemon --http 127.0.0.1:8080
```

### 2. Generate master encryption key

```bash
# Generate a strong key and store securely
openssl rand -base64 48 > ~/.openclaw/secure-approval-gateway/master.key
chmod 600 ~/.openclaw/secure-approval-gateway/master.key

# Or set as environment variable
export SAG_MASTER_KEY="$(openssl rand -base64 48)"
```

### 3. Configure the plugin

```yaml
# In openclaw config (openclaw.yaml or via openclaw config set)
plugins:
  secure-approval-gateway:
    enabled: true
    signal:
      baseUrl: "http://127.0.0.1:8080"
      account: "+1GATEWAY_NUMBER"
      approverNumber: "+1YOUR_PERSONAL_NUMBER"
    highRiskTools:
      - "exec_*"
      - "file_delete"
      - "database_drop"
    encryption:
      keySource: file
      keyFilePath: "~/.openclaw/secure-approval-gateway/master.key"
```

### 4. Verify setup

```bash
# Check signal-cli is reachable
curl http://127.0.0.1:8080/api/v1/check

# Send a test message
curl -X POST http://127.0.0.1:8080/api/v1/rpc \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"send","params":{"message":"SAG test","recipients":["+1YOUR_NUMBER"],"account":"+1GATEWAY_NUMBER"},"id":"test"}'

# Run tests
pnpm vitest run --config vitest.extensions.config.ts extensions/secure-approval-gateway/
```

## Key Rotation

### Rotate master encryption key

1. **Read existing audit log** with current key:

   ```bash
   # Back up current log
   cp ~/.openclaw/secure-approval-gateway/audit.jsonl \
      ~/.openclaw/secure-approval-gateway/audit.jsonl.bak
   ```

2. **Generate new key**:

   ```bash
   openssl rand -base64 48 > ~/.openclaw/secure-approval-gateway/master.key.new
   chmod 600 ~/.openclaw/secure-approval-gateway/master.key.new
   ```

3. **Re-encrypt audit log** (write a migration script or start fresh):

   ```bash
   # Option A: Start fresh log with new key (old log preserved as backup)
   mv ~/.openclaw/secure-approval-gateway/audit.jsonl \
      ~/.openclaw/secure-approval-gateway/audit.jsonl.rotated-$(date +%Y%m%d)

   # Option B: Re-encrypt (requires custom script)
   ```

4. **Update key reference**:

   ```bash
   mv ~/.openclaw/secure-approval-gateway/master.key.new \
      ~/.openclaw/secure-approval-gateway/master.key
   ```

5. **Restart the gateway** to pick up new key.

### Rotate Signal identity

1. Register a new Signal number.
2. Update `signal.account` in config.
3. Restart signal-cli daemon with new account.
4. Verify connectivity.

## Incident Response

### Unauthorized approval detected

1. **Immediately disable** the gateway: set `enabled: false` in config.
2. **Review audit log** for the suspicious entry.
3. **Check `allowedApproverNumbers`** — ensure no unauthorized numbers were added.
4. **Rotate the master key** and Signal identity.
5. **Investigate** how the attacker obtained the OTC (intercepted message, compromised phone).

### Audit log tampering suspected

1. **Verify chain integrity**:

   ```typescript
   import { AuditLog } from "./src/audit/audit-log.js";
   import { verifyChain } from "./src/audit/hash-chain.js";

   const log = new AuditLog("path/to/audit.jsonl", masterKey);
   const entries = log.readAll();
   const brokenAt = verifyChain(entries);
   if (brokenAt >= 0) {
     console.error(`Chain broken at entry ${brokenAt}`);
   }
   ```

2. **Compare with backup** if available.
3. **Preserve evidence** — do not modify the log file.

### Signal daemon unreachable

1. **Check daemon status**: `systemctl status signal-cli` or process list.
2. **Check connectivity**: `curl http://127.0.0.1:8080/api/v1/check`.
3. **The gateway fails closed** — all high-risk tool calls will be blocked.
4. **Restart daemon**: `signal-cli -u +1ACCOUNT daemon --http 127.0.0.1:8080`.

### Rate limit triggered unexpectedly

1. Review pending requests via `approval.list` gateway method.
2. Check for stuck requests that haven't been resolved.
3. Restart the gateway to clear pending state (all pending will be denied).

## Monitoring

- **Audit log growth**: Monitor `~/.openclaw/secure-approval-gateway/audit.jsonl` file size.
- **Pending requests**: Query `approval.list` gateway method periodically.
- **Signal daemon health**: Monitor signal-cli process and `GET /api/v1/check`.
- **Log keywords**: Watch for `[sag]` prefixed log messages at warn/error level.

## Recovery

### Full recovery from backup

1. Stop the gateway.
2. Restore `audit.jsonl` from backup.
3. Ensure master key matches the backup's encryption.
4. Restart the gateway — it will recover seq/hash state from the log.

### Reset (fresh start)

1. Stop the gateway.
2. Remove `~/.openclaw/secure-approval-gateway/audit.jsonl`.
3. Generate new master key.
4. Restart the gateway.
