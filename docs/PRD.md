# MESSAGE_GRID — Private two-person messenger
## Product requirements, technical design, UX specification and Codex implementation plan

**Prepared:** 22 December 2026  
**Repository:** https://github.com/Krishna4311/Message_APP  
**Baseline reviewed:** `main`, visible HEAD `95fc0d8e1fdac47ccbd2d3712866cef40424888d`  
**Status:** Proposed implementation specification, not implemented or deployed.  
**Audience:** Owner and Codex working in the repository.  
**Constraint:** ₹0 recurring service charges; browser-only; exactly two people; multiple devices per person; one permanent conversation.

---

## 1. Executive decision

Transform MESSAGE_GRID from a multi-room, terminal-themed Flask experiment into a focused, private web messenger with the quality of a thoughtfully designed daily-use product. The core experience is **open website → unlock → converse**. Sending a message must feel immediate, and the application must recover correctly after unreliable mobile data, Wi-Fi changes, page refreshes and device changes.

**Selected direction:** a static React + TypeScript browser application, hosted on Cloudflare Pages Free, backed by one Supabase Free project for authentication, relational database, realtime subscriptions, private audio storage and small server functions. Standard Web Push handles discreet alerts. The existing Flask application remains available only as a protected migration reference; remove the previous backend from the live architecture after verification.

This choice reduces separately administered runtime services: two hosting/data platforms, no MQTT provider, no always-running Flask/Gunicorn service, no separate websocket broker, no separate media host, no SMS/email notification vendor, no analytics service. GitHub remains source control. If the owner wants to keep the existing Render account, a Render **static site** can replace Cloudflare Pages without changing the backend; do not run both as production.

Use browser-native capabilities for recording audio, notifications, storage, encryption primitives and network recovery. Do not build a native app, extension or desktop wrapper. Home-screen installation is optional; necessary for background push on supported iPhones/iPads, but the main chat operates in a normal browser tab.

### Non-negotiable requirements
- Exactly two pre-provisioned accounts, distinct identities, one fixed shared conversation, many browser/device sessions for each account.
- No open registration, invite links, room selection, contact discovery, disappearing messages, public rooms, room deletion, file sharing, images, videos, stickers or calls.
- Text (including Unicode/emoji and multiline) and recording/playback of voice messages only.
- Durable history, not just last 50 messages; no automatic expiry of accepted conversation data.
- Proper server-enforced membership and PIN unlock, plus protection against direct API access.
- No content in notifications, URL parameters, diagnostics, analytics, crash reports, or push payloads.
- Owner controls provider dashboards and encrypted backups. Both participants can read their own shared conversation in the app. No secret monitoring interface for another person; data ownership is transparent.
- No paid subscriptions, credit-card-dependent storage, paid domain, third-party telemetry or upgrades. Never enable automatic paid overage; stop writes safely at budget limits rather than deleting history.
- Connection type/location is irrelevant: HTTPS over normal internet, no LAN dependency, VPN, MQTT, fixed IP, or phone number required.
- Usability, correctness, maintainability and accessibility are release requirements, not polish to do later.

---

## 2. Repository audit — observed facts, not guesses

Public repository inspected through GitHub's visible file views: README, `app.py` (442 lines; last file revision `5b1a3ac`), `templates/chat.html` (908 lines; `baa8e0e`), `requirements.txt` (20 lines; `820c13b`). README documents deployment via Gunicorn/gevent. No separate migration or test directory was visible in the root. A local clone failed due to a TLS trust error, so this is static source review, not a running application audit. No production database, secret values, deployed URL, hosting settings, actual message counts or current runtime versions were inspected. Codex must establish those locally without printing secrets or message content.

| Priority | Evidence | Consequence / required correction |
|---|---|---|
| P0 | `get_history(room_id)` directly queries and decrypts rows then returns them, without checking session or membership. | Unauthorized disclosure risk. Immediately restrict existing deployment or make it private/offline until fixed, then test anonymous and non-member access. |
| P0 | `on_join(data)` calls Socket.IO join directly on client-supplied room ID. | Unauthorized live subscriptions possible. Replace with authenticated, authorized subscriptions. |
| P0 | `handle_send(data)` checks only session user ID; accepts room ID and sender from payload. | Cross-room sends/spoofing possible. Server derives sender from verified identity, fixed room only. |
| P0 | `SECRET_KEY` falls back to a public predictable value; `cors_allowed_origins="*"`. | Insecure configuration and cross-origin risk. Fail closed, rotate any exposed/weak session secrets, revoke sessions, exact origin restrictions. |
| P0 | Room PIN is stored as plaintext; public register/create/join endpoints. | Remove public signup and variable rooms, reset room PIN, use salted password-hash verification and durable attempt throttling. |
| P1 | README calls encryption end-to-end, but server holds MASTER_KEY, unwraps RoomKey and decrypts history, broadcasts plaintext. | Current scheme is encryption at rest, NOT E2EE. Correct documentation; preserve keys for migration. New browser-side encrypted content design described below. |
| P1 | DB row ID is not returned by history serializer; live events use UUID generated on each send; last 50 only. | No consistent reconciliation or complete pagination. Stable IDs, committed ordering and catch-up API. |
| P1 | Frontend clears input as soon as socket emits; cooldown silently drops messages; no ack/retry or reconnect catch-up. | Messages can look sent without being stored. Durable outbox, idempotent writes, truthful states. |
| P1 | `ghost_user` localStorage hides login before server validation; logout clears local state only; socket initialized before login; no explicit reconnect handling. | UI identity diverges from authenticated session; enforce real session lifecycle and revoke device access. |
| P1 | MQTT subscribes to wildcard room topics; receive callback is empty; client instantiated even without broker; startup only through direct script. | Unnecessary dependency and extra routing exposure. Remove paho-mqtt, broker configuration and topic publication entirely. |
| P1 | Two DB access styles (SQLAlchemy models plus direct psycopg2 for auth); import-time `create_all`; SQLite fallback; in-memory limiter. | Fragile schema/configuration and ephemeral state. Use migrations and one persistent source of truth, durable rate limits. |
| P1 | Raw exception strings returned by some routes; broad decrypt error placeholders. | Avoid exposing internal errors; record sanitized diagnostic codes and retain unreadable rows for recovery. |
| P1 | Owner delete endpoint removes messages, keys and room irreversibly. | Remove product-level room/whole-history destruction; separate deliberate maintenance only. |
| P2 | HTML monolith includes inline styles, inline JS/event handlers, external CDN Socket.IO and Google-hosted VT323; disabled pinch zoom. | Split components/styles, bundle dependencies/fonts locally, enable zoom and focus states, strict CSP. |
| P2 | Room sidebar and multiple modal flows, jargon such as “Transmit secure data” and “Join Frequency”, black/neon grid. | Direct single-chat path; clear language, quieter visual identity, no room administration. |
| P2 | `appendMessage` always scrolls to bottom; date groups come from backend UTC date despite local formatted time; global seen IDs. | Preserve reading position, merge by canonical IDs, group by local day, handle long histories. |

**Retain:** relational history, existing UTC timestamp intent, established two-person purpose, safe text-node rendering, password hashing concept, encryption-at-rest awareness and real-time interaction. Treat the legacy system as a data source; don't throw away the original message history or its encryption keys.

**Immediate containment, before UI work:** owner should confirm old endpoint fixes or suspend public access to old deployment until cutover. Do not test attacks against the live site or retrieve actual private messages in an agent transcript. Rotate any real exposed secrets after securing a backup and confirm whether prior sessions could have been affected. Never rotate/discard the only decryption master key without a recoverable copy.

---

## 3. Technology choices and free-tier operating envelope

| Layer | Selected tool | Why / constraints |
|---|---|---|
| Frontend | React, TypeScript strict, Vite | Component architecture, static output, typed contracts, easy tests; no SSR or framework hosting needed. |
| Styling | CSS Modules or scoped CSS + design tokens | Small, portable, no dependence on a component template aesthetic; native controls where appropriate. |
| Icons | lucide-react, locally bundled, consistent stroke | Accessible icon buttons with labels, no external icon CDN. |
| Font | Locally hosted Manrope or comparable OFL-licensed humanist sans; system fallback | One family, 400/500/600/700; load only required weights; include license. Use system emoji. |
| Hosting | Cloudflare Pages Free, generated pages.dev HTTPS origin | Static files, no sleeping application server, free generated URL, Git deploy. Avoid Pages Functions unless justified. |
| Identity | Supabase Auth email/password, only two admin-created users | Disable signup, anonymous sign-in and unnecessary OAuth; distinct credentials; multiple sessions supported. |
| Data | Supabase PostgreSQL, SQL migrations, generated TS DB types | Easy Table Editor/SQL Editor and CLI export; transactional durable messages; no separate ORM. |
| Realtime | Supabase Realtime Postgres Changes, RLS-protected | Only a handful of subscriptions; DB as source of truth. Realtime is a wake-up signal, not sole history transport. |
| Storage | Supabase Storage private voice bucket | Audio blobs separate from SQL tables; authenticated download; no public URL. |
| Server trust boundary | Supabase Edge Functions + carefully permissioned SQL RPC | PIN validation, device revocation, durable rate limits, send/finalize and generic push; no custom remote broker. |
| Client local | IndexedDB (small `idb` wrapper if necessary), Web Crypto, BroadcastChannel | Encrypted outbox, device key storage, multi-tab coordination; no private content in Web Storage. |
| Notifications | Service worker, Push API, Notifications API, VAPID and maintained Web Push package compatible with chosen Edge runtime | Standards-based free delivery; no notification SaaS. Confirm actual Chrome and Safari delivery in spike before release. |
| Audio | getUserMedia, MediaRecorder, HTMLAudioElement | Native browser recording/playback, no paid codec service. |
| Testing | Vitest, React Testing Library, Playwright, axe-core; Supabase local CLI + Docker when available | Unit, integration, SQL authorization and real multi-device E2E. |
| Quality | ESLint, Prettier, TypeScript, GitHub Actions within free allowance | Repeatable checks, pinned/locked dependencies; no required paid CI. |

### Why move from Render web service?
Free Render web services can sleep after 15 minutes without traffic and wake slowly; local files are not durable. Render's free Postgres expires after 30 days. Neither is a suitable permanent message store. Render static hosting remains a valid alternative if already convenient, but check bandwidth/billing and use exactly one production origin. [R2]

### Free plan facts and consequences
- Supabase Free currently advertises 500 MB database and 1 GB file storage, 5 GB egress plus a separate 5 GB cached egress allocation, up to two active free projects, and 500,000 Edge Function invocations per month. Do not add cached and uncached allowance as a guaranteed 10 GB download budget. Free projects can pause after a week of low activity; recover manually in dashboard if needed. [R3–R5]
- Cloudflare Pages' static requests are currently unmetered for request count and its free plan permits 500 builds/month. Do not add Workers billing or a paid domain. [R6]
- Realtime quotas, storage egress accounting, auth rate limits, build limits and service terms may change; check dashboards at provisioning. These are hobby-tier services, not an uptime SLA. A network connection alone cannot guarantee a live notification when a provider, device OS, browser, or permission is unavailable.
- At 24 kbps, a 60-second recording is about 180 KB before overhead; 1 GB can hold roughly 5,500 such minutes in theory, less with metadata/encoding/actual bitrates. At 64 kbps it is about 480 KB per minute. Audio is the dominant capacity risk. At 100 text messages/day and 1 KB stored overhead/message, budget about 36.5 MB/year before indexes and backups; measure actual DB size, not guessed capacity.
- Set voice quota warning at 70%, prominent maintenance notice at 85%, block new audio at 90% of available plan/storage budget. Keep text working as long as DB has capacity. Do not claim unlimited permanent storage. If limits reached, owner may export encrypted audio to offline storage and voluntarily migrate to another free store; no silent purging or paid upgrade. Archive browsing must be clearly labeled if not online.
- Use a no-payment-method account where supported, confirm free tier in dashboards, disable paid usage/auto-upgrade, document any limits. Do not implement fake traffic or scheduled keepalive to circumvent inactivity rules.
- Self-hosting on a spare machine is the fallback only if the owner already has a suitable device/network. Electricity, uptime, connectivity and remote access are not necessarily free. Not the default.

---

## 4. Product behavior and information architecture

### Routes and screen states
1. `/`: neutral app shell. If no authenticated session, display Sign in; if known signed-in session, display Unlock; after validation go straight to chat. Avoid flashing any conversation content while checking identity. No public landing page, dashboard or room listing.
2. `/chat`: fixed conversation, messages + composer. Locked sessions are redirected to Unlock without fetching protected content. Deep links or reload preserve intended destination but never bypass checks.
3. Settings: compact accessible dialog/drawer on top of chat (desktop) or full-height sheet/page on mobile. Sections: Account, Devices, Privacy & lock, Notifications, Appearance, Storage & backup, Help. Close returns to prior reading position.
4. First device enrollment: verified account sign-in, PIN creation/unlock, room recovery key import, notification opt-in later. Returning device: remembered session and PIN. Lost device: revoke it from authenticated settings or provider dashboard.

### Features and priorities
| Requirement | Priority / behavior |
|---|---|
| F01 Sign-in and unlock | P0: two provisioned accounts; per-user PIN, server gate, remembered browser session; manual Lock; lock on inactivity. |
| F02 Chat history | P0: latest 50 by default, older pages on scroll, no history cap, stable order, date separators and unread marker. |
| F03 Reliable send | P0: enter/send, optimistic pending, retry with same ID, persisted acknowledgement, error recovery, offline queued drafts protected. |
| F04 Multi-device sync | P0: at least two simultaneous devices per person and multiple tabs; catch-up on reconnect/visibility. Sender sees sent messages on own other browsers. |
| F05 Delivery/read | P0: per-person monotonic read and received cursors, explicit status, no fake “read”; optional hiding read receipts only if agreed as a shared product behavior. |
| F06 Discreet push | P0: generic notifications after committed message; per-device opt-in, no sender/preview; dedup, action opens unlock/chat. |
| F07 Voice message | P0: record, timer, stop, playback preview, cancel, send, retry, secure playback, duration and accessible controls. |
| F08 Preferences | P1: light/dark/system, lock now, notification mute, keyboard guide, local timezone, devices + revoke. |
| F09 Search | P1: client-side decrypted text search; paginate full history on demand, cancel/progress, no plaintext indexing on server. |
| F10 Reply | P1: reply to a particular text or voice row using encrypted reference/preview resolved on device; no server plaintext. |
| F11 Data export | P0: owner dashboard encrypted backup, participant in-app explicitly requested readable export with warning; restore test. |
| F12 Typing | P2: short-lived optional indicator using authenticated ephemeral signal, no stored events. Omit if it increases costs or security complexity. |
| F13 Presence | P2: optional “Active now” only if genuinely connected and opted in. Default avoid surveillance-like last seen tracking. |

Do not invent edit/delete semantics or implement them in v1. Preservation is a priority. If later requested, soft-delete or revision records must be synced and retention explained.

### Concrete user stories
- I unlock the chat on a phone and immediately see where we left off, no room choice.
- I write from mobile data; my partner receives on Wi-Fi and my laptop also shows the same message once, with correct ordering.
- I lose signal just after sending; the bubble says queued or sending, then reconciles exactly once after reconnecting without losing my text.
- I return after days away and can navigate back to the first imported message.
- My phone is locked and an alert says only “New message”. Tapping it reveals no content before unlock.
- I can listen to an audio recording from my partner, pause and seek, without other media features cluttering chat.
- I can revoke a lost browser while continuing to use another device. I can recover my history on a new browser using the recovery key.
- If a provider pauses, network goes down or storage fills, the interface tells me what went wrong and does not fabricate success.

---

## 5. Design system — original, quiet, human

**Design rationale:** retain the personal-space idea of MESSAGE_GRID, not its old terminal metaphor. Choose “quiet correspondence”: editorial warmth, soft surfaces, compact functional controls and deliberate typography. The conversation—not a hero, decorative badge or dashboard—is the main visual. Signature detail: a fine vertical ribbon between groups of days on desktop or unobtrusive centered date labels on mobile; omit the ribbon if it competes with messages. Use a simple original paired-line mark for the app icon, not a logo copied from another service. Do not mimic WhatsApp, Telegram, Signal or iMessage pixel-for-pixel.

### Design tokens (starting values; verify contrasts during implementation)
| Token | Light | Dark |
|---|---|---|
| canvas | #F5F3EE | #171B19 |
| surface | #FFFFFF | #222824 |
| text primary | #182922 | #F4F5F0 |
| text secondary | #53635C | #B6C4BA |
| accent / send button | #28634E | #82C9A5 |
| text on accent | #FFFFFF | #14251C |
| own bubble | #DCECE1 | #304D40 |
| other bubble | #FFFFFF | #282F2B |
| border | #D7DFD7 | #424E47 |
| danger text | #A12B35 | #FFABB0 |
| focus outline | #225B8D | #9BCBFF |

Do not use color alone for status. Verify all foreground/background pairs and component boundaries. Keep links underlined or otherwise unmistakable. Use a short token hierarchy: primitives → semantic tokens → components. Avoid gradients, glass panels, glow, multi-colored pills, unnecessarily large rounded cards, random typography changes, all-uppercase labels or animated backgrounds.

**Type:** self-host one consistent sans family; 16px message body, line height 1.5; 18–20px chat title; 24–28px authentication heading; 12–13px metadata with high contrast; 14px helper labels. Use 600 for hierarchy, 400 text. Limit readable line length (about 44–75 characters for long messages on desktop), preserve line breaks and word wrapping, including long URLs and emoji. Avoid `word-break: break-all` for normal words. User zoom must work.

**Spacing:** 4px base; 8, 12, 16, 20, 24, 32, 40px named rhythm. Standard row gaps 4–6px within same sender group, 12–16px when sender changes. Bubble padding 10–12px vertical, 14px horizontal. Radius 16–18px bubbles with one subtle side distinction; 12px controls; 20px settings sheet; use only subtle shadow for overlays. Minimum 44×44 CSS px interactive targets (prefer 48 on touch); usable spacing between adjacent controls.

### Layout
Desktop: centered full-height application, neutral canvas, one chat column max 900px; header/composer aligned with feed. No permanent sidebar. Header shows partner display name, simple connection state, Search, Settings and Lock buttons (overflow nonessential actions where needed). Feed takes remaining height with independent scroll. Desktop message bubbles max min(70%, 540px); mobile max 84% with 12–16px gutters. Keep sender grouping visually obvious using alignment and accessible labels. Time and receipts align at end of bubble or directly below; do not put decorative avatars on every line.

Mobile: use `100dvh` with fallback and `env(safe-area-inset-*)`; CSS grid rows auto/minmax(0,1fr)/auto or flex with min-height:0. Respect browser keyboard/visual viewport; no fixed body that traps zoom/scroll. Composer always reachable without covering last message. No horizontal scrolling at 320px. No disabled viewport scaling. Sticky header has a clear border; avoid opaque overlays covering text and focused controls.

```text
DESKTOP (wide)                       PHONE
┌──────────────────────────┐         ┌──────────────────┐
│ Partner       Search ⚙ 🔒│         │ Partner    ⚲ ⋯  │
│ Connected                 │         │ Connected        │
├──────────────────────────┤         ├──────────────────┤
│          Today            │         │      Today       │
│ Hi, how was your day?     │         │ Hi, how was...   │
│  10:02                    │         │ 10:02            │
│        Pretty good! 10:03 │         │  Pretty good! ✓  │
│        [▶ voice 0:24]     │         │  [▶ voice 0:24]  │
│       New messages ↓      │         │       ↓ New      │
├──────────────────────────┤         ├──────────────────┤
│ Mic  Write a message…  ➤  │         │ Mic Message… ➤  │
└──────────────────────────┘         └──────────────────┘
```

### Interaction specification
- Initial loading: lightweight shape placeholders matching actual layout; no fake messages. Empty: concise “Start the conversation” plus composer; no onboarding carousel.
- Composer: autosizing textarea 1–5 lines, label “Message”, send icon with accessible name, microphone button. Desktop Enter sends and Shift+Enter inserts newline; don't send while IME composition active. Mobile Enter inserts newline (clear explicit send). Disable empty/whitespace-only sends, preserve internal line breaks. Keep focus after send unless user's choice conflicts.
- Render pending bubble within 100ms. Show “Sending…”, “Queued offline”, “Sent”, “Delivered”, “Read”, “Couldn't send · Retry” only when corresponding real state exists. Don't silently discard drafts. A failed message offers retry and copy/restore text; cancellation only for uncommitted messages and must ask if outcome unknown.
- Arrival: when at bottom, stay at bottom (near-bottom threshold 80px); when reading older history, do not jump. Show “N new messages” / “Jump to latest”. Loading older rows preserves anchor offset. Unread divider resumes after last read message.
- Voice recording: tap mic → explicit permission → recording status, duration, cancel and stop → preview controls → Send. No auto-send on microphone release. Permit cancellation and retry; show unsupported/denied state with text messaging still usable.
- Settings: labeled controls, device list with own session clearly marked, per-device notification switch, Lock action visible, no hidden critical option. Confirmation for revoke; explain that copies already seen/exported cannot be erased.
- Search: in-chat search bar, counts with next/previous, loading progress for older records, empty state, Escape closes and restores scroll/focus. Highlight locally; no sending queries to a third party.
- Errors: inline context and action (“Couldn't connect. Reconnecting…”, “Your session expired. Sign in again.”, “Voice recording is unavailable in this browser.”); reserve global toast for cross-cutting info. No blocking JavaScript alerts.
- Dark mode follows system by default; user preference stored locally without private data. Test both independently.
- Motion: 120–180ms button/overlay transitions, 160–220ms message entry only if near bottom, no staggered animation during history rehydration. Respect reduced-motion setting; no auto-play sound or motion.

### Accessibility and usability standards
Use WCAG 2.2 AA as release goal, with automated checks plus manual testing. Normal text contrast at least 4.5:1, large text 3:1, meaningful non-text controls/focus 3:1 where applicable; 44×44 product target exceeds WCAG's ordinary 24×24 minimum target criterion (exceptions apply). Use semantic landmarks, buttons, form labels, headings, visible focus, meaningful disabled states, dialog focus trap and restoration, keyboard operability, native zoom, and reduced motion. Announce new messages politely without re-announcing all history; make error text programmatically associated. Screen reader audio controls report play/pause, duration and seek; no fake waveform if it doesn't represent data. A user who cannot hear a voice recording can still use text messaging; optionally allow sender to add a short text note later, no paid transcription API. Test VoiceOver and Android TalkBack manually. [R7–R10]

---

## 6. Functional architecture and trust boundaries

```text
  Browser A (phone + laptop)             Browser B (phone + laptop)
  React / PIN gate / encryption          React / PIN gate / encryption
  IndexedDB / service worker             IndexedDB / service worker
                  └──── HTTPS / WSS ─────┘
                          |
             Cloudflare Pages: static app only
                          |
              Supabase Auth (2 identities)
                          |
             Edge functions + typed SQL RPC
               |          |            |
          PostgreSQL    Realtime     Private voice bucket
          canonical      events      ciphertext objects
               |
           durable generic notification outbox
               |
           Edge Web Push sender → browser push providers
                               → service worker → "New message"
```

Static bundle has only public Supabase project URL, publishable key and public VAPID key. All privileged credentials and secret peppers/VAPID private key remain in server secrets. No master room content key on hosting service. Supabase project owner can inspect ciphertext, metadata, quota and account administration in dashboard. Readable messages are accessible by unlocking the browser with enrolled key; no dashboard plaintext requirement because that would defeat stronger privacy. This is a deliberate security/product tradeoff.

### Threat model and claims
Protect content against unauthorized visitors, another identity, stolen DB export, arbitrary direct REST requests, socket subscription bypass, message replay, accidental logging, casual access to locked browser, and lost server sessions. A random shared room recovery secret supports history on multiple devices. No server plaintext for new content, including audio. Do **not** claim Signal-grade E2EE, forward secrecy, protection against a malicious frontend update, compromised operating system, browser extensions, screenshots or a participant copying content. Server sees necessary timestamps, identifiers, size and push routing metadata. Shared symmetric room secret means either participant with the key could forge cryptographic ciphertext; authenticated server-derived sender is the product identity boundary. A compromised key exposes history protected by that key. Review this design before real use; do not improvise a custom ratchet or assert independent security audit.

### Authentication / PIN / device life cycle
1. Owner creates exactly two Supabase Auth accounts (admin dashboard or local admin script, confirmed real identifiers); turn off public signup, anonymous sign-in, manual linking, unwanted providers. Seed membership table with two fixed UUIDs. Do not allow clients to update membership. Do not trust email strings or user-editable JWT metadata.
2. First sign-in uses unique strong passwords (password manager allowed). Remember browser session via SDK-managed storage; browser JS tokens are readable by compromised same-origin script, so CSP/XSS prevention is critical. Never copy tokens into app-owned storage or logs. Auth flow supports paste/autofill and clear error. Sign-in is separate from PIN; PIN alone never creates access.
3. On first enrolled session establish per-person 6+ digit PIN; avoid birthdays/reused PINs. Hash server-side using maintained, tested password-hashing library (Argon2id preferred if runtime supports it; otherwise benchmark bcrypt within edge CPU limits, work factor >=10), independent random salts and separate server-only pepper if used. No plaintext PIN and no client-only “comparison”. Verify deployment/runtime compatibility. Enforce durable attempt counters per account and session plus IP where available, atomic reservation and bounded exponential backoff (5 failures → 5-minute wait; escalating maximum 30 minutes); avoid indefinite denial of service. PIN rows are in private schema, inaccessible to browser.
4. Verified PIN creates/renews an unlock grant bound to verified JWT `session_id` and user UUID, expiry 30 minutes idle / 12 hours absolute (configurable). New session starts locked even if another device is unlocked. Tabs sharing a browser SDK session share its server grant, but each page still begins masked until it validates unlock; do not call tabs separate devices. All message reads, writes, audio ops, receipt updates and subscriptions require active member + valid unrevoked session/grant. Renew throttled on actual interaction; never renew endlessly in background. Lock on explicit action, expiry and tab hide beyond 5 minutes; blur immediately during lock transition if returning from background; lock on refresh before rendering content. Refresh-token exchange must retain appropriate session grant only when session remains valid.
5. PIN change requires recent account re-authentication + old PIN (or explicit reset with account recovery), invalidates existing grants and forces re-unlock. Device list shows sessions, last meaningful activity and browser label, not IP tracking. Revocation denies data plane immediately through grant/device table even if access token not yet expired. Logout clears actual auth session (current device by default), local grant, open subscriptions and device notification binding; clear cached plaintext and browser-stored key on explicit “Forget this device”. Close/recheck other tabs via BroadcastChannel; validate server session on focus. Removing a browser session does not remove shared messages.
6. Backend enforces no third member, no room injection. Any direct REST, RPC, storage request or realtime subscription by anon, third account, locked session, revoked device or expired grant must fail or return no data. Test each path; UI masking is not authorization. Check auth session validity in private policy helper; use verified auth claims, fixed table and indexed lookups.

### Browser-side content encryption and recovery (v1)
- Generate 256-bit room secret once from `crypto.getRandomValues` in trusted browser, encode with version and checksum for human transfer (checksum detects mistakes, not authentication). Both users enroll in person through a protected key-entry flow, never through email/notification or server. Show key only after re-authentication; provide offline written/password-manager backup to each participant. No public link or automatic clipboard transmission. New device requires account + PIN + imported recovery key or explicit device pairing later.
- Use Web Crypto AES-256-GCM with separate HKDF-SHA-256 derived keys for text and audio (versioned domain labels); 96-bit cryptographically random unique IV per encryption; never reuse key/IV. Store envelope version, key version, IV and ciphertext including authentication tag. Authenticate immutable context (room identifier, canonical client UUID, sender UUID, payload kind, key version, format version) using deterministic serialization as additional authenticated data. Server sequence/time assigned later and not included in client AAD. Bind audio metadata/path to authenticated encrypted message; check on decrypt. No ad hoc ciphers or PIN-derived content key.
- Persist room CryptoKey as nonextractable IndexedDB key where supported, with original recovery secret held only in offline owner backups; test storing/reloading across browsers. Browser local storage is not a hardware vault. Protect first-time import and fingerprint verification; never send recovery secret to API. If secure storage unavailable, require key import each login; don't downgrade to plaintext. Treat short PIN as server access/UX lock, not strong local cryptographic protection.
- Encrypt in browser before send/upload; decrypt only while unlocked, memory only for text/audio. Local IndexedDB outbox/cache may store ciphertext only; service worker caches public shell only. Clear decrypted state, search index, blob URLs (revoke), composer plaintext and audio on lock. Offline outbox already encrypted survives refresh. Unsent plaintext draft may be encrypted at rest while unlocked; never silently lose draft. Lock disables sending and reading until server confirms unlock; no offline PIN bypass. If already unlocked when network drops, allowed to queue encrypted payload until grant timeout; after expiry must re-unlock online.
- Recovery key loss means ciphertext cannot be recovered by provider. Verify key by decrypting a known versioned authentication/check record; wrong key shows helpful error, never overwrite existing encryption state. Keep old keys for history; if key compromised, create new version via explicit coordinated maintenance, distribute new key securely, keep legacy keys for decrypting old records and explain old exposure persists. No automatic 24h key rotation benefit if all old keys exposed by shared master. Device revocation blocks future service access, not prior copies or a copied key.
- Browser encryption security gate: known-answer and tamper tests, randomized IV tests, envelope-version tests, cross-device import/decrypt tests, no plaintext in intercepted fake API/storage/push. If implementation cannot pass or crypto review finds unresolved flaw, mark release blocked, do not replace with invisible server decryption. This scheme uses standard primitives, but its application design needs security review and does not provide a formal audited messaging protocol.

---

## 7. Data design and synchronization contract

Use migrations under `supabase/migrations`, explicit foreign keys, constraints, UTC `timestamptz`, generated TS types; no import-time schema creation. Example conceptual schema (implement in SQL and test policies).

| Table | Key fields / rules |
|---|---|
| private.members | user_id UUID PK → auth.users, fixed slot A/B unique, active bool, display_name; exactly two seeded accounts, no client write. |
| private.devices | session_id UUID PK, user_id FK, friendly device label, created_at, last_active_at, revoked_at. Device scope is session not browser fingerprint. |
| private.pin_credentials | user_id PK, pin_hash, hash_version, changed_at; no client grants. |
| private.unlock_grants | session_id PK, user_id, unlocked_at, last_activity_at, expires_at, absolute_expiry; checked against device + verified session. |
| private.pin_attempts | scope hash/account/session, window_start, failed_count, next_allowed_at; transactional. |
| public.room | fixed UUID, next_seq bigint, created_at; one row via migration; no client insertion/deletion. |
| public.messages | id UUID PK (client generated), room_id FK fixed, seq bigint unique per room, sender_id FK, kind enum text/audio, ciphertext bytea/base64 bounded, iv, encryption_version, key_version, created_at UTC server, audio_id nullable; unique(room_id,seq); append-only. |
| public.audio_assets | id UUID PK, message_id UUID unique nullable during staging, owner_id, private object_path, ciphertext_size, state pending/ready, encrypted metadata, created_at; no public bucket, unique path. |
| public.receipts | room_id + user_id PK, received_seq, read_seq, updated_at; read_seq <= received_seq, both monotonic and <= committed max. |
| private.push_subscriptions | id, user_id, device session_id, endpoint + public keys, enabled, last_success/error, expiration; unique endpoint, never return other user's endpoints. |
| private.push_outbox | message_id + subscriber_id unique, attempt count, state, next_attempt_at, expiry, sanitized error. Generic alerts only. |

Index messages(room_id,seq DESC), grants(session_id,user_id), receipts(room_id,user_id), push_outbox(state,next_attempt_at), audio_assets(owner_id,state). Restrict exposed schemas and default grants; use RLS on all browser-accessible relations, deny by default. Store crypto key check/version metadata protected by same policies. Private tables available only to tightly scoped functions; if SQL SECURITY DEFINER is necessary set fixed search_path, qualify names, revoke PUBLIC execute, validate caller inside, return minimal data; never use a generic service-role pass-through. Do not let client change sender, timestamps, sequence, owner, room, receipt of another member, or asset path outside assigned reservation. Avoid dynamic SQL and parameter concatenation.

### API / RPC contracts
All authenticated calls use verified user/session, server-derived fixed room. PIN endpoints use authenticated but locked identities; other protected operations enforce unlock grant. Return structured errors `{code, message, retryAfter?}` with HTTP semantic status (401, 403, 409, 413, 429, 503), correlation ID where useful; no internal SQL/trace. Use strict runtime validation (Zod or small schemas), reject unknown dangerous fields, body size caps and strict enum/UUID checks.

- `POST /functions/v1/unlock`: {pin} → grant expiration; no actual content in response. `lock` / `renew` / `change-pin` scoped to own account/session.
- `send_message` RPC/edge: {id, kind, envelope, audioAssetId?} → canonical id, seq, sender_id, created_at. Server validates membership, derives sender, reserves next seq by transactional room-row lock, inserts message + push outbox records atomically; same ID + same sender/content retries return same canonical row without increment or duplicate alert. Conflicting same ID → 409. Reject malicious room/sender fields.
- `page_messages(beforeSeq?, limit=50)`: descending DB keyset page then ascending display; return hasMore/next cursor. Never OFFSET; cap at 100. `sync_after(afterSeq, limit=100)` returns increasing seq until complete. Use a serialized room counter committed in same transaction so seq reflects commit order; rollback doesn't leave cursor ambiguity.
- `ack_received(maxContiguousSeq)`, `mark_read(maxVisibleContiguousSeq)`: update only caller's cursor using greatest(old,new). Read not automatically on notification, hidden tab, lock screen or mere fetch. Validate bounds and monotonicity.
- `reserve_audio(id,size)`: reserve protected path and capacity. `send_audio` finalizes after upload existence/size check and creates message in transactional DB. `get_audio` uses JWT and RLS with active unlock; no unrestricted signed URLs. `cancel_audio` removes only own uncommitted reservation/asset after reconciliation.
- `register_push(subscription)`, `unsubscribe_push`, `list_devices`, `revoke_device`, `export`: scoped to own devices/authorized shared history. Never allow client to specify push recipients, URL to dispatch to unrelated endpoints or arbitrary notification body.
- `health`: minimal non-sensitive readiness; no database rows or credentials.

### Realtime/reconnect algorithm (must be implemented and tested)
1. Authenticate, unlock, ensure room key, attach exactly one subscription per active tab to message inserts and receipts changes. RLS checks member and valid grant. Wait for SUBSCRIBED; buffer events while fetching snapshot.
2. Fetch latest page in ascending order, remember highest committed sequence and older cursor. Merge by persistent UUID/seq; combine buffered events then run delta catch-up from last contiguous committed seq. If out-of-order/gap, request missing deltas before advancing contiguous cursor; older pagination independent of forward cursor.
3. Keep normalized map by id and sorted seq. Optimistic rows use same UUID; on matching ack/event replace provisional row, never append duplicate. Acknowledged history is canonical DB rows, not ephemeral websocket messages.
4. After network failure, websocket retry, window online, browser foreground, auth refresh or suspected gap, run catch-up. Backoff ~1,2,4,8,16,30 seconds with jitter; visible unlocked fallback HTTP polling at 10–15 seconds only if realtime degraded, stop when hidden/locked. Browser navigator.onLine is a hint, actual request failure defines connectivity. Reconnect subscription exactly once; cancel stale requests and unsubscribe on logout/lock to avoid leaks.
5. Encrypt and durably write outbox item to IndexedDB before claiming queued; send using same UUID on retries. If tab closes after commit but before ack, next attempt fetches canonical row. Do not retry permanent auth/validation conflicts indefinitely; surface explicit error. Queue audio with blob ciphertext and quota check. Preserve data when storage eviction/denied occurs by warning the user.
6. Multi-tab coordination: BroadcastChannel for local lock/auth/cache signals and outbox state, prefer single worker via Web Locks where supported or rely on idempotency; don't assume shared lock across devices. A logout or revoke immediately cancels subscriptions, queue processing and private UI. Avoid leaking content across BroadcastChannel.
7. Status semantics: queued = encrypted locally; sent = durable server row; delivered = other user's device acknowledges received; read = other user actually opens chat and sees contiguous rows. Aggregate per user across their devices; own other devices never mark partner-delivered. UI labels explain statuses when tapped.
8. Timestamps from server UTC, display via Intl.DateTimeFormat locale; group calendar dates using each user's local timezone, not UTC date string. Stable ordering by seq even equal timestamps and device clock drift.

### Retention, backup, restore
No auto deletion of committed text or voice. Supabase dashboard is operational data access, not plaintext reader. Weekly owner-run local backup or after important migrations: database export using supported CLI/pg_dump, private voice object manifest + ciphertext download, schema version, counts, SHA-256 checksums; encrypted backup archive stored on owner-controlled device separate from recovery secret. Auth account mapping documented; do not export unnecessary auth credentials or live push subscriptions. Supabase DB backup alone does not include storage objects. Restore to disposable local/staging environment, validate counts, IDs, timestamps, hashes, sample decryption (test data or private owner browser), then document instructions for controlled production restore. Maintain last 3 validated backups within owner's existing free disk budget. No public repository, cloud share or agent transcript of chat/export. Provide optional explicit readable conversation export only in unlocked browser, warn plaintext file is sensitive; never do automatically.

---

## 8. Voice and notification implementation

### Audio
- HTTPS and user gesture for microphone; request only when record pressed. Use `MediaRecorder.isTypeSupported` feature detection: prefer Opus/WebM where both supported targets can decode, then supported MP4/AAC; allow negotiated browser output. Test actual cross-playback Android Chrome, desktop Chrome/Firefox and iPhone Safari; do not assume extension implies codec support. If a chosen format fails cross-device, select common supported format or add locally bundled, reviewed converter only if absolutely needed; target browser feature detection and clear compatibility error. No third-party transcoding service.
- 120-second default max, 2 MiB ciphertext object max (adjust tested based on actual output). Prefer mono and modest bitrate where browser honors settings; cap actual bytes regardless. Block other file selection/drop input; only browser-recorded voice UX. Server can validate size, kind, assigned path and envelope but cannot inspect encrypted codec or distinguish disguised bytes; client accepts only allowlisted decrypted audio MIME/container and never executes file contents. Store encrypted bytes as application/octet-stream; content-type metadata encrypted.
- Record in memory, stop microphone tracks on stop/cancel/lock/unmount/error. Preview using Blob URL, revoke when done; no autoplay. Encrypt once before durable upload, use reservation UUID and idempotent path; partial upload retry must not overwrite a ready asset. Verify object presence/size before committing message. Clean only abandoned pending assets older than 24h after confirming no committed message references. Never delete accepted voice automatically.
- Download private encrypted object with authorized JWT, decrypt on device, check envelope/size, create playback blob; lazy fetch on play. Only one active audio playback, preserve seek, show loading/failure/retry, elapsed/total. Scrubbing keyboard-accessible. A decorative static waveform is not required; if waveform exists use measured data, otherwise simple progress slider. Preserve text chat on permission denial and audio failures.

### Web push
- Register service worker on production HTTPS same origin. Ask permission only from a contextual “Enable notifications” button after unlock. If denied or unsupported, explain how OS/browser settings can change; in-app unread status works without it. No permission prompt on initial page.
- Generate VAPID key pair once using maintained Web Push tooling; private key server-only, public key provided to browser. Use standard PushManager.subscribe with applicationServerKey, encrypted Web Push payload containing only generic event type/opaque dedup ID; push service provides transport, not content. Store endpoints/keys privately and validate endpoint is HTTPS and recognized browser push service, reject private/local/reserved IPs or unexpected hosts; disable redirects for dispatch or revalidate every redirect; do not implement arbitrary outbound URL fetch (SSRF).
- On committed messages, outbox contains other member's enabled subscriptions only (not sender's devices), unique per message/device, claimed atomically. Edge dispatcher via supported DB webhook or explicit post-commit call plus durable retry mechanism; use same project scheduler/Cron if available on verified Free plan, bounded periodic batches e.g. every 5 minutes for pending failures (8,640 invocations/30 days if every 5 min), no keepalive scheme. Validate server-to-server auth for scheduled jobs, avoid making private endpoint publicly executable. Use maintained Deno-compatible Web Push library; spike real delivery and CPU/runtime compatibility; no custom Web Push cryptography. Retry transient 429/5xx with exponential backoff and TTL (e.g. 24h), remove 404/410 subscriptions, never fail message commit because push failed. Browser delivery best-effort, no false receipt status. Collapse multiple alerts safely if possible; dedup notification tag per conversation/device. Avoid emitting to foreground unlocked chat if reliable presence known, otherwise tolerate generic alert rather than skipping actual notification.
- Notification title “MESSAGE_GRID” or neutral user-selected app name; body exactly “New message” (or generic plural), neutral icon. No name, message, voice duration, read status, URL containing message text, preview, attachment or plaintext logs. Notification click focuses existing app or opens fixed /chat, goes through lock gate. Logout/forget/revoke disables subscription server-side; Lock alone may keep generic alerts enabled. Service worker never fetches private message content in background.
- Chromium Android/desktop and Firefox supported devices: test regular browser with permission; OS/browser may restrict background delivery when closed or battery saver enabled. iOS/iPadOS 16.4+ web push requires home-screen web app, even though ordinary Safari tab can chat; installation is web technology, not native app store. Safari/macOS support varies by supported system. Do not guarantee push while browser force-quit, offline, OS notification disabled or no permission. [R11–R12]
- PWA manifest with neutral icons 192/512 and maskable, name, display standalone, start URL '/', theme colors. Optional install instructions, never mandatory except iOS push. Service worker versioned public static caches only; no authenticated API/DB/audio/ciphertext in HTTP caches. Offline shell displays “Offline — connect to unlock” if locked. Controlled update prompt “Update available” when safe, preserve outbox and never force reload while recording/sending. Supabase project origin and app origin are separate; configure exact origins, avoid caching cross-origin private requests.

---

## 9. Repository and engineering specification

Suggested structure; adapt only with clear ADR if baseline differs. Do not keep two active implementations of core services.

```text
Message_APP/
  AGENTS.md                  concise repository policy for Codex
  README.md                  purpose, setup, free limits, run/test/deploy
  docs/
    PRD.md                   this specification
    architecture.md          flow + trust boundary + schema
    decisions/               short ADRs with context, decision, consequence
    operations.md            provisioning, backups, restore, incidents
    migration.md             verified counts and rollback criteria (no content)
    security.md              threat model, key handling, claims/limitations
  src/
    app/                     routes, app shell, providers, startup
    features/
      auth/                  sign in, unlock, auth session / gate
      chat/                  feed, composer, message types, sync hooks
      voice/                 recorder and player state machines
      notifications/         permission, subscription, setup
      settings/              themes, device management, export
    components/              accessible primitives, dialogs, icons
    lib/
      supabase/              SDK client, generated DB types, queries
      crypto/                versioned envelope, key import, test vectors
      storage/               IndexedDB encrypted outbox/cache
      sync/                  normalized reducer, cursors, retry
      validation/            runtime schemas
      errors/                safe codes and logging
    styles/                  tokens.css, base.css, responsive/shared
    types/                   shared domain contracts, no duplicate DB types
  public/                    local icons, font licenses, manifest
  service-worker/            public shell and generic notification handlers
  supabase/
    config.toml              local configuration
    migrations/              ordered SQL, grants, RLS, indexes, functions
    functions/
      unlock/ renew/ lock/   verified auth and PIN gate
      push-dispatch/         private worker endpoint
      devices/               own sessions and revocation
      _shared/               auth, validation, safe errors, CORS
  scripts/
    provision-users.*        owner-run with admin credentials
    migrate-legacy.py        local private import tool, dry-run default
    backup.* / restore.*     portable ciphertext + object exports
  tests/
    unit/ integration/ e2e/ sql/ fixtures/
  .github/workflows/ci.yml
  .env.example               placeholders only, no values
  package.json
  package-lock.json
  tsconfig.json
  vite.config.ts
```

### Code conventions
- Small domain-focused modules; UI components render and dispatch, business state transitions live in typed reducers/hooks/services. API access in adapter, crypto in isolated reviewed module, no inline secrets or random database calls inside presentation components.
- TypeScript strict; avoid `any`, unsafe assertions, non-null assertions hiding errors. Use discriminated unions for message/connection/recording states. Runtime validation at every untrusted boundary; static types alone are not security.
- Single source of truth: DB committed history, normalized client store derived state; no syncing duplicated React state through unnecessary effects. Choose simple React reducer/context + query adapter; use extra state/query library only if justified. Avoid broad global stores and unnecessary microservices.
- Names describe domain intent; use consistent camelCase in TS and snake_case SQL; consistent file naming; no leftover “ghost”, “secure channel” or old room jargon in user-facing UI. Clean dead code after migration. Small PRs by feature; keep one purpose per function where practical; avoid abstract frameworks and premature generalization.
- Comment **why**, assumptions, invariants, security contract and tricky race conditions. JSDoc for exported non-obvious functions, parameters, errors and invariants; SQL comments for policies, locks, constraints. Don't comment every obvious assignment, use readable names. Remove misleading/stale comments. Capture TODO with issue or explicit known limitation.
- Examples of valuable comments: “Cursor advances only after contiguous committed sequence; events can be replayed” and “PIN grants bind to auth session, not user-wide state; another device remains locked.” Explain crypto version compatibility, why retry uses same UUID, and why no private service worker cache.
- Do not use external CDN scripts/fonts, render message with innerHTML, eval, dangerous HTML, arbitrary link previews or content parsing that creates active embeds. Render text safely via React; links only HTTP(S), noreferrer/noopener, no remote preview fetch, optionally warning external destination. No inline untrusted SVG, audio only.
- Exact CORS allowlist of production origin + local dev origin separate; no wildcard on authenticated edge endpoints. Strong CSP (default self; script self; style self or reviewed minimum; connect fixed Supabase HTTPS/WSS; media self/blob; object none; base-uri none; frame-ancestors none; form-action self), no unsafe-eval/inline scripts. Test Vite production CSP and necessary auth connections. Referrer-Policy no-referrer, X-Content-Type-Options nosniff, Permissions-Policy microphone=self, camera/geolocation disabled; HTTPS/HSTS as supported. No credentials in URLs.
- Public project key may be bundled; service role, PIN pepper, VAPID private key and legacy MASTER_KEY never frontend. Separate local/staging/prod secrets, least privileges, .gitignore and secret scanning. Do not print `.env`, real tokens, real key material, private text, raw voice, or push endpoint in agent summaries. Sanitize errors and logs, use request correlation IDs and aggregate counters only.
- Lockfile commits; compatible stable releases verified at implementation, pin server/runtime tool versions, reproducible `npm ci`; review dependency/license changes and advisories (`npm audit`, Dependabot if free); avoid automatic breaking upgrades. No generated artifacts, local DB dumps or user data tracked. No package chosen for trend alone.
- Database migrations additive first; reversible where possible; risky data transformations backup and tested rollback. No destructive `db reset` against production. Local fixtures synthetic only. Dev and prod are separate; staging uses local Supabase or second free project intentionally.
- Work toward operational simplicity: no analytics trackers, build flags only for phased capability rollout, simple typed configuration schema with fail-fast required fields. Minimal metrics: counts of queued/reconciled/failed writes, notification failures, storage quota, sanitized latency; no third-party observability needed.

### AGENTS.md content to create (short durable project policy)
1. Purpose: exactly two members, single browser conversation, zero paid services, preserve all authorized history.
2. Before modifying a subsystem read relevant architecture/security/operations docs and applicable AGENTS files; inspect current branch/diff. Existing user changes must not be overwritten.
3. Use approved PRD decisions unless a tested blocker requires a documented alternative; no architecture sprawl, no invented production result.
4. Implement in small phases with synthetic fixtures; run lint, types, tests, build and relevant browser checks. Fix regressions; record exact evidence and unresolved gaps.
5. No production writes, deploys, paid plans, migrations, account creation or secret rotation without explicit owner approval. Local disposable tests authorized. No real private data in fixtures/logs/screenshots. No commit/push unless requested.
6. Update docs and ADRs when behavior changes; keep comments meaningful. Never claim production/security signoff if real-device/authorization/key recovery tests are incomplete.

---

## 10. Migration / refactor sequence

### Phase 0 — Protect existing system and establish baseline
- Create feature branch from owner's actual checked-out HEAD, inspect `git status`, existing changes and file manifests. Record current SHA, actual deployment config, database engine/provider (without secret values), dependencies, schema/constraints and message counts locally.
- Block unauthenticated history and socket joins, sender spoofing and public signup on legacy system immediately or temporarily restrict service access. Confirm no old public bypass remains before migration. Preserve old DB and all Fernet master/room keys in separate encrypted backup. Capture recovery instructions and evidence locally. If secrets were exposed, assess and rotate session/MQTT keys; don't destroy legacy decryption keys.
- Create synthetic fixtures for old data format, repeated sends, room membership, historical UTC times. Read all source; do not assume current workspace equals reviewed public HEAD. Record delta if changed.
- Prototype three risk gates locally/test project: Supabase session_id + RLS + PIN authorization; browser key import/decryption on target browsers; generic Web Push runtime compatibility. If any fail, stop that path, document concrete failure and resolve without adding paid service.

### Phase 1 — Data/identity foundation
- Provision one Free Supabase project only after owner authorizes; configure two private identities and fixed room; disable public signup. Write migrations, RLS and device/lock policies with tests. Add API contract and typed generated schema.
- Implement durable seq/idempotency and receipt transaction; test concurrency and direct API abuse. Build backup/restore using synthetic data first. Establish capacity metrics and private bucket policies.

### Phase 2 — Core frontend and reliable sync
- Scaffold React/Vite TypeScript and CSS tokens; split UI by domain. Capture wireframes first; implement Sign in, Unlock, chat shell/Settings and real states. Remove multi-room UI from new application.
- Add encryption and enrollment, idempotent outbox and pagination; real-time subscribe, delta recovery, status and scroll behavior. Run two-user/four-device E2E with two networks simulated and actual phones later. Test old message dates and long history.
- Require functional/reliability gate before optional UI extras; complete a11y and screenshot review continuously.

### Phase 3 — Voice, push and quality of life
- Implement encrypted private audio staging/finalization, quota protection, cross-browser playback.
- Add service worker / manifest, discreet notification opt-in, outbox retry, duplicate prevention, revocation, support checks. Test real device background behavior; do not ship fake notification claims.
- Settings, search, read receipts, reply if time; eliminate visual clutter. All priority zero features required before cutover.

### Phase 4 — Private history migration
- Identify **only** the intended shared legacy room with owner approval; verify participant mapping by old user ID/username and flag ambiguous sender values (old sender could be spoofed). Do not silently migrate unrelated rooms or assign unknown messages to a participant.
- Use read-only DB dump from old provider. Offline owner-controlled migration tool uses original MASTER_KEY to decrypt each RoomKey, and the matching key_id to decrypt each message. Preserve original ID, sender mapping, UTC timestamp and stable old chronological order; retain legacy provenance mapping in private import table. Verify legacy decrypted inner timestamps/IDs and DB timestamp discrepancies; use DB timestamp canonical, record discrepancies, don't invent content. Use browser-key-compatible envelope encryption locally (owner provides room secret privately; tool has no network in decryption step if possible), no plaintext disk exports or agent logs. Encrypt accidental temp files or avoid them; clear ephemeral memory/files appropriately. Do not ship legacy key to new hosting.
- Stable deterministic UUID for legacy IDs (namespace per source), order by legacy row ID with original server dates. Migration-specific privileged import script inserts historical timestamps and sequences, no push outbox for import. Idempotent upsert by legacy ID, never overwrite existing conflicting rows. Dry run emits count, valid/decrypt-failed, ambiguous rows and checksum, never content.
- Compare source count, exported count, target count, first/last date, ordering, unique identifiers, per-sender counts and encrypted payload integrity. Verify sample decryption privately on both users' browsers. Preserve unreadable/ambiguous source rows in encrypted legacy backup and require owner decision; no dropping them silently. If existing history not recoverable without old key, explicitly report, do not manufacture data.
- Freeze old writes or read-only window, take final delta, repeat reconciliation, verify migration and restore drill before switching URL. If deployment fails, keep protected read-only old backup and restore new environment or authorized rollback. Never reconnect insecure legacy endpoint. No dual writable stores.

### Phase 5 — Release, retirement and handoff
- Deploy static build to selected free host after owner approval; set Supabase exact redirects/origins, configure production VAPID and service worker, test HTTPS and real mobile networks. Separate test and production origins. Publish only synthetic screenshot in documentation.
- Verify all P0 acceptance tests and manual matrix, backup and restore; confirm no invoices/paid plan. Establish owner runbook for free-tier pause, quota and lost device.
- Remove MQTT/paho, gevent/greenlet, Flask-SocketIO, old Gunicorn Procfile, duplicated psycopg2/SQLAlchemy runtime, old CDN scripts and deprecated env vars from active deployment only after cutover. Keep legacy migration tooling isolated (Python cryptography, DB driver only as needed); don't erase migration reference or data. Rotate/revoke obsolete broker credentials and shut old public app down after explicit approval. Do not delete old database until verified recovery and owner approves.

---

## 11. Quality gates and acceptance tests

### Mandatory automated checks
Provide scripts in package.json: `dev`, `build`, `preview`, `lint`, `format:check`, `typecheck`, `test`, `test:integration`, `test:e2e`. Run `npm ci`, lint, TypeScript noEmit, Vitest, DB migration/reset only in disposable local environment, SQL RLS tests and Playwright. CI fail on lint/type/test/build failure. Use synthetic two-user fixtures and third unauthorized identity, don't depend on paid platform or production secrets. Report skipped tests with reason, not “all pass” unless they ran. Use meaningful branch coverage for auth/sync/crypto; do not substitute a vanity coverage % for behavior. At minimum test every failure transition and authorization path.

| ID | Scenario | Required observable result |
|---|---|---|
| SEC-01 | Anonymous GET/RPC/storage/realtime | No conversation rows, voice or live content; unauthorized result. |
| SEC-02 | Valid third user, locked user, expired/revoked session | Denied on every data path, not only UI, including existing subscriptions and new audio requests. |
| SEC-03 | Forged sender/room id, direct insert, invalid sequence | Rejected or server-derived safe fields; never grants membership. |
| SEC-04 | Wrong PIN attempts concurrently, reload, new tab | Durable throttling; no PIN bypass or user-wide unlock. Other authorized session remains independent. |
| SEC-05 | Lock/logout/revoke while feed visible or push opened | Immediate mask, no decrypted content in DOM, no continued data access, subscription cleanup, no token leaks. |
| SEC-06 | Inspect DB, storage payload, fake push, logs, cache and bundle | Ciphertext content only; generic push, no private keys, no plaintext logs/cache; public keys alone cannot read. |
| SEC-07 | XSS strings, links, invalid payloads, unauthorized origins | Display literal text; CSP/validation rejects execution/unsafe URL, no unauthorized request success. |
| SEC-08 | Wrong key, tampered IV/ciphertext/AAD, mismatched metadata | Fail safely, do not show corrupted message as valid or overwrite keys; accurate recovery info. |
| SYNC-01 | A phone, A laptop, B phone, B laptop simultaneously | One canonical row per message across all; sender identity consistent. |
| SYNC-02 | Server commit then lost response; duplicate event; restart browser | Retry same UUID returns same seq, one message and push job per subscriber. |
| SYNC-03 | Disconnect, network change, missed events >50 messages | Catch-up fetches all deltas and cursor advances safely; no duplicates/lost rows. |
| SYNC-04 | 1,000+ synthetic historical messages, load older, concurrent arrival | Reach first row; no jump while reading; correct unread marker and pagination. |
| SYNC-05 | Parallel sends, skewed clocks, receipt out-of-order | Canonical seq order and monotonic cursors; status accurate, local day grouping correct. |
| SYNC-06 | Outbox reload/lock, failure and network timeout | Encrypted queue retained; retry only eligible; no false sent state; draft available or clear warning. |
| AUD-01 | Microphone deny / unsupported browser | Clear fallback, text remains usable. |
| AUD-02 | Record, cancel, stop, preview, send across browser types | Tracks stop, no public object, correct playback/time/seek; cancel leaves no committed message. |
| AUD-03 | Oversize, near quota, upload interrupted, finalize retry | Quota and size enforced, no duplicate or broken committed object, pending cleanup only. |
| PUSH-01 | New committed message with recipient browser background | Generic alert on eligible recipient devices, no sender preview; tapping locked app requires unlock. |
| PUSH-02 | Repeated send, failed provider, stale endpoint, disabled permission | Dedup where possible, retry bounded, retire stale endpoint, chat remains reliable independent of push. |
| UX-01 | First-time and returning user | New device can enroll; returning enrolled device unlocks then chat, no mandatory navigation. |
| UX-02 | 320, 375, 390, 768, 1024, 1440 px; zoom 200%; mobile keyboard | No clipped controls, overlap or horizontal scroll; usable composer, date separators correct. |
| UX-03 | Keyboard/SR, light/dark, reduced motion | All controls named, focus visible/restored, no critical axe findings, motion respects setting. |
| UX-04 | Empty, slow, offline, server error, expired grant, quota warning | Specific actionable copy; no fake content, no silent loss, eventual recovery. |
| DATA-01 | Import synthetic legacy data twice; corrupt old key | Counts and IDs match; no duplicate; corrupt row flagged, preserved not silently dropped. |
| DATA-02 | Backup/restore fresh instance; lost device and fresh enrollment | Both users access same intact history with correct keys; no data in public store, old device denied. |
| OPS-01 | Free plan verification, pause/restore runbook | No paid service, quota visible, owner knows availability limitations and recovery; no keepalive bypass. |

### Real-device manual matrix (not replaceable by emulation)
- Android Chrome current stable on phone (Wi-Fi and mobile data, notification foreground/background, permission deny, mic).
- iPhone Safari ordinary tab for chat and home-screen web app for push on supported iOS (keyboard, safe area, sleep/lock, recording, notification tap).
- Desktop Chromium, Firefox; Safari/macOS if used; test at least two actual devices per person including 4 simultaneous sessions.
- Screen reader: VoiceOver + TalkBack for login, unlock, composer, message read, audio player and dialogs. Desktop keyboard-only. Browser zoom and accessibility text scaling.
- Network: throttle slow mobile with DevTools, disconnect/reconnect, switch Wi-Fi→mobile data, browser background/resume; no assumption that PWA background sync universally works. Push and microphone real-device tests must be marked pending until performed.

### Visual review procedure
Before feature code: create light/dark tokens + compact desktop/mobile design plan. After UI: use Playwright screenshots of synthetic conversation at 390×844, 320×568, 768×1024 and 1440×900; inspect full-size screenshots, including composer with keyboard simulation, history, failed send, empty, recording, lock and settings. Fix clipping, overflow, contrast, focus, misalignment and inconsistent spacing. Compare message bubble density, no unused sidebar, scroll restoration, no repeated headers. Test with long names, URLs, emoji, Tamil/Unicode, 1,000 message fixtures. Screenshots use mock content only. If browser test unavailable, state it, do not claim visible QA.

### Performance targets (active Free services, not guaranteed SLAs)
- Public shell initial bundle target <= 250 KiB compressed JS+CSS excluding font; measure production build, avoid adding heavy icon/font/media dependencies. Lazy load optional features, no eager audio downloads.
- Good Core Web Vitals targets: LCP <=2.5s, INP <=200ms, CLS <=0.1 at p75 (mobile/desktop separately). Use local Lighthouse and real samples; two-user site may not have field dataset. [R10]
- Local pending feedback <=100ms; goal active-network send commit <=1s median, <=2s p95 on stable normal 4G/Wi-Fi, measured with 30 synthetic sends. Realtime receive target <=2s p95 after commit in active live sessions. Push timing best effort; measure rather than promise. No arbitrary sleep/hardcoded delays in tests; use observable conditions with bounded timeouts.
- Page latest 50 initially, 50 older per fetch; virtualize only if profiling shows performance issue (and verify screen reader/scroll anchoring); bounded memory for cache/search, no infinite event handler growth. Load 1,000+ history smoothly and record actual results.
- No layout shifts from timestamps or late fonts, measure main-thread blocking, use responsive CSS rather than rendering separate hidden complex trees.

---

## 12. References distilled into project-specific rules

These are public reference materials reviewed during preparation, not mandatory installs. Codex should implement the concrete rules in this PRD without needing to read those sources for general guidance. Current SDK signatures, dependency versions, deployment limits and actual browser capability must still be verified at execution against installed types/tests and provider configuration; do not invent APIs. The sources below provide traceability rather than replacing the specification.

### Design principles applied
- **Anthropic frontend-design skill [R7]:** deliberate visual concept grounded in use, restrained coherent palette/type/layout, design plan before implementation, avoid generic generated patterns. Here the design's subject is a private daily conversation, not a website landing page. Use real chat states and distinctive restraint; visual novelty must not compromise discoverability.
- **Nielsen Norman Group [R8]:** state feedback (queue/sent/receipts), everyday language (chat rather than “transmit”), user control (cancel/retry/lock), consistency (same button behavior), prevention (validate, preserve drafts), recognition (labeled controls), efficiency (keyboard, one room), minimalism (no extra panels), recovery (actionable errors), help (short settings guidance).
- **WCAG [R9]:** keyboard, focus, sufficient contrast, labels, live updates, zoom/reflow, accessible interactions. Measure and manually test, don't simply claim compliance.
- **Google Material Design 3 [R22]:** map design tokens to consistent components and document interaction/accessibility expectations; favor familiar controls, generous touch targets, clear focus and a button/menu alternative to swipe or drag. Use the principles, not a copied Material theme or mandatory component library. Popular messenger conventions such as aligned bubbles, a persistent composer, local date separators, reply context and discoverable actions are functional patterns; this project uses its own typography, colors, shapes and layout.
- **Google web.dev [R10]:** prioritize real loading, responsiveness and stability; budget asset sizes, avoid layout jumps and unnecessary rendering. Browser-first progressive enhancement (chat works if notifications or audio do not).
- **OpenAI Codex guidance [R17]:** durable short AGENTS.md, scoped plans and goals, concrete tests, observed evidence, phase boundaries, document decisions rather than bloating every prompt. Agent must read local context, preserve existing work, make small verifiable edits, and avoid acting on production without owner authorization.
- **OWASP [R13–R15]:** session and authorization enforcement for every data path, secure transport, validate origins, fail closed, consistent request validation, no secret logging, durable throttling and least privilege. Encrypt at rest vs end-to-end distinction; no misleading security badges.
- **MDN/WebKit [R11,R12,R16]:** use feature detection and secure contexts, service workers for push, permission on user action, graceful browser differences, native audio/crypto primitives; no expectation of native-app background guarantees.

### Reference index
R1. Current public project source and README: https://github.com/Krishna4311/Message_APP (main reviewed, snapshots identified in §2).  
R2. Render free limitations: https://render.com/docs/free  
R3. Supabase pricing/free quota: https://supabase.com/pricing  
R4. Supabase free Postgres/inactivity: https://supabase.com/kb/faqs/platform/free-postgres-for-side-projects  
R5. Edge Function pricing: https://supabase.com/docs/guides/functions/pricing  
R6. Cloudflare Pages pricing/limits: https://developers.cloudflare.com/pages/functions/pricing/ and https://developers.cloudflare.com/pages/platform/limits/  
R7. Anthropic frontend design original skill: https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md  
R8. Nielsen Norman Group usability heuristics: https://www.nngroup.com/articles/ten-usability-heuristics/  
R9. W3C WCAG 2.2 standard: https://www.w3.org/TR/WCAG22/  
R10. Google web.dev Core Web Vitals: https://web.dev/articles/vitals  
R11. MDN Push API: https://developer.mozilla.org/en-US/docs/Web/API/Push_API  
R12. WebKit Web Push for Home Screen web apps: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/  
R13. OWASP WebSocket Security: https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html  
R14. OWASP Session Management: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html  
R15. OWASP Web Service Security: https://cheatsheetseries.owasp.org/cheatsheets/Web_Service_Security_Cheat_Sheet.html  
R16. MDN Web Crypto API: https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API  
R17. OpenAI development workflow: https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex  
R18. Supabase auth sessions: https://supabase.com/docs/guides/auth/sessions  
R19. Supabase auth general configuration: https://supabase.com/docs/guides/auth/general-configuration  
R20. Supabase realtime Postgres Changes: https://supabase.com/docs/guides/realtime/postgres-changes  
R21. Supabase private storage bucket fundamentals: https://supabase.com/docs/guides/storage/buckets/fundamentals  
R22. Google Material Design 3 accessibility design: https://m3.material.io/foundations/designing/overview ; touch guidance: https://developer.android.com/guide/topics/ui/accessibility/apps  
R23. MDN recording capability detection: https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static  

---

## 13. Codex execution prompt (copy this into Codex with this file in repo)

> Read this PRD and the repository's applicable AGENTS.md. Treat the PRD as the product specification. The goal is the best daily-use private messaging website for two users on multiple devices, with ₹0 recurring service charges. Keep this scope deliberately small; prioritize security, durable history, network recovery and a refined mobile-first interface.
>
> Start with Phase 0: inspect the actual tree, branch, dependencies, config templates, existing uncommitted work and database schema. Compare to audit §2. Do not print real secrets, fetch production private messages, or modify the live deployment. Report your findings, specific file changes and any contradictions. Produce/update concise AGENTS.md and docs/architecture.md, plus a phased implementation checklist with test commands. First close or isolate security gaps in the old application as authorized. Use synthetic fixtures.
>
> Implement in the order §10, with small tested changes. After each phase, show exact tests run, results, changed file paths, screenshots for visual work, migration/rollback notes and any remaining gap. Do not proceed to a later phase with unresolved critical security/data-loss issues. No fake data in production, no fake receipts, no placeholders masquerading as functional UI, no invented results. Add comments for invariants and non-obvious logic; keep functions/modules understandable. No unnecessary libraries or paid providers.
>
> Resolve routine implementation details without seeking preferences. The owner has granted discretion over implementation, but not authority to spend money, deploy, overwrite production data, rotate real credentials, delete history, push code, add accounts, or disclose private messages. For provider setup or cutover requiring owner credentials, provide exact local steps and stop at the boundary. If an actual hard blocker contradicts a P0 requirement, explain with evidence and propose the smallest free alternative; do not silently downgrade security or change the product scope.
>
> For design, follow §5 and §12, create the two-pass design plan, implement real accessible controls, and inspect screenshots at the specified viewports. Design must look intentional and original, never copied from a proprietary app. For security, enforce auth + per-session PIN grants + fixed membership at every API/storage/realtime boundary; verify with direct policy tests. New content must be encrypted on browser before transmission, with clear limitations and tested recovery. For migration, never destroy the existing data; validate every imported record and preserve unresolved ones.
>
> Definition of done: all P0 features and acceptance tests pass (or explicitly mark unmet with evidence and block production release), manual target browser and actual device checks recorded, free-tier setup/limits verified, readable setup/operations docs, tested backup and restore, no unaddressed P0 vulnerabilities, and owner-approved cutover. A build that merely runs is not complete.

## 14. Final checklist for owner

- [ ] Back up current database and legacy MASTER_KEY/room keys privately before changing production.
- [ ] Secure or isolate current deployed version; no unauthenticated history exposure.
- [ ] Place this PRD in repository docs and give it to Codex with the execution prompt.
- [ ] Verify free plan stays free, use generated HTTPS subdomain, no payment method if avoidable.
- [ ] Create two distinct accounts/PINs, enroll room key and store recovery backups separately.
- [ ] Verify same history on at least four sessions and actual phone networks.
- [ ] Test background generic alerts on both phones; iPhone home-screen limitation understood.
- [ ] Verify entire historical import and restore before approving retirement of old server.
- [ ] Review real screenshots and accessibility; ensure both people find the workflow obvious and comfortable.
- [ ] Review actual data quota periodically; export encrypted backups, know how to restore inactive free project.

**Known limitations:** Free hosting is not an uptime guarantee, audio storage is finite, browser push is best effort and depends on platform permissions, and no browser-delivered cryptography can promise resistance to a compromised client or malicious app update. Static source review identified issues, not proof of exploitation. The proposed design and provider choices are recommendations; no code or infrastructure has been modified. Production readiness must be earned by the tests and review described above.
