"""Consistent read-only PostgreSQL dump and disposable offline restore verification."""

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import ssl
import subprocess
import tempfile

from cryptography.fernet import Fernet, InvalidToken

from legacy_archive import RecoveryError
from legacy_render import parse_postgres_url


TABLES = ("users", "room", "room_key", "room_member", "message")
TIMEOUT = 3600


def postgres_driver():
    try:
        import psycopg2
    except ImportError:
        raise RecoveryError("Install psycopg2 using scripts/ops/requirements-recovery.txt.") from None
    return psycopg2


def pg_environment(params: dict[str, str]) -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
    mapping = {"host": "PGHOST", "port": "PGPORT", "dbname": "PGDATABASE", "user": "PGUSER",
               "password": "PGPASSWORD", "sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT",
               "options": "PGOPTIONS", "connect_timeout": "PGCONNECT_TIMEOUT", "gssencmode": "PGGSSENCMODE"}
    env.update({mapping[key]: value for key, value in params.items()})
    # Never consult credentials stored in the user's libpq password file.
    env["PGPASSFILE"] = os.devnull
    return env


def run_postgres(command: list[str], env: dict[str, str], data: bytes | None = None) -> bytes:
    try:
        result = subprocess.run(command, input=data, stdin=None if data is not None else subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env=env, check=True, timeout=TIMEOUT)
        return result.stdout
    except (OSError, subprocess.SubprocessError):
        raise RecoveryError(f"{command[0]} failed. Check PostgreSQL tool versions, available disk and connection access.") from None


def digest_row(digest, row: dict) -> None:
    encoded = json.dumps(row, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    digest.update(encoded + b"\n")


class LegacyVerifier:
    def __init__(self, master_key: str):
        self.master = Fernet(master_key.encode("ascii"))
        self.room_keys = {}
        self.unreadable_keys = 0
        self.unreadable_messages = 0
        self.ambiguous_messages = 0

    def inspect_key(self, row: dict) -> None:
        try:
            self.room_keys[row["id"]] = (row["room_id"], Fernet(self.master.decrypt(row["key_value"].encode())))
        except (InvalidToken, ValueError, KeyError, TypeError, AttributeError):
            self.unreadable_keys += 1

    def inspect_message(self, row: dict) -> None:
        try:
            room_id, cipher = self.room_keys[row["key_id"]]
            packet = json.loads(cipher.decrypt(row["encrypted_content"].encode()))
            if not isinstance(packet["message"], str):
                raise ValueError()
        except (InvalidToken, ValueError, KeyError, TypeError, AttributeError):
            self.unreadable_messages += 1
            return
        if (row["room_id"] != room_id or packet.get("room_id") != row["room_id"] or
                packet.get("sender") != row["sender"]):
            self.ambiguous_messages += 1

    def findings(self) -> dict:
        return {
            "unreadable_keys": self.unreadable_keys,
            "unreadable_messages": self.unreadable_messages,
            "ambiguous_messages": self.ambiguous_messages,
        }


def measure_snapshot(connection, master_key: str) -> dict:
    """Hash every column of the known tables and verify every legacy ciphertext."""
    verifier = LegacyVerifier(master_key)
    tables = {}
    for table in TABLES:
        digest, count = hashlib.sha256(), 0
        with connection.cursor(name=f"legacy_{table}") as cursor:
            # Table names are fixed constants from the old application schema.
            cursor.execute(f'SELECT row_to_json(t)::text FROM public."{table}" AS t ORDER BY id')
            for (raw,) in cursor:
                row = json.loads(raw)
                digest_row(digest, row)
                count += 1
                if table == "room_key":
                    verifier.inspect_key(row)
                elif table == "message":
                    verifier.inspect_message(row)
        tables[table] = {"rows": count, "sha256": digest.hexdigest()}
    return {"tables": tables, **verifier.findings()}


def dump_snapshot(database_url: str, master_key: str) -> tuple[bytes, dict]:
    driver = postgres_driver()
    params = parse_postgres_url(database_url)
    # Neon uses the same endpoint ID for its direct connection, without the
    # pooler suffix. A direct session is needed for a consistent exported snapshot.
    label, dot, domain = params["host"].partition(".")
    if dot and (domain == "neon.tech" or domain.endswith(".neon.tech")) and label.startswith("ep-") and label.endswith("-pooler"):
        params["host"] = label.removesuffix("-pooler") + dot + domain
    cafile = ssl.get_default_verify_paths().cafile
    if not cafile or not Path(cafile).is_file():
        raise RecoveryError("No trusted system CA bundle found. Configure TLS trust before recovery.")
    # Both connections use read-only transactions and strict hostname-verified TLS.
    params.update(sslmode="verify-full", sslrootcert=cafile, connect_timeout="15", gssencmode="disable",
                  options="-c default_transaction_read_only=on -c timezone=UTC")
    connection = None
    try:
        connection = driver.connect(**params)
        return dump_connected_snapshot(connection, params, master_key)
    except driver.Error:
        raise RecoveryError("Read-only snapshot failed. Verify database access and legacy schema privately.") from None
    finally:
        if connection is not None:
            connection.close()


def dump_connected_snapshot(connection, params: dict, master_key: str) -> tuple[bytes, dict]:
    connection.set_session(isolation_level="REPEATABLE READ", readonly=True)
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_export_snapshot()")
        snapshot_id = cursor.fetchone()[0]
    report = measure_snapshot(connection, master_key)
    dump = run_postgres(["pg_dump", "--format=custom", "--no-password", f"--snapshot={snapshot_id}"],
                        pg_environment(params))
    if not dump.startswith(b"PGDMP"):
        raise RecoveryError("PostgreSQL dump did not produce a valid custom archive.")
    return dump, report


@contextmanager
def disposable_postgres(parent: Path):
    """Create only a new disposable localhost Unix-socket cluster, with no external target."""
    for tool in ("initdb", "pg_ctl", "pg_restore"):
        if not shutil.which(tool):
            raise RecoveryError("Local PostgreSQL server and client commands must be on PATH for the restore drill.")
    if os.getuid() == 0:
        raise RecoveryError("Run the disposable PostgreSQL restore as an ordinary user.")
    scratch = Path(tempfile.mkdtemp(prefix="mg-", dir=parent.resolve()))
    cluster, socket = scratch / "db", scratch / "socket"
    if len(os.fsencode(socket)) > 90:
        shutil.rmtree(scratch)
        raise RecoveryError("Choose a shorter scratch directory for PostgreSQL's Unix socket.")
    env = pg_environment({})
    # A fresh private directory and socket make the local trust rule safe to use.
    socket.mkdir(mode=0o700)
    started = False
    try:
        run_postgres(["initdb", "-D", str(cluster), "-U", "recovery", "-A", "trust", "--encoding=UTF8", "--no-locale"], env)
        options = f"-c listen_addresses='' -c unix_socket_directories={shlex.quote(str(socket))} -c log_statement=none"
        # Mark the attempted start before running pg_ctl so a timeout cannot leave
        # an unnoticed server in the scratch directory.
        started = True
        run_postgres(["pg_ctl", "-D", str(cluster), "-l", os.devnull, "-o", options, "-w", "start"], env)
        yield {"host": str(socket), "port": "5432", "dbname": "postgres", "user": "recovery",
               "sslmode": "disable", "options": "-c timezone=UTC"}
    finally:
        if started:
            # pg_ctl's status exit code 3 means the server is already stopped.
            status = subprocess.run(["pg_ctl", "-D", str(cluster), "status"], stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, env=env, timeout=15)
            if status.returncode != 3:
                run_postgres(["pg_ctl", "-D", str(cluster), "-m", "immediate", "-w", "stop"], env)
        shutil.rmtree(scratch)


def restore_snapshot(dump: bytes, master_key: str, expected: dict, parent: Path) -> dict:
    driver = postgres_driver()
    with disposable_postgres(parent) as params:
        run_postgres(["pg_restore", "--no-password", "--single-transaction", "--exit-on-error",
                      "--no-owner", "--no-privileges", "--dbname=postgres"], pg_environment(params), dump)
        connection = None
        try:
            connection = driver.connect(**params)
            connection.set_session(isolation_level="REPEATABLE READ", readonly=True)
            restored = measure_snapshot(connection, master_key)
            if restored != expected:
                raise RecoveryError("Restored database differs from its source snapshot. Preserve the archive for investigation.")
            return restored
        except driver.Error:
            raise RecoveryError("Restored database could not be verified against the legacy schema.") from None
        finally:
            if connection is not None:
                connection.close()
