# MESSAGE_GRID — Codex Modular Phase Runbook

This document defines the exact, single-task-at-a-time execution plan for Codex from the current `production-refactor` checkpoint onward.

## Strict Execution & Model Rules

1. **Allowed models only:** Use **GPT-6.2 Sol Low** or **GPT-6.2 Sol Medium** only — never use smaller/lower-tier models (e.g., mini/nano) and never delegate to lower-tier models.
   - **GPT-6.2 Sol Low:** Bounded, mechanical edits (lint/format fixes, wiring existing tests, CI config, log updates).
   - **GPT-6.2 Sol Medium:** Integration, E2E/security/accessibility testing, UI/layout fixes, backup/restore/provisioning scripts, and release verification.
2. **One module per turn — finish and stop:**
   - Complete **exactly one** `[ ]` module per run (unless the user explicitly names multiple).
   - Do **not** chain into the next module automatically.
   - Run every verification command listed in that module, fix any failures within that module's scope, mark its checkbox `[x]` here, record observed results in `IMPLEMENTATION_LOG.md` when applicable, and **return immediately** to the user with:
     - Module ID completed
     - Files changed
     - Exact commands run and observed pass/fail output
     - Next module ID ready to run
3. **Repository & authorization invariants (from `AGENTS.md`):**
   - Single fresh room, two approved members, zero recurring charges.
   - Keep all work **local** on `production-refactor`. **Never** push to GitHub, deploy to Render/Cloudflare/Supabase, create accounts, or modify production data without explicit owner authorization.
   - Never print `.env`, `MASTER_KEY`, recovery codes, tokens, or private data.

## Local Tooling Environment

When running commands in this workspace, use the pinned local tools already verified on disk:

```bash
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:$PATH"
export DENO_DIR="/tmp/message-grid-tools/deno-cache"
export PG_BIN="/tmp/message-grid-postgres/root/usr/lib/postgresql/18/bin"
export PG_LIB="/tmp/message-grid-postgres/root/usr/lib/x86_64-linux-gnu"
```

---

## Modular Task Queue

### Module M1 — Fix Lint Errors, Formatting & Native `core.test.sql` Gate
- **Model:** `GPT-6.2 Sol Low`
- **Goal:** Bring the existing codebase to a clean lint, format, typecheck, build, and full SQL policy baseline.
- **Tasks:**
  1. Remove unused `IconButton` import in `src/features/settings/SettingsView.tsx`.
  2. Resolve the two `react-hooks/exhaustive-deps` warnings in `src/features/chat/ChatView.tsx` cleanly without breaking scroll/read-receipt behavior.
  3. Run `npx prettier --write` on `src`, `tests/unit`, `tests/browser`, `vite.config.ts`, and `index.html`.
  4. Update `supabase/tests/run-native.sh` so `supabase/tests/core.test.sql` is also executed and checked for `not ok|Looks like`.
- **Verification (must all pass):**
  - `npm run lint`
  - `npm run format:check`
  - `npm run typecheck`
  - `npm run test`
  - `npm run build`
  - `PATH="$PG_BIN:$PATH" LD_LIBRARY_PATH="$PG_LIB" bash supabase/tests/run-native.sh`
- **Status:** `[x]` Complete — all six verification commands passed. See `IMPLEMENTATION_LOG.md`.

---

### Module M2 — Local Supabase Stack & Edge Function Wiring Smoke
- **Model:** `GPT-6.2 Sol Medium`
- **Goal:** Ensure the disposable local Supabase stack (`/tmp/message-grid-local-stack`) runs cleanly with all migrations and Edge Functions (`unlock`, `push-dispatch`) and passes Deno + SQL checks.
- **Tasks:**
  1. Verify or restart the local Supabase stack in `/tmp/message-grid-local-stack` using `supabase/config.toml`, `supabase/migrations/*.sql`, and `supabase/functions/`.
  2. Verify `unlock` and `push-dispatch` Edge Functions against local Supabase Auth/DB using synthetic test users (no real credentials).
  3. Document a repeatable local test-stack helper script if needed (keeping all state in `/tmp/`).
- **Verification (must all pass):**
  - `npm run typecheck:push`
  - `npm run test:push`
  - `npx deno test --node-modules-dir=manual --no-check --allow-env tests/push/dispatch.test.ts supabase/functions/unlock/handler.test.ts`
  - Local `supabase db reset --local` succeeds and Edge Function smoke passes.
- **Status:** `[x]` Complete — all four verification items passed. See `IMPLEMENTATION_LOG.md`.

---

### Module M3 — Full-App Playwright E2E: Auth, PIN Gate & Security (`SEC-01` to `SEC-08`)
- **Model:** `GPT-6.2 Sol Medium`
- **Goal:** Add and run Playwright E2E tests against the local Supabase stack covering authentication, PIN enrollment/unlock, key enrollment/recovery, and security gates `SEC-01` through `SEC-08`.
- **Tasks:**
  1. Add E2E test suite in `tests/browser/security-auth.spec.ts` using synthetic users A, B, and unauthorized user C.
  2. Verify: anonymous/locked/unauthorized/revoked denial (`SEC-01`, `SEC-02`), forged sender/room rejection (`SEC-03`), concurrent wrong-PIN throttling (`SEC-04`), lock/logout/revoke DOM & subscription cleanup (`SEC-05`), ciphertext-only storage & no plaintext in cache (`SEC-06`), XSS literal rendering & CSP (`SEC-07`), and wrong recovery key / tamper rejection (`SEC-08`).
- **Verification (must all pass):**
  - `npm run typecheck && npm run lint`
  - `CHROME_PATH=/opt/google/chrome/chrome npm run test:e2e`
- **Status:** `[x]` Complete — all eight local SEC scenarios and both verification commands passed. See `IMPLEMENTATION_LOG.md`.

---

### Module M4 — Full-App Playwright E2E: Multi-Device Sync, Outbox & Voice (`SYNC-01` to `SYNC-06`, `AUD-01` to `AUD-03`)
- **Model:** `GPT-6.2 Sol Medium`
- **Goal:** Verify multi-context realtime sync, offline outbox durability, pagination/receipts, and encrypted voice recording/playback.
- **Tasks:**
  1. Add E2E test suite in `tests/browser/sync-voice.spec.ts`.
  2. Verify: 4 simultaneous browser contexts (`SYNC-01`), idempotent retry (`SYNC-02`), offline catch-up (`SYNC-03`), 1,000+ synthetic history pagination without scroll jump (`SYNC-04`), canonical `seq` & monotonic receipts (`SYNC-05`), encrypted outbox across reload/lock (`SYNC-06`), and voice mic deny / record / cancel / upload / playback / quota (`AUD-01` to `AUD-03`).
- **Verification (must all pass):**
  - `npm run typecheck && npm run lint`
  - `CHROME_PATH=/opt/google/chrome/chrome npm run test:e2e`
- **Status:** `[x]` Complete — all nine local SYNC/AUD scenarios and both verification commands passed. See `IMPLEMENTATION_LOG.md` for real-device limits.

---

### Module M5 — Visual Screenshot Review, Bundle Budget & Accessibility (`UX-01` to `UX-04`)
- **Model:** `GPT-6.2 Sol Medium`
- **Goal:** Perform the PRD visual & accessibility audit and address bundle size if needed.
- **Tasks:**
  1. Capture synthetic Playwright screenshots in light and dark themes at `320×568`, `390×844`, `768×1024`, and `1440×900` across key states (sign-in, unlock, empty, populated with Tamil/Unicode/long URLs, recording, failed send, lock, settings).
  2. Run `@axe-core/playwright` checks, 200% zoom, and keyboard focus/restoration checks (`UX-01` to `UX-04`).
  3. Fix any clipping, contrast, overflow, or focus issues found; check `vite build` chunk size against the 250 KiB compressed target.
- **Verification (must all pass):**
  - `npm run lint && npm run format:check && npm run typecheck && npm run build`
  - `CHROME_PATH=/opt/google/chrome/chrome npm run test:e2e`
- **Status:** `[x]` Complete — all nine local UX cases, both verification commands and the 250 KiB compressed bundle budget passed. See `IMPLEMENTATION_LOG.md` for screenshots and real-device limits.

---

### Module M6 — Target Operations Scripts: Provisioning, Backup & Restore (`DATA-02`, `OPS-01`)
- **Model:** `GPT-6.2 Sol Medium`
- **Goal:** Build and test scripts for provisioning the two target members and backing up/restoring the new Supabase database + encrypted voice Storage bucket.
- **Tasks:**
  1. Create `scripts/provision-users.mjs` (or `.py`) for owner-run two-member setup with admin credentials (dry-run default, no hardcoded secrets).
  2. Create `scripts/backup-target.py` and `scripts/restore-target.py` to export/restore the target PostgreSQL database and encrypted `voice` Storage objects with checksums and count/decryption verification.
  3. Test backup + restore end-to-end against a disposable local PostgreSQL/Supabase instance with synthetic data.
- **Verification (must all pass):**
  - Automated synthetic backup/restore test passes with matching counts, IDs, timestamps, and sample decryption.
  - `npm run lint && npm run typecheck`
- **Status:** `[x]` Complete — synthetic provisioning, encrypted backup, fresh restore, count/ID/timestamp and sample decryption verification, restored PIN access, and both verification commands passed. See `IMPLEMENTATION_LOG.md`.

---

### Module M7 — CI Workflow & Implementation Log Sync
- **Model:** `GPT-6.2 Sol Low`
- **Goal:** Add automated CI checks and bring `IMPLEMENTATION_LOG.md` up to date with all Phase 1–3 evidence.
- **Tasks:**
  1. Create `.github/workflows/ci.yml` running `npm ci`, `lint`, `format:check`, `typecheck`, `test`, `typecheck:push`, `test:push`, `build`, `test:integration`, and `test:e2e` on synthetic fixtures only.
  2. Update `IMPLEMENTATION_LOG.md` with exact Phase 1–3 checkboxes, command outputs, bundle metrics, and remaining owner-gated items.
- **Verification (must all pass):**
  - `npm run lint && npm run format:check && npm run typecheck && npm run test && npm run build`
  - `git diff --check`
- **Status:** `[ ]` Pending — **STOP after completing M7 and report.**

---

### Module M8 — Owner-Authorized Provisioning, Real-Device Matrix & Cutover (Phase 5)
- **Model:** `GPT-6.2 Sol Medium`
- **Goal:** Execute production provisioning, real-device verification, and cutover **only after explicit owner approval**.
- **Preconditions (hard stop if missing):**
  - Explicit owner approval for Supabase Free project creation, Cloudflare Pages deployment, and production VAPID/Auth setup.
  - Modules `M1`–`M7` all marked `[x]`.
- **Tasks:**
  1. Guide owner through Free Supabase project + Cloudflare Pages setup (generated HTTPS origin, public signup disabled, exact CORS/redirect URLs, zero paid plans).
  2. Run `scripts/provision-users.*` for the two accounts and verify enrollment + background push on real Android Chrome and iPhone Safari / Home Screen web app, plus VoiceOver/TalkBack.
  3. Complete final backup/restore verification on production, update `IMPLEMENTATION_LOG.md`, and await explicit owner approval before any Git push or legacy retirement.
- **Status:** `[ ]` Pending — **STOP after completing M8 and report.**

---

## Prompt Snippet to Give Codex for Each Run

```text
Read AGENTS.md and docs/CODEX_PHASE_RUNBOOK.md.
Using ONLY the model specified for the next unchecked `[ ]` module in docs/CODEX_PHASE_RUNBOOK.md (never a smaller/mini model), execute ONLY that single module.
Run all verification commands listed in that module, fix any failures within its scope, mark that module `[x]` in docs/CODEX_PHASE_RUNBOOK.md, and STOP immediately to report results and wait for my next instruction.
```
