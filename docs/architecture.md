# Application architecture

MESSAGE_GRID is a browser messenger for two fixed identities. The target is a React/TypeScript static application, one free Supabase project for data and authentication, and one generated Cloudflare Pages HTTPS origin.

## Trust boundaries

- Auth establishes the user's UUID and session UUID. Private membership, device state and an expiring session-specific PIN grant authorize every data operation. The database derives the sender and room from authenticated state.
- A browser holds the shared 256-bit recovery secret only during enrollment. It derives separate nonextractable AES-GCM keys for text, voice bytes and key verification using HKDF-SHA-256. Provider records contain ciphertext and routing metadata. A trusted update and uncompromised device are required for this model.
- A single database transaction allocates committed sequence numbers, checks idempotent client UUIDs and schedules generic recipient notifications. Realtime triggers synchronization, and keyset reads recover missed or replayed events. Receipt cursors are monotonic and scoped to the recipient.
- The encrypted local outbox retains pending UUIDs across reloads. Explicit lock masks private UI, ends subscriptions and clears decrypted application state. Browser push and the service worker handle only generic alerts and public shell assets.
- Voice bytes live in a private storage bucket. Finalization checks the reservation and uploaded size before committing the message. Storage budget and message retention are independent.

## Migration and release boundaries

The original Flask service and database are the legacy source. An encrypted, verified, restorable snapshot of the full source database and original master key is required before production changes. Identify the intended room and sender mapping with the owner. A separate offline importer will decrypt source rows in memory, preserve row IDs through deterministic UUIDs, and encrypt for the new format. Ambiguous and unreadable rows remain in the protected original snapshot. The owner authorizes final write freeze, delta reconciliation, cutover and retirement.

Current phase is local risk-gate development. Provider provisioning, real service configuration, and final release remain pending. See `IMPLEMENTATION_LOG.md` and `docs/PRD.md` for acceptance evidence.
