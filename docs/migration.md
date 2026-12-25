# Legacy migration record

Status: a verified full source snapshot was captured on 2026-12-22 after the owner provided the Render environment export. The database was accessed with read-only transactions over hostname-verified TLS, and the original deployment remains unchanged. Target import and deployment await owner decisions.

## Baseline

Git HEAD `95fc0d8e1fdac47ccbd2d3712866cef40424888d` matches the PRD audit. The legacy SQLAlchemy models define `users`, `room`, `room_key`, `room_member` and `message`. A message stores its integer ID, room ID, sender name, encrypted JSON and naive UTC timestamp with a room-key reference. Every room key is a Fernet key wrapped using the original `MASTER_KEY`. The historical code accepts a client-supplied sender name, so each migrated sender requires verified mapping. The checked-out README correctly describes encryption at rest; the source still allows plaintext to be decrypted by the server.

## Preservation and acceptance record

| Evidence | Status |
| --- | --- |
| Exact live deployment/provider/database version | Neon PostgreSQL identified from the owner-provided configuration. Render runtime Python 3.11.9; exact live deployment metadata remains pending. |
| Full source rows and key snapshot | 6 users, 3 rooms, 6 memberships, 4 keys, 363 messages; 0 missing rooms. |
| Encrypted archive integrity and verified source restore | Passed. All five legacy table counts and row hashes matched; 0 unreadable keys, 0 unreadable messages, 0 room/sender inconsistencies. |
| Owner-approved room and two participant mappings | Pending |
| Source/import/target counts, IDs, timestamps, per-sender totals and hash reconciliation | Pending |
| Unreadable/ambiguous legacy records individually preserved and reviewed | Complete source snapshot preserved; cryptographic verification found no unreadable rows. Historical sender identity still needs owner mapping. |
| Private decryption in both users' enrolled browsers | Pending |
| Final write freeze and delta reconciliation | Pending |
| Replacement verification and approved cutover | Pending |

## Rollback boundary

The original production deployment and database stay available until the replacement is verified and explicit retirement is approved. Before migration, contain the existing public history/socket weaknesses through an authorized protected configuration or deployment of the tested local containment build. Before switching production, take the final source snapshot and reconcile every row. Preserve all old data and decryption keys, including records that cannot be read. If a cutover fails, use the protected source or verified backup with explicit authorization and preserve all accepted new messages. No dual writable production data stores.
