#!/usr/bin/env python3
"""Owner-run legacy key recovery, encrypted backup and isolated restore drill."""

import argparse
import getpass
import io
import os
from pathlib import Path
import sys
import warnings

from legacy_archive import CONFIG_NAMES, RecoveryError, read_private_file, seal, unseal, validate_master_key, write_archive
from legacy_postgres import dump_snapshot, restore_snapshot
from legacy_render import RenderClient


def hidden(prompt: str, *, optional: bool = False) -> str:
    # getpass may otherwise fall back to echoing credentials if no TTY exists.
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            value = getpass.getpass(prompt)
        except (getpass.GetPassWarning, OSError, EOFError):
            raise RecoveryError("Use an interactive terminal with hidden input.") from None
    if not value and not optional:
        raise RecoveryError("Required hidden input was empty.")
    return value


def file_passphrase(path: Path) -> str:
    value = read_private_file(path).decode("utf-8").rstrip("\r\n")
    if len(value) < 14:
        raise RecoveryError("The protected archive passphrase must be at least 14 characters.")
    return value


def read_environment(path: Path) -> dict:
    try:
        from dotenv import dotenv_values
    except ImportError:
        raise RecoveryError("Install python-dotenv from scripts/requirements-recovery.txt.") from None
    values = dotenv_values(stream=io.StringIO(read_private_file(path).decode("utf-8-sig")), interpolate=False)
    configuration = {name: values[name] for name in CONFIG_NAMES if values.get(name)}
    if not configuration.get("MASTER_KEY") or not configuration.get("DATABASE_URL"):
        raise RecoveryError("The protected environment file must include MASTER_KEY and DATABASE_URL.")
    return configuration


def new_passphrase(args) -> str:
    if args.passphrase_file:
        return file_passphrase(args.passphrase_file)
    password = hidden("New archive passphrase: ")
    if len(password) < 14:
        raise RecoveryError("Choose a strong archive passphrase of at least 14 characters.")
    if hidden("Confirm archive passphrase: ") != password:
        raise RecoveryError("Archive passphrases did not match.")
    return password


def render_client(args) -> RenderClient:
    token = read_private_file(args.token_file).decode("utf-8").strip() if args.token_file else hidden("Render API token: ")
    return RenderClient(token)


def get_master(args, client: RenderClient | None) -> str:
    if getattr(args, "key_archive", None):
        meta, _ = unseal(hidden("Existing key archive passphrase: "), read_private_file(args.key_archive))
        return meta["master_key"]
    if client is not None:
        return validate_master_key(client.service_value(args.service_id, "MASTER_KEY"))
    if args.env_file:
        return validate_master_key(read_environment(args.env_file)["MASTER_KEY"])
    return validate_master_key(hidden("Legacy MASTER_KEY from the owner dashboard: "))


def write_verified(path: Path, password: str, master_key: str, dump: bytes = b"", report: dict | None = None,
                   config: dict | None = None) -> None:
    archive = seal(password, master_key, dump, report, config)
    write_archive(path, archive)
    meta, recovered = unseal(password, read_private_file(path))
    if (meta["master_key"] != master_key or recovered != dump or meta["verification"] != report or
            meta.get("configuration") != config):
        raise RecoveryError("Encrypted archive read-back verification failed. Keep it for investigation.")


def print_report(report: dict) -> None:
    for table, measurement in report["tables"].items():
        print(f"{table}: {measurement['rows']} rows")
    print(f"Unreadable room keys: {report['unreadable_keys']}")
    print(f"Unreadable messages: {report['unreadable_messages']}")
    print(f"Messages with inconsistent room or sender: {report['ambiguous_messages']}")
    if any(report[field] for field in ("unreadable_keys", "unreadable_messages", "ambiguous_messages")):
        print("Recovery issues remain. Preserve every source row and investigate privately before cutover.")
    elif report["tables"]["room_key"]["rows"] == 0:
        print("No room keys exist to confirm that MASTER_KEY belongs to this database.")


def capture_configuration(args, client: RenderClient | None, master_key: str) -> dict:
    if args.env_file:
        return read_environment(args.env_file)
    config = {"MASTER_KEY": master_key}
    for name in CONFIG_NAMES[1:]:
        if client is None:
            value = hidden(f"Legacy {name} (Enter to skip if unavailable): ", optional=True)
        else:
            value = client.service_value(args.service_id, name, optional=True)
        if value:
            config[name] = value
    return config


def print_configuration(config: dict) -> None:
    print("Present variable names: " + ", ".join(name for name in CONFIG_NAMES if name in config))
    missing = [name for name in CONFIG_NAMES if name not in config]
    if missing:
        print("Unavailable or skipped variable names: " + ", ".join(missing))


def add_source(parser) -> None:
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--service-id", help="Render service ID from the owner dashboard")
    source.add_argument("--manual", action="store_true", help="enter values privately from the owner dashboard")
    source.add_argument("--env-file", type=Path, help="owner-only local Render environment export, mode 0600 or stricter")
    parser.add_argument("--token-file", type=Path, help="owner-only regular API token file, mode 0600 or stricter")
    parser.add_argument("--passphrase-file", type=Path, help="owner-only existing archive passphrase file, mode 0600 or stricter")


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    key = sub.add_parser("recover-key", help="recover MASTER_KEY into a separate encrypted archive")
    add_source(key)
    key.add_argument("--output", required=True, type=Path)
    config = sub.add_parser("recover-config", help="recover only allowlisted legacy runtime settings into a separate encrypted archive")
    add_source(config)
    config.add_argument("--output", required=True, type=Path)
    backup = sub.add_parser("capture", help="read and encrypt a consistent full legacy PostgreSQL snapshot")
    add_source(backup)
    backup.add_argument("--postgres-id", help="Render Postgres ID, for obtaining its matching external URL")
    backup.add_argument("--key-archive", type=Path, help="existing encrypted key archive")
    backup.add_argument("--output", required=True, type=Path)
    verify = sub.add_parser("verify", help="authenticate an archive and check its encrypted manifest")
    verify.add_argument("archive", type=Path)
    verify.add_argument("--passphrase-file", type=Path)
    restore = sub.add_parser("restore-check", help="restore to a fresh disposable local PostgreSQL cluster")
    restore.add_argument("archive", type=Path)
    restore.add_argument("--passphrase-file", type=Path)
    restore.add_argument("--scratch-parent", type=Path, default=Path("/dev/shm"),
                         help="existing tmpfs or encrypted local volume with sufficient space (default /dev/shm)")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    os.umask(0o077)
    # Remove inherited libpq configuration that could redirect a connection or
    # enable PostgreSQL tracing. Child processes receive only explicit settings.
    for key in list(os.environ):
        if key.startswith("PG"):
            del os.environ[key]
    try:
        if args.command in ("recover-key", "recover-config", "capture"):
            if args.output.exists() or args.output.is_symlink():
                raise RecoveryError("Output already exists. Choose a new filename.")
            if (args.manual or args.env_file) and (args.token_file or getattr(args, "postgres_id", None)):
                raise RecoveryError("Local input mode does not accept Render API options.")
            client = render_client(args) if args.service_id else None
            master_key = get_master(args, client)
            password = new_passphrase(args)
            if args.command == "recover-key":
                write_verified(args.output, password, master_key)
                print("Encrypted key archive written and authenticated. Database backup and restore are still required.")
                return 0
            if args.command == "recover-config":
                config = capture_configuration(args, client, master_key)
                write_verified(args.output, password, master_key, config=config)
                print("Encrypted runtime configuration archive written and authenticated.")
                print_configuration(config)
                return 0
            if args.env_file:
                db_url = read_environment(args.env_file)["DATABASE_URL"]
            elif client is None:
                db_url = hidden("External PostgreSQL URL from the owner dashboard: ")
            else:
                service_url = client.service_value(args.service_id, "DATABASE_URL")
                db_url = client.postgres_connection(args.postgres_id, service_url) if args.postgres_id else service_url
            dump, report = dump_snapshot(db_url, master_key)
            write_verified(args.output, password, master_key, dump, report)
            print("Encrypted PostgreSQL backup written and authenticated. Run restore-check before cutover.")
            print_report(report)
        else:
            password = file_passphrase(args.passphrase_file) if args.passphrase_file else hidden("Archive passphrase: ")
            meta, dump = unseal(password, read_private_file(args.archive))
            if args.command == "verify":
                print("Archive authentication and embedded SHA-256 check passed.")
                if dump:
                    print_report(meta["verification"])
                elif meta.get("configuration") is not None:
                    print_configuration(meta["configuration"])
                print("This checks the archive, not a database restore.")
            else:
                if not dump:
                    raise RecoveryError("Key-only archives cannot be restored as a database.")
                report = restore_snapshot(dump, meta["master_key"], meta["verification"], args.scratch_parent)
                print("Disposable database restore matched all five legacy tables and decryption findings.")
                print_report(report)
        return 0
    except RecoveryError as error:
        print(f"Recovery stopped. {error}", file=sys.stderr)
    except KeyboardInterrupt:
        print("Recovery interrupted.", file=sys.stderr)
    except Exception:
        # Provider, driver and parser errors may contain private URLs and rows.
        print("Recovery stopped due to an unexpected local error. No raw diagnostic was printed.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
