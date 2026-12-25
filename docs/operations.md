# Operations and readiness

## Existing service

The owner provided the original Render environment export on 2026-12-22. A full encrypted Neon database snapshot and separate configuration archive were captured using the [recovery procedure](recovery.md). The isolated restore matched all five legacy table counts and row hashes, including 363 messages and four room keys, with zero unreadable records. Preserve the original deployment and data while making local changes. Confirm the exact legacy room and two user IDs privately before approving any containment deployment. Render management authentication is needed for any authorized deployment update.

The provided configuration identifies Neon PostgreSQL and Python 3.11.9. The legacy source expects `MASTER_KEY`, `DATABASE_URL` and `SECRET_KEY`, with optional MQTT configuration. The containment build requires an explicit fixed room, approved member IDs and exact HTTPS origin. Details are in the implementation log. Keep credential values and private archives in owner-only ignored files.

## Target services

Use one Supabase Free project and one Cloudflare Pages Free origin. The published Supabase pricing page lists 500 MB database size, 1 GB file storage, 5 GB egress, 5 GB cached egress, and project pausing after one week of inactivity. Confirm the actual account configuration, project limits, plan and billing status before provisioning. Disable public signup and other unused Auth providers. Owner approval is required for actual project or account creation and deployment. Record verified settings at cutover.

References: [Supabase pricing](https://supabase.com/pricing), [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [Render API authentication](https://render.com/docs/api), [Render CLI](https://render.com/docs/cli).

## Disposable local Supabase stack

The local integration stack uses the pinned CLI 3.7.0, PostgreSQL 17 and both Edge Functions. All application config copies, generated local Edge secrets, connection settings and CLI logs live in `/tmp/message-grid-local-stack`, with private file permissions. Docker holds the disposable service containers and volumes. Run only on a machine where local Docker access is permitted. From the repository root, with the pinned Node installation and locked dependencies available, run:

```bash
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:$PATH"
export SUPABASE_TELEMETRY_DISABLED=true
umask 077
repo_root=$PWD
bash scripts/dev/prepare-local-stack.sh
cd /tmp/message-grid-local-stack
cli="$repo_root/node_modules/.bin/supabase"
"$cli" start --exclude imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor >start.log 2>&1
"$cli" db reset --local >reset.log 2>&1
"$cli" status -o json >status.json 2>status.log
"$cli" functions serve --env-file supabase/functions/.env >functions.log 2>&1
```

If an existing stack was started with a different Auth configuration, stop the specific `message-grid-local` project with `"$cli" stop --project-id message-grid-local` before starting again. `db reset --local` recreates this disposable database and reapplies migrations. Keep the Edge serve command running while using the stack. In another permitted terminal at the repository root, run the smoke test with the pinned Node PATH above:

```bash
node scripts/dev/local-edge-smoke.mjs
```

The smoke requires an empty membership table after reset. It provisions three synthetic Auth identities and exactly two synthetic members, verifies server-side PIN enrollment and unlock against actual Auth sessions, and runs authorized and unauthorized worker invocations plus cancelled-object cleanup through the private Storage API. It emits assertion names and HTTP status codes. Reset the disposable database before rerunning. The worker uses generated local VAPID keys and has no registered push subscriptions during the smoke. Actual device notification delivery remains a release gate. Keep the status file, generated secrets and service logs private.

The local Auth configuration keeps the email provider enabled for existing users while setting the global signup switch to false. The smoke verifies both successful password sign-in and public signup denial. Both Edge Functions validate their own authorization credentials, so the CLI gateway's JWT verification is disabled for those routes. The `unlock` handler checks verified user JWTs, active membership and allowed origins. `push-dispatch` accepts the scheduler's dedicated bearer secret.

## Future production maintenance

Keep the current verified archive and recovery code in separate owner-controlled protected storage. Back up the entire target database and every committed encrypted voice object, with schema version, sizes and checksums. Restore into a disposable instance and verify source and restored IDs, counts, timestamps and private sample decryption. Keep at least three validated snapshots within available local storage. The target backup/restore commands and repeatable local drill are documented below.

Do not automatically purge committed history or enable paid overage. Quota enforcement, pause/resume, account recovery, revocation, notification failure, and cutover rollback must be tested and documented before production approval.

## Interactive local preview

The preview uses the disposable Supabase stack described above. After a fresh reset, use `node scripts/dev/prepare-local-preview.mjs` to create exactly two synthetic demo identities and a local-only `.env.local`; the script refuses to overwrite an existing environment, credentials file, or accounts. It writes login details to `.private/local-preview-accounts.txt`, an ignored owner-only file. Keep the Edge Functions available while previewing.

Run the frontend from the repository root:

```bash
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:$PATH"
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open http://127.0.0.1:5173. Use a separate browser or incognito window for the second account. Do not reset the disposable database if you want to preserve your current preview messages and enrollments. The local and hosted environments use separate project URLs and public keys.

For a future hosted build, use `.env.production.local` (ignored by Git) for `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and `VITE_VAPID_PUBLIC_KEY`. Obtain the first two from the hosted Supabase project's Connect dialog. Server-only credentials, PIN pepper and VAPID private key belong in the hosted backend, with the exact public HTTPS frontend origin configured. Provisioning and release remain subject to the owner-approved runbook gates.

For a presentation-only Pages release, `npm run build:ui-update` builds a separate candidate and preserves existing content-hashed public assets in the final `dist` output. This helps already-open clients whose HTML or service worker references an older bundle. Publish the built folder only after the owner's local review. No database migration, Edge Function deployment or forced browser refresh is required for this change.

## Isolated full-app browser verification

The full-app Playwright suites use a second disposable project, `message-grid-e2e`, with its API at `http://127.0.0.1:55321`, database port 55322 and app at `http://127.0.0.1:4180`. Browser component fixtures use port 4173. This leaves the interactive preview project and its synthetic history available. Build output, local status, and generated local-only secrets stay in `/tmp/message-grid-e2e-stack`. The browser app is built with mode `e2e`, with the exact isolated HTTP project URL permitted and the emitted Cloudflare CSP/security headers served locally. A normal production build retains the HTTPS-only configuration.

From the repository root:

```bash
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:$PATH"
export SUPABASE_TELEMETRY_DISABLED=true
umask 077
repo_root=$PWD
bash scripts/dev/prepare-e2e-stack.sh
cd /tmp/message-grid-e2e-stack
cli="$repo_root/node_modules/.bin/supabase"
"$cli" start --exclude imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor >start.log 2>&1
"$cli" status -o json >status.json 2>status.log
"$cli" functions serve --env-file supabase/functions/.env >functions.log 2>&1
```

Keep the Edge serve process running. In another terminal with local Docker access, from the repository root:

```bash
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:$PATH"
CHROME_PATH=/opt/google/chrome/chrome npm run test:e2e
# Run only the security suite when diagnosing a security scenario.
CHROME_PATH=/opt/google/chrome/chrome npm run test:e2e -- security-auth
# Run only the sync and voice suite when diagnosing an outbox or Storage issue.
CHROME_PATH=/opt/google/chrome/chrome npm run test:e2e -- sync-voice
```

The reusable `tests/browser/local-stack.ts` fixture creates three randomized synthetic Auth identities and approves exactly two. It verifies the isolated API URL and Docker project working-directory label before access, refuses to reset any unexpected Auth accounts, removes previous synthetic voice objects through the local Storage API, and restores the synthetic room and voice budget before each full-app suite. Run these suites sequentially against the isolated project. The fixture also exposes authenticated clients, PIN enrollment/unlock and recovery helpers, RPC requests and guarded SQL for later tests. The existing preview uses other ports and credentials. For a separate manual test of the built app, run `node scripts/dev/serve-e2e-app.mjs` with the isolated Docker projects running. Never use the E2E project for real accounts or conversation data because subsequent suites reset its synthetic state.

No external push provider is contacted by browser tests. A synthetic push event executes the built worker handler and validates the generic notification. Remote device revocations deny data access immediately at the server; active browsers revalidate access on their existing 12-second sync timer as well as realtime/visibility wake-ups, then clear rendered conversation and release the channel.

The sync/voice suite uses independently authenticated browser contexts and the same disposable room. It deliberately simulates network interruption, repeated realtime frames, lost committed responses, and device clock skew. A synthetic audio oscillator feeds the browser's actual MediaRecorder and MediaStream APIs. The emitted recording is encrypted, uploaded through real local Storage and decrypted for playback in a second context. Safari, Android Chrome, hardware microphone permission and actual network/OS behavior remain part of the owner-authorized real-device matrix.

### Repeatable visual and accessibility verification

With the isolated stack running as above, run the UX suite without an AI tool:

```bash
CHROME_PATH=/opt/google/chrome/chrome npm run test:ux
# Filter one viewport/theme or interactively inspect individual cases.
CHROME_PATH=/opt/google/chrome/chrome npm run test:ux -- -g 'dark 1440'
CHROME_PATH=/opt/google/chrome/chrome npm run test:ux -- --ui
```

Playwright stores synthetic screenshots in `test-results/ux-*`. The suite checks light and dark system themes, the four primary screenshot viewports, additional 375 and 1024 CSS-pixel widths, and axe WCAG A/AA findings. It exercises keyboard navigation and focus restoration, reduced motion and the desktop companions, offline and rejected sends, PIN expiry, a delayed history fetch, and a real quota-warning response. A reduced mobile viewport approximates the space available with an on-screen keyboard; a 720×450 CSS layout with a device scale factor of 2 approximates 200% zoom from 1440×900. Actual browser zoom, hardware keyboards and VoiceOver/TalkBack on physical devices remain in the manual release matrix. Screenshots are disposable synthetic output and can be deleted after review. The next Playwright run normally cleans its output directory.

## Target provisioning, encrypted backups and restore drill (M6)

Run the tools from a trusted owner-controlled machine with encrypted swap or swap disabled. They use Python 3.10+, the pinned recovery packages and `pg_dump`, `pg_restore` and `psql` from a PostgreSQL client major version at least as recent as the source. Allow several times the total size of the compressed database and voice objects in RAM for archive authentication and encryption. The archive is assembled in memory and written only as authenticated ciphertext. Do not run production provisioning without the owner's explicit authorization.

```bash
python3 -m venv .venv/recovery
.venv/recovery/bin/python -m pip install -r scripts/ops/requirements-recovery.txt
umask 077
mkdir -p .private backups
```

In a private editor, prepare `.private/target-source.json` with the exact fields below. Use the Supabase project API origin and direct PostgreSQL URL or session-mode pooler URL (port 5432). The scripts require hostname-verified TLS for hosted connections. If the database uses a project-specific CA, download its root certificate from the trusted owner dashboard and specify the local path in the connection URL using the `sslrootcert` parameter. Use the project's service-role credential, never the public browser key. Keep this file mode `0600`, outside any shared directory. Local disposable projects use their loopback API and database ports. Do not paste the filled configuration into chat or logs.

```json
{
  "api_url": "https://PROJECT.supabase.co",
  "database_url": "postgresql://OWNER:REPLACE@db.PROJECT.supabase.co:5432/postgres",
  "service_role_key": "REPLACE"
}
```

For initial provisioning, create a separate protected `.private/target-provision.json` with the same three fields and an `accounts` array containing exactly two entries. Replace the fictional email addresses, display names and passwords privately with the approved members' values. Each password must be at least 12 characters. Disable public signup on the actual project before provisioning.

```json
{
  "accounts": [
    {"slot": "A", "email": "member-a@example.invalid", "display_name": "Member A", "password": "REPLACE_WITH_PRIVATE_PASSWORD"},
    {"slot": "B", "email": "member-b@example.invalid", "display_name": "Member B", "password": "REPLACE_WITH_PRIVATE_PASSWORD"}
  ]
}
```

```bash
.venv/recovery/bin/python scripts/ops/provision-users.py --config .private/target-provision.json
# Only after owner authorization:
.venv/recovery/bin/python scripts/ops/provision-users.py --config .private/target-provision.json --apply
```

Dry run reads the Auth/membership tables and verifies the requested slots and identities. Apply creates two confirmed email/password accounts through the Auth Admin API and inserts their memberships in a single SQL transaction. An exact existing active two-member mapping with the same email, slot and display name is a successful no-op; passwords are never reset on reruns. Any other existing identity or membership is a conflict. If Auth succeeds partially before a failure, leave the existing accounts intact and have the owner inspect the incomplete provisioning privately. Recreate only a disposable failed target. Hosted reconciliation requires explicit owner approval. PIN enrollment and room recovery enrollment occur in the normal browser flow. Store the two members' recovery codes and the backend PIN pepper separately from the database archive. No password or recovery code is printed.

### Back up and authenticate

On a quiet conversation window, run the following command weekly and after important migrations. The prompts accept the archive passphrase and the existing room recovery code privately. A mode-0600 `--passphrase-file` or `--recovery-code-file` can supply either for a controlled unattended run. Store these secrets separately from the backup. The archive refuses to replace existing files. Choose a unique name per snapshot.

```bash
.venv/recovery/bin/python scripts/ops/backup-target.py \
  --config .private/target-source.json \
  --output backups/target-2026-12-23.backup
.venv/recovery/bin/python scripts/ops/restore-target.py backups/target-2026-12-23.backup
```

Backup uses a read-only repeatable-read PostgreSQL transaction and exports the durable application tables through `pg_dump` using the same snapshot. The private voice bucket is read through the authenticated Storage API. Every object is included with its path, source metadata, size and SHA-256 checksum. A missing committed object or orphan object fails the capture. A second read checks that the application rows and storage index have remained stable during the transfer; retry if the source changes. All complete durable table rows, including message IDs, sender IDs, receipt cursors and timestamps, are hashed. A room key check and one sample of each present message kind are decrypted in memory using the owner-supplied recovery code, including the encrypted voice bytes. Archive encryption uses scrypt and AES-256-GCM. The encrypted manifest includes schema migration versions and the two Auth UUID/email mappings. Supabase's generated Storage row timestamps and IDs are recorded as source metadata; restored application rows preserve their original IDs and timestamps exactly, while the Storage API regenerates internal object metadata.

The backup includes membership state, device revocation tombstones, PIN hashes, room, messages, receipts, key checks, voice reservations and budget. It excludes Auth passwords, sessions, refresh tokens, temporary PIN grants and throttling attempts, and live push subscriptions and jobs. The owner needs a separately protected copy of the current PIN pepper for restoring existing PIN access. VAPID keys, Edge worker configuration and the room recovery code also belong in separately protected owner-controlled recovery records. New Auth passwords are assigned during restore, and both members must sign in and enroll fresh devices and push subscriptions. Previously revoked device tombstones remain preserved. A backup does not create a new room or expose provider-readable message content.

### Verify on a fresh disposable target

Create a fresh **loopback** Supabase stack with exactly the same migration versions and no accounts, committed rows, or voice objects. Use the new stack's private API and DB credentials. Prepare a protected destination JSON containing the three connection fields above plus a `passwords` object mapping each archived member email to a new private password. The source UUID is preserved, which is required by message AAD. The restore tool refuses non-loopback destinations, nonempty application/Auth/voice state, or differing migration versions. It defaults to dry run. Restore writes require explicit `--apply` and the migrated application table owner role. The tool stages the database dump in temporary tables and restores the cyclic message/audio references in a single transaction with normal constraints active. The target must remain out of public use for the entire drill.

```bash
.venv/recovery/bin/python scripts/ops/restore-target.py backups/target-2026-12-23.backup \
  --config .private/target-restore.json
.venv/recovery/bin/python scripts/ops/restore-target.py backups/target-2026-12-23.backup \
  --config .private/target-restore.json --apply
```

The restore checks the archived hashes against the restored application rows, both Auth IDs, actual downloaded voice bytes and in-memory sample decryption. If any operation fails, discard the failed **disposable** instance and start again from a fresh migrated stack. Auth Admin and Storage operations are external to the SQL restore transaction, so a partially completed target cannot safely be retried in place. Use both restored accounts to sign in, enroll fresh devices, and privately verify historical text and playback with the original room key. Keep the most recent three validated backup archives within the owner's free local disk budget. Production recovery requires separately authorized provisioning of a replacement project, its schema and secrets, a fresh local restore drill, and a documented controlled import of the verified data. This tool intentionally accepts a local restoration destination only. Original service retirement, hosted data changes and actual recovery cutover remain owner-gated.

### Automated synthetic backup/restore test

This test resets **only** the isolated `message-grid-e2e` stack and refuses to proceed if it has unexpected accounts or Docker project/workdir labels. It uses actual Auth, PIN Edge Function, PostgreSQL and private Storage, generated disposable credentials, and synthetic encrypted text and WAV audio. Run after starting the isolated stack above. The test replaces the isolated E2E history. The interactive preview is separate.

```bash
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:/tmp/message-grid-postgres/root/usr/lib/postgresql/18/bin:$PATH"
export LD_LIBRARY_PATH="/tmp/message-grid-postgres/root/usr/lib/x86_64-linux-gnu"
export SUPABASE_TELEMETRY_DISABLED=true
.venv/recovery/bin/python tests/test_target_operations.py
npm run lint && npm run typecheck
```

### Free-tier pause and recovery

Before authorized hosted provisioning, confirm in the Supabase and Cloudflare billing dashboards that both projects use their free plans with no add-on or paid overage. Verify actual current quotas. Check database, Storage and egress usage periodically and retain the app's voice quota ceiling. If an inactive free Supabase project is paused, use the owner's project dashboard to resume it if the provider still offers that option. While unavailable, the app can retain its encrypted local outbox. After resumption, first confirm the same project/room, two member identities and private voice bucket, then verify sign-in, PIN unlock, history, queued-message reconciliation and voice playback on both devices. If the provider cannot resume the original project, recover from the last validated encrypted archive and separate secret backups using the replacement procedure above. Do not enable paid services or artificial keepalive traffic to bypass the free-tier lifecycle. The owner must verify the actual hosted plan and pause/resume behavior at Phase 5.
