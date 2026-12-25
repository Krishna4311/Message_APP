# Preserve the legacy Render system

> Note: The one-time Render recovery CLI (`scripts/recover-legacy.py`) and its tests were removed from the working tree after cutover and remain available in Git commit `f9442c4` if ever needed. Active target backup/restore tools live in `scripts/ops/` (with shared `legacy_archive.py`, `legacy_postgres.py`, `legacy_render.py`, and `requirements-recovery.txt`).

Perform this recovery on a trusted Linux machine in a private terminal. The commands have no Render write operations, no deployment operations and no target database restore operation against production. They read the legacy settings and PostgreSQL through the owner's existing access, store encrypted files locally, then restore a fresh PostgreSQL instance on the same machine.

Do this before changing the live service, its `MASTER_KEY` or the old database. Recovery of the master key by itself cannot prove that historical ciphertext is readable. A successful database capture and a successful restore are separate checks. Maintain an independent protected copy of the resulting archives and their passphrases.

## Requirements

- Python 3.10+ and the isolated recovery requirements. Use an ordinary user account.
- A PostgreSQL client (`pg_dump`, `pg_restore`) with a major version at least as recent as the source. For restore, also install and put `initdb`, `pg_ctl` and the PostgreSQL server binaries on `PATH`, using a compatible server version. On Debian/Ubuntu these may be under `/usr/lib/postgresql/<major>/bin`. The synthetic drill passed with PostgreSQL 18.7, Python cryptography 51.0.1 and psycopg2-binary 2.9.13.
- The Render service ID from its dashboard (starts with `srv-`) and, for an internal Render Postgres URL, the matching database ID (starts with `dpg-`). The IDs identify resources. Credentials are separate.
- A trusted TLS CA store, existing network access to the database's external connection address and sufficient RAM for the whole compressed dump, archive encryption (scrypt uses approximately 128 MiB), and temporary local copies in process memory. A trusted host with encrypted swap or swap disabled is appropriate.
- Space to restore the database into a private local tmpfs or a volume encrypted at rest. The default scratch parent is `/dev/shm`; a larger encrypted volume can be supplied when required.

From the repository root:

```sh
python3 -m venv .venv/recovery
.venv/recovery/bin/python -m pip install -r scripts/legacy/requirements-recovery.txt
```

For PostgreSQL installed outside `PATH`, replace `18` with the installed major version:

```sh
export PATH="/usr/lib/postgresql/18/bin:$PATH"
```

Use an existing Render API token with permission to retrieve the relevant service variables and PostgreSQL connection information. Paste the token only into the script's hidden prompt. A regular token file owned by the current user with mode `0600` or stricter can instead be supplied as `--token-file /path/to/private-token-file`. The tool does not accept a token or other secrets as command-line arguments, so they stay out of shell history and process arguments. A database password is supplied only in memory to the driver and in the child process environment to `pg_dump`. Use an owner-controlled host because processes with the same OS identity can inspect each other's environments.

If you already downloaded a Render environment export, protect it with `chmod 600 .env`. Use `--env-file .env` instead of `--service-id` or `--manual` for the recovery commands. The tool parses the file without invoking a shell or interpolating variables. A Neon pooled endpoint automatically resolves to its corresponding direct endpoint for the consistent snapshot, following [Neon's documented hostname convention](https://neon.com/docs/connect/connection-pooling).

The default archive password input is hidden. For an owner-controlled automated run, `--passphrase-file /path/to/private-passphrase` accepts an existing owner-only mode-0600 file. Store this file outside the repository and separately from the encrypted archives. Back it up separately in your password manager or equivalent protected storage.

## 1. Save the master key first

Use the actual service ID in place of the placeholder. The output is encrypted before touching disk, created with mode `0600`, and never replaces an existing file.

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py recover-key \
  --service-id srv-REPLACE-ME --output backups/legacy-key.backup
```

Enter the Render token at the hidden prompt. Choose a strong, unique archive passphrase and save it in a separate owner-controlled password manager or offline location. After the script reports archive authentication, keep this file even if the database procedure fails.

For a service value linked through an environment group, secret stored outside the service settings, or API access failure, open the owner dashboard and privately obtain the current `MASTER_KEY`. The manual command prompts for its value without echoing it:

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py recover-key \
  --manual --output backups/legacy-key.backup
```

Use a new filename if a previous encrypted archive exists. If the original key is unavailable, preserve any existing encrypted database and investigate approved backups. Generating a new key cannot unwrap old Fernet room keys.

## 2. Capture the full PostgreSQL database

For an internal Render PostgreSQL connection, supply its resource ID to obtain its external connection details. The tool checks that the service's `DATABASE_URL` and the database endpoint identify the same database and user before proceeding. If the service already has a direct external PostgreSQL URL, the `--postgres-id` option can be omitted.

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py capture \
  --service-id srv-REPLACE-ME --postgres-id dpg-REPLACE-ME \
  --key-archive backups/legacy-key.backup \
  --output backups/legacy-database.backup
```

The existing archive passphrase opens the preserved key in process memory. Choose a passphrase for the new database archive. The original source connection uses a read-only repeatable-read transaction, strict TLS certificate and hostname verification, and an exported snapshot shared between the verification queries and `pg_dump`. The complete database custom-format dump, the master key, creation timestamp, SHA-256 digest, ordered row counts and row hashes for all five legacy tables, and decryption findings are authenticated with AES-256-GCM and a random nonce. The passphrase derives an encryption key using scrypt and a random salt. Database credentials, token and legacy session/broker credentials are omitted from the database archive metadata. The full database dump necessarily preserves the original password hashes, room PINs, encrypted room keys and historic ciphertext.

For an API limitation or a non-Render PostgreSQL provider, obtain the matching direct external PostgreSQL connection URL privately from the owner dashboard. Confirm that it belongs to the original application and select manual mode:

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py capture \
  --manual --key-archive backups/legacy-key.backup \
  --output backups/legacy-database.backup
```

Enter the external URL at the hidden prompt. The utility always enforces hostname-verified TLS and a read-only source transaction. URL query options are ignored to prevent connection overrides. If the database cannot be reached, do not expose the service or weaken TLS. Check the existing database's network settings privately. Any changes to an allowlist or network configuration require owner authorization.

Free Render PostgreSQL instances lack provider-managed logical backups. If an expired database is already unavailable, check existing owner-held dumps and the provider dashboard's recovery status. This utility cannot recover an inaccessible or deleted database. The legacy code also contains a SQLite fallback. Its actual use has not been verified, and this PostgreSQL workflow cannot copy a SQLite file from Render. If the service used SQLite, retain the deployment and any existing disk, and arrange an authorized private SQLite backup before changing it. Render free web service files can be ephemeral, so availability of those files must be established separately.

## 3. Optionally preserve the old runtime configuration

The two migration-critical items are the PostgreSQL source and the original master key. Other runtime settings may be needed for investigation or a later authorized rollback. The command below collects only the legacy code's known settings (`MASTER_KEY`, `DATABASE_URL`, `SECRET_KEY`, `PYTHON_VERSION`, `BROKER_URL`, `MQTT_USER`, `MQTT_PASS`) into a separate encrypted configuration archive. A missing optional setting is recorded by variable name only. The command never creates a plaintext `.env` file, and the database capture above is independent of these optional settings.

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py recover-config \
  --service-id srv-REPLACE-ME --output backups/legacy-config.backup
```

For linked variables or API restrictions, use `--manual` in place of `--service-id srv-REPLACE-ME`. Paste each value privately when requested. Optional settings may be skipped. The configuration archive can also serve as `--key-archive` for a later database capture. The `legacy_archive.unseal` function returns decrypted configuration in memory for future explicitly authorized recovery tooling. There is intentionally no routine command to print or export plaintext settings.

## 4. Authenticate and restore the archive

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py verify backups/legacy-database.backup
.venv/recovery/bin/python scripts/legacy/recover-legacy.py restore-check backups/legacy-database.backup
```

The first command checks encryption authentication and the embedded SHA-256 hash. The second starts a new private PostgreSQL cluster listening only on a Unix socket inside a mode-`0700` scratch directory, restores the full custom-format dump and compares the source and restored row counts and SHA-256 row hashes for `users`, `room`, `room_member`, `room_key` and `message`. It attempts to decrypt every stored room key and message in memory and compares the unreadable and inconsistent counts. A bad row is preserved, counted, and never returned as plaintext. The output includes aggregate counts only, never names, content, keys, passwords or connection details.

`restore-check` uses `/dev/shm` by default. If necessary, specify an existing encrypted local volume such as:

```sh
.venv/recovery/bin/python scripts/legacy/recover-legacy.py restore-check \
  backups/legacy-database.backup --scratch-parent /path/to/encrypted-volume
```

Use this only for archives you created and trust. Restore executes the SQL stored in the dump. The temporary cluster uses a private socket, suppresses SQL diagnostics and is removed after a completed or normally failed drill. If the process is forcibly terminated, inspect `mg-*` directories within the selected scratch parent privately and stop the associated temporary server before removing files. Prefer tmpfs for the scratch directory because a regular filesystem can retain removed blocks. Current verification focuses on the legacy five tables and legacy cryptography. An unexpected extra table is included in the full dump, but needs its own reconciliation before any retirement decision.

A verified archive proves the same rows and ciphertext are recoverable from the snapshot. Nonzero unreadable keys, unreadable messages or room/sender discrepancies are migration blockers requiring a private owner decision. Empty room-key data cannot validate the key. A clean restore also does not prove the selected database is the correct historic deployment or that later writes are present. Compare expected history and privately confirm the intended two-member conversation. Before final migration, take a fresh consistent backup during the authorized legacy write-freeze window and repeat the restore/reconciliation. Do not remove the old database or key until this is complete.

## 5. Record the recovery outcome

Record dates, successful verification/restore, aggregate source and restored counts, and unresolved issues in a private owner-controlled record. No actual values or conversation records belong in the repository, screenshots, chats or diagnostics. Store at least two copies of the encrypted archive on independent owner-controlled storage. Keep their passphrases separately. The repository `backups/` directory and `.backup` files are ignored by Git.

Synthetic verification can be repeated locally with:

```sh
.venv/recovery/bin/python -m unittest discover -s tests -p test_legacy_recovery.py -v
```

The integration case uses two fresh disposable PostgreSQL clusters and skips explicitly if the required local binaries or Python driver are unavailable. A synthetic pass cannot substitute for the owner's actual backup and restore. No real provider access was used during development.

## Provider references

- [Render retrieve environment variable API](https://api-docs.render.com/reference/retrieve-env-var) and [Render OpenAPI response schema](https://api-docs.render.com/openapi/render-public-api-1.json)
- [Render PostgreSQL connection info API](https://api-docs.render.com/reference/retrieve-postgres-connection-info)
- [Render PostgreSQL creating and connecting](https://render.com/docs/postgresql-creating-connecting)
- [Render PostgreSQL backups and recovery](https://render.com/docs/postgresql-backups)
