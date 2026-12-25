"""Synthetic recovery checks. No provider connections or real legacy data."""

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from legacy_archive import RecoveryError, read_private_file, seal, unseal, write_archive
from legacy_postgres import (LegacyVerifier, disposable_postgres, dump_connected_snapshot, dump_snapshot,
                             pg_environment, restore_snapshot, run_postgres)
from legacy_render import RenderClient, RenderHTTPError, parse_postgres_url


PASSWORD = "synthetic-test-passphrase"


def fixtures():
    master, room = Fernet.generate_key(), Fernet.generate_key()
    content = {"room_id": 1, "sender": "Fixture A", "message": "Synthetic 🌱"}
    key = {"id": 1, "room_id": 1, "key_value": Fernet(master).encrypt(room).decode()}
    message = {"id": 1, "room_id": 1, "key_id": 1, "sender": "Fixture A",
               "encrypted_content": Fernet(room).encrypt(json.dumps(content).encode()).decode()}
    return master.decode(), key, message


class ArchiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.master = Fernet.generate_key().decode()
        cls.dump = b"PGDMP synthetic archive data"
        cls.report = {"tables": {}, "unreadable_keys": 0, "unreadable_messages": 0, "ambiguous_messages": 0}
        cls.archive = seal(PASSWORD, cls.master, cls.dump, cls.report)

    def test_authenticated_restore(self):
        meta, dump = unseal(PASSWORD, self.archive)
        self.assertEqual(dump, self.dump)
        self.assertEqual(meta["master_key"], self.master)
        self.assertEqual(meta["sha256"], hashlib.sha256(dump).hexdigest())
        self.assertEqual(meta["verification"], self.report)
        self.assertNotIn(self.master.encode(), self.archive)
        self.assertNotIn(self.dump, self.archive)

    def test_wrong_passphrase_and_tamper(self):
        corrupt = self.archive[:-1] + bytes([self.archive[-1] ^ 1])
        for password, payload in (("wrong", self.archive), (PASSWORD, corrupt), (PASSWORD, self.archive[:20])):
            with self.subTest(password_matches=password == PASSWORD):
                with self.assertRaises(RecoveryError):
                    unseal(password, payload)

    def test_key_only(self):
        meta, dump = unseal(PASSWORD, seal(PASSWORD, self.master))
        self.assertEqual(meta["kind"], "key")
        self.assertEqual(meta["master_key"], self.master)
        self.assertEqual(dump, b"")

    def test_configuration_archive_is_separate_and_allowlisted(self):
        config = {"MASTER_KEY": self.master, "DATABASE_URL": "postgresql://fixture:synthetic@host.example/db",
                  "SECRET_KEY": "synthetic-session-secret"}
        archive = seal(PASSWORD, self.master, config=config)
        meta, dump = unseal(PASSWORD, archive)
        self.assertEqual(meta["kind"], "config")
        self.assertEqual(meta["configuration"], config)
        self.assertNotIn(config["SECRET_KEY"].encode(), archive)
        self.assertNotIn(config["DATABASE_URL"].encode(), archive)
        self.assertEqual(dump, b"")
        with self.assertRaises(RecoveryError):
            seal(PASSWORD, self.master, config={**config, "UNRELATED_TOKEN": "synthetic"})
        with self.assertRaises(RecoveryError):
            seal(PASSWORD, self.master, self.dump, self.report, config)

    def test_private_output_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "archive.backup"
            write_archive(output, self.archive)
            self.assertEqual(output.stat().st_mode & 0o777, 0o600)
            self.assertEqual(read_private_file(output), self.archive)
            with self.assertRaises(RecoveryError):
                write_archive(output, b"replacement")
            self.assertEqual(read_private_file(output), self.archive)
            link = Path(directory) / "link"
            link.symlink_to(output)
            with self.assertRaises(RecoveryError):
                read_private_file(link)
            output.chmod(0o644)
            with self.assertRaises(RecoveryError):
                read_private_file(output)

    def test_environment_export_recovery_with_protected_passphrase(self):
        script = Path(__file__).resolve().parents[1] / "scripts" / "recover-legacy.py"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, password, output = root / ".env", root / "passphrase", root / "config.backup"
            source.write_text(f"MASTER_KEY={self.master}\nDATABASE_URL=postgresql://fixture:synthetic@db.example/db\n"
                              "SECRET_KEY=synthetic-session-secret\nPYTHON_VERSION=3.11.9\nUNRELATED_TOKEN=ignored\n")
            password.write_text(PASSWORD + "\n")
            source.chmod(0o600)
            password.chmod(0o600)
            result = subprocess.run([sys.executable, str(script), "recover-config", "--env-file", str(source),
                                     "--passphrase-file", str(password), "--output", str(output)],
                                    capture_output=True, text=True, check=True)
            self.assertNotIn(self.master, result.stdout + result.stderr)
            self.assertNotIn("synthetic-session-secret", result.stdout + result.stderr)
            meta, dump = unseal(PASSWORD, read_private_file(output))
            self.assertEqual(dump, b"")
            self.assertEqual(meta["configuration"]["PYTHON_VERSION"], "3.11.9")
            self.assertNotIn("UNRELATED_TOKEN", meta["configuration"])
            verified = subprocess.run([sys.executable, str(script), "verify", str(output),
                                       "--passphrase-file", str(password)], capture_output=True, text=True, check=True)
            self.assertIn("Archive authentication", verified.stdout)
            self.assertNotIn(self.master, verified.stdout + verified.stderr)
            source.chmod(0o644)
            rejected = subprocess.run([sys.executable, str(script), "recover-config", "--env-file", str(source),
                                       "--passphrase-file", str(password), "--output", str(root / "rejected.backup")],
                                      capture_output=True, text=True)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertFalse((root / "rejected.backup").exists())


class RenderTests(unittest.TestCase):
    def test_individual_environment_value(self):
        client = RenderClient("synthetic-token")
        with patch.object(client, "get", return_value={"key": "MASTER_KEY", "value": "synthetic"}) as get:
            self.assertEqual(client.service_value("srv-example", "MASTER_KEY"), "synthetic")
            get.assert_called_once_with("services/srv-example/env-vars/MASTER_KEY")
            with self.assertRaises(RecoveryError):
                client.service_value("srv-example", "UNRELATED_SECRET")

    def test_unavailable_key(self):
        client = RenderClient("synthetic-token")
        with patch.object(client, "get", return_value=[]):
            with self.assertRaisesRegex(RecoveryError, "manual mode"):
                client.service_value("srv-example", "MASTER_KEY")

    def test_missing_optional_config_does_not_block_recovery(self):
        client = RenderClient("synthetic-token")
        with patch.object(client, "get", side_effect=RenderHTTPError(404)):
            self.assertIsNone(client.service_value("srv-example", "MQTT_USER", optional=True))
            with self.assertRaises(RenderHTTPError):
                client.service_value("srv-example", "MASTER_KEY")
        with patch.object(client, "get", side_effect=RenderHTTPError(403)):
            with self.assertRaises(RenderHTTPError):
                client.service_value("srv-example", "MQTT_USER", optional=True)

    def test_matching_external_connection(self):
        client = RenderClient("synthetic-token")
        internal = "postgresql://fixture:example@dpg-example/db"
        external = "postgresql://fixture:example@dpg-example.render.example/db?sslmode=require"
        with patch.object(client, "get", return_value={"internalConnectionString": internal, "externalConnectionString": external}):
            self.assertEqual(client.postgres_connection("dpg-example", internal), external)
            with self.assertRaisesRegex(RecoveryError, "does not match"):
                client.postgres_connection("dpg-example", internal.replace("/db", "/another"))

    def test_connection_fields_do_not_forward_query_options(self):
        params = parse_postgres_url("postgresql://fixture:p%40ss@database.example:5432/db?sslmode=disable&host=other")
        self.assertEqual(params["password"], "p@ss")
        self.assertEqual(params["host"], "database.example")
        self.assertNotIn("sslmode", params)
        with self.assertRaises(RecoveryError):
            parse_postgres_url("postgresql://fixture:example@database.example/host%3Dother")

    def test_pg_environment_does_not_allow_inherited_routing(self):
        with patch.dict(os.environ, {"PGHOSTADDR": "192.0.2.1", "PGSERVICE": "other", "PGPASSWORD": "old"}):
            env = pg_environment({"host": "database.example", "password": "synthetic"})
        self.assertEqual(env["PGHOST"], "database.example")
        self.assertEqual(env["PGPASSWORD"], "synthetic")
        self.assertNotIn("PGHOSTADDR", env)
        self.assertNotIn("PGSERVICE", env)

    def test_neon_snapshot_uses_documented_direct_endpoint_and_verified_tls(self):
        with patch("legacy_postgres.postgres_driver") as driver, patch("legacy_postgres.dump_connected_snapshot") as capture:
            capture.return_value = (b"synthetic", {})
            result = dump_snapshot("postgresql://fixture:synthetic@ep-example-pooler.region.aws.neon.tech/db", "synthetic")
            self.assertEqual(result, (b"synthetic", {}))
            params = driver.return_value.connect.call_args.kwargs
            self.assertEqual(params["host"], "ep-example.region.aws.neon.tech")
            self.assertEqual(params["sslmode"], "verify-full")
            self.assertIn("default_transaction_read_only=on", params["options"])


class CiphertextTests(unittest.TestCase):
    def test_all_ciphertexts_and_key_corruption(self):
        master, key, message = fixtures()
        verifier = LegacyVerifier(master)
        verifier.inspect_key(key)
        verifier.inspect_message(message)
        verifier.inspect_message({**message, "sender": "Fixture B"})
        verifier.inspect_message({**message, "key_id": 2})
        verifier.inspect_message({**message, "encrypted_content": "corrupt"})
        verifier.inspect_key({**key, "id": 2, "key_value": "corrupt"})
        self.assertEqual(verifier.findings(), {
            "unreadable_keys": 1, "unreadable_messages": 2, "ambiguous_messages": 1,
        })
        wrong = LegacyVerifier(Fernet.generate_key().decode())
        wrong.inspect_key(key)
        wrong.inspect_message(message)
        self.assertEqual(wrong.findings()["unreadable_keys"], 1)
        self.assertEqual(wrong.findings()["unreadable_messages"], 1)


@unittest.skipUnless(os.getuid() != 0 and importlib.util.find_spec("psycopg2") and
                     all(shutil.which(tool) for tool in ("initdb", "pg_ctl", "pg_dump", "pg_restore")),
                     "Local PostgreSQL server/client and psycopg2 required")
class PostgreSQLDrill(unittest.TestCase):
    def test_disposable_dump_and_restore(self):
        import psycopg2
        master, key, message = fixtures()
        parent = Path(tempfile.gettempdir())
        with disposable_postgres(parent) as params:
            connection = psycopg2.connect(**params)
            try:
                with connection.cursor() as cursor:
                    cursor.execute("CREATE TABLE users (id integer PRIMARY KEY, username text, password_hash text)")
                    cursor.execute("CREATE TABLE room (id integer PRIMARY KEY, name text, pin text, created_by integer)")
                    cursor.execute("CREATE TABLE room_key (id integer PRIMARY KEY, room_id integer, key_value text, created_at timestamp)")
                    cursor.execute("CREATE TABLE room_member (id integer PRIMARY KEY, room_id integer, user_id integer)")
                    cursor.execute("CREATE TABLE message (id integer PRIMARY KEY, room_id integer, sender text, encrypted_content text, timestamp timestamp, key_id integer)")
                    cursor.execute("INSERT INTO users VALUES (1, 'Fixture A', 'synthetic hash'), (2, 'Fixture B', 'synthetic hash')")
                    cursor.execute("INSERT INTO room VALUES (1, 'Synthetic', '0000', 1)")
                    cursor.execute("INSERT INTO room_member VALUES (1, 1, 1), (2, 1, 2)")
                    cursor.execute("INSERT INTO room_key VALUES (1, 1, %s, '2026-01-01 00:00:00')", (key["key_value"],))
                    cursor.execute("INSERT INTO message VALUES (1, 1, %s, %s, '2026-01-01 00:00:01', 1)", (message["sender"], message["encrypted_content"]))
                    cursor.execute("INSERT INTO message VALUES (2, 1, 'Fixture B', 'corrupted', '2026-01-01 00:00:02', 1)")
                connection.commit()
                def add_message_before_dump(command, env):
                    # A write arriving after source verification belongs to the next
                    # snapshot. The exported snapshot must keep this dump consistent.
                    writer = psycopg2.connect(**params)
                    try:
                        with writer.cursor() as cursor:
                            cursor.execute("INSERT INTO message VALUES (3, 1, 'Fixture B', 'later', '2026-01-01 00:00:03', 1)")
                        writer.commit()
                    finally:
                        writer.close()
                    return run_postgres(command, env)

                with patch("legacy_postgres.run_postgres", side_effect=add_message_before_dump):
                    dump, expected = dump_connected_snapshot(connection, params, master)
            finally:
                connection.close()
        meta, recovered = unseal(PASSWORD, seal(PASSWORD, master, dump, expected))
        actual = restore_snapshot(recovered, meta["master_key"], meta["verification"], parent)
        self.assertEqual(actual["tables"]["message"]["rows"], 2)
        self.assertEqual(actual["unreadable_messages"], 1)
        self.assertEqual(actual, expected)


if __name__ == "__main__":
    unittest.main()
