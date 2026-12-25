"""Authorization regressions against a disposable database and synthetic keys."""

import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet
from werkzeug.security import generate_password_hash


ORIGIN = "http://localhost"
ROOM_ID = 10
OTHER_ROOM = 11
PASSWORD = "synthetic-account-password"
HISTORY = "Synthetic history — தமிழ்"
OTHER_HISTORY = "Synthetic unrelated-room history"
ROOT = Path(__file__).resolve().parents[1]


class LegacySecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.directory.cleanup)
        config = {
            "SECRET_KEY": secrets.token_hex(32),
            "MASTER_KEY": Fernet.generate_key().decode(),
            "DATABASE_URL": "sqlite:///" + str(Path(cls.directory.name) / "legacy.db"),
            "LEGACY_ORIGIN": ORIGIN,
            "LEGACY_ROOM_ID": str(ROOM_ID),
            "LEGACY_MEMBER_IDS": "1,2",
        }
        environment = patch.dict(os.environ, config)
        environment.start()
        cls.addClassCleanup(environment.stop)
        # Import only after replacing all runtime configuration with fixtures.
        import app as legacy

        cls.legacy = legacy
        cls.app = legacy.app
        if cls.app.config["SQLALCHEMY_DATABASE_URI"] != config["DATABASE_URL"]:
            raise RuntimeError("Legacy security tests require their isolated fixture database")
        cls.app.config.update(TESTING=True)
        legacy.limiter.enabled = False

    def setUp(self):
        legacy = self.legacy
        legacy.active_sessions.clear()
        legacy.connected_sockets.clear()
        legacy.subscribed_sockets.clear()
        legacy.user_last_message_time.clear()
        self.sockets = []
        with self.app.app_context():
            legacy.db.drop_all()
            legacy.db.create_all()
            digest = generate_password_hash(PASSWORD)
            legacy.db.session.add_all([
                legacy.User(id=1, username="member-a", password_hash=digest),
                legacy.User(id=2, username="member-b", password_hash=digest),
                legacy.User(id=3, username="unapproved", password_hash=digest),
                legacy.Room(id=ROOM_ID, name="Fixture conversation", pin="1234", created_by=1),
                legacy.Room(id=OTHER_ROOM, name="Other conversation", pin="5678", created_by=3),
            ])
            # One unapproved account has an existing membership, and one approved
            # account also has an unrelated-room membership. Neither grants access.
            legacy.db.session.add_all([
                legacy.RoomMember(room_id=ROOM_ID, user_id=1),
                legacy.RoomMember(room_id=ROOM_ID, user_id=2),
                legacy.RoomMember(room_id=ROOM_ID, user_id=3),
                legacy.RoomMember(room_id=OTHER_ROOM, user_id=1),
                legacy.RoomMember(room_id=OTHER_ROOM, user_id=3),
            ])
            self.add_history(ROOM_ID, HISTORY)
            self.add_history(OTHER_ROOM, OTHER_HISTORY)
            legacy.db.session.commit()

    def tearDown(self):
        for socket in self.sockets:
            if socket.is_connected():
                socket.disconnect()

    def add_history(self, room_id, text):
        legacy = self.legacy
        key = Fernet.generate_key()
        timestamp = datetime(2020, 1, 2, 3, 4, 5)
        key_record = legacy.RoomKey(
            room_id=room_id,
            key_value=legacy.master_cipher.encrypt(key).decode(),
            created_at=timestamp,
        )
        legacy.db.session.add(key_record)
        legacy.db.session.flush()
        packet = {"id": "legacy-packet-id", "sender": "member-b", "message": text}
        legacy.db.session.add(legacy.Message(
            room_id=room_id,
            sender="member-b",
            encrypted_content=Fernet(key).encrypt(json.dumps(packet).encode()).decode(),
            timestamp=timestamp,
            key_id=key_record.id,
        ))

    def login(self, username="member-a"):
        client = self.app.test_client()
        response = self.post(client, "/api/login", {"username": username, "password": PASSWORD})
        self.assertEqual(response.status_code, 200)
        return client

    def post(self, client, url, body=None):
        return client.post(url, json=body, headers={"Origin": ORIGIN})

    def socket(self, client, origin=ORIGIN):
        socket = self.legacy.socketio.test_client(
            self.app, flask_test_client=client, headers={"Origin": origin}
        )
        self.sockets.append(socket)
        return socket

    def join(self, socket):
        self.assertEqual(
            socket.emit("join", {"room_id": ROOM_ID}, callback=True),
            {"success": True},
        )

    def send(self, socket, text="Synthetic new message", **extra):
        return socket.emit(
            "send_message", {"room_id": ROOM_ID, "message": text, **extra}, callback=True
        )

    def state_counts(self):
        legacy = self.legacy
        with self.app.app_context():
            return tuple(
                model.query.count()
                for model in (
                    legacy.User, legacy.Room, legacy.RoomMember, legacy.RoomKey, legacy.Message
                )
            )

    def test_anonymous_history_and_socket_denied(self):
        client = self.app.test_client()
        for path in ("/api/history/10", "/api/history/11", "/api/session", "/api/rooms"):
            with self.subTest(path=path):
                self.assertEqual(client.get(path).status_code, 401)
        self.assertFalse(self.socket(client).is_connected())

    def test_third_account_with_existing_membership_denied(self):
        client = self.app.test_client()
        response = self.post(client, "/api/login", {"username": "unapproved", "password": PASSWORD})
        self.assertEqual(response.status_code, 401)
        self.assertFalse(self.socket(client).is_connected())
        # An old signed session format carries no server-issued session token.
        with client.session_transaction() as cookie:
            cookie["user_id"] = 3
            cookie["username"] = "unapproved"
        self.assertEqual(client.get("/api/history/10").status_code, 401)

    def test_fixed_room_and_membership_enforced_on_all_paths(self):
        client = self.login()
        self.assertEqual(client.get("/api/rooms").get_json(), [
            {"id": ROOM_ID, "name": "Fixture conversation"}
        ])
        self.assertEqual(client.get("/api/history/11").status_code, 403)
        rows = client.get("/api/history/10").get_json()
        self.assertEqual(rows[0]["message"], HISTORY)
        self.assertEqual(rows[0]["raw_time"], "2020-01-02T03:04:05Z")
        self.assertNotIn(OTHER_HISTORY, str(rows))
        socket = self.socket(client)
        self.assertTrue(socket.is_connected())
        initial = self.state_counts()
        for payload in ({"room_id": OTHER_ROOM}, {"room_id": "10"}, {}, None):
            with self.subTest(payload=payload):
                self.assertIn("error", socket.emit("join", payload, callback=True))
        self.assertIn("error", self.send(socket, room_id=OTHER_ROOM))
        self.assertIn("error", self.send(socket))  # Must subscribe first.
        self.assertEqual(self.state_counts(), initial)
        self.join(socket)

        # Membership is re-read even for an already authenticated session.
        with self.app.app_context():
            self.legacy.RoomMember.query.filter_by(room_id=ROOM_ID, user_id=1).delete()
            self.legacy.db.session.commit()
        self.assertEqual(client.get("/api/history/10").status_code, 401)
        self.assertFalse(socket.is_connected())
        self.assertEqual(self.post(
            self.app.test_client(), "/api/login",
            {"username": "member-a", "password": PASSWORD}
        ).status_code, 401)

    def test_server_sender_and_committed_stable_id_across_devices(self):
        a, a_other, b = self.login(), self.login(), self.login("member-b")
        sockets = [self.socket(client) for client in (a, a_other, b)]
        for socket in sockets:
            self.join(socket)
        sent = self.send(sockets[0], text="Synthetic <script> text 🤍", sender="member-b")
        self.assertTrue(sent["success"])
        for socket in sockets:
            packets = [event["args"][0] for event in socket.get_received() if event["name"] == "new_message"]
            self.assertEqual(len(packets), 1)
            self.assertEqual(packets[0]["sender"], "member-a")
            self.assertEqual(packets[0]["id"], sent["id"])
            self.assertEqual(packets[0]["message"], "Synthetic <script> text 🤍")
        rows = b.get("/api/history/10").get_json()
        self.assertEqual(rows[-1]["id"], sent["id"])
        self.assertEqual(rows[-1]["sender"], "member-a")
        legacy = self.legacy
        with self.app.app_context():
            stored = legacy.db.session.get(legacy.Message, sent["id"])
            self.assertNotIn("Synthetic", stored.encrypted_content)
            self.assertEqual(stored.sender, "member-a")
            self.assertEqual(stored.room_id, ROOM_ID)
            key = legacy.db.session.get(legacy.RoomKey, stored.key_id)
            decoded = json.loads(Fernet(legacy.master_cipher.decrypt(key.key_value.encode()))
                                 .decrypt(stored.encrypted_content.encode()))
            self.assertEqual(decoded["sender"], "member-a")
            self.assertEqual(decoded["message"], "Synthetic <script> text 🤍")

    def test_logout_revokes_cookie_and_all_sockets_for_that_session(self):
        client = self.login()
        sockets = [self.socket(client), self.socket(client)]
        other_device = self.socket(self.login())
        for socket in (*sockets, other_device):
            self.join(socket)
        cookie_name = self.app.config["SESSION_COOKIE_NAME"]
        stolen = client.get_cookie(cookie_name).value
        self.assertEqual(self.post(client, "/api/logout").status_code, 200)
        self.assertTrue(all(not socket.is_connected() for socket in sockets))
        self.assertTrue(other_device.is_connected())

        replay = self.app.test_client()
        replay.set_cookie(cookie_name, stolen)
        self.assertEqual(replay.get("/api/history/10").status_code, 401)
        self.assertFalse(self.socket(replay).is_connected())

    def test_expired_and_removed_members_receive_no_more_live_messages(self):
        client = self.login("member-b")
        socket = self.socket(client)
        self.join(socket)
        with client.session_transaction() as cookie:
            token = cookie["token"]
        self.legacy.active_sessions[token] = (2, time.monotonic() - 1)

        sender = self.socket(self.login())
        self.join(sender)
        self.assertTrue(self.send(sender)["success"])
        self.assertFalse(socket.is_connected())
        self.assertEqual(client.get("/api/history/10").status_code, 401)

        client = self.login("member-b")
        socket = self.socket(client)
        self.join(socket)
        with self.app.app_context():
            self.legacy.RoomMember.query.filter_by(room_id=ROOM_ID, user_id=2).delete()
            self.legacy.db.session.commit()
        self.legacy.user_last_message_time.clear()
        self.assertTrue(self.send(sender)["success"])
        self.assertFalse(socket.is_connected())
        self.assertEqual(client.get("/api/history/10").status_code, 401)

    def test_public_and_destructive_mutations_never_change_database(self):
        anonymous, owner, member = self.app.test_client(), self.login(), self.login("member-b")
        initial = self.state_counts()
        for client in (anonymous, owner, member):
            for path in ("/api/register", "/api/create_room", "/api/join_room"):
                with self.subTest(path=path):
                    self.assertEqual(self.post(client, path, {"pin": "1234"}).status_code, 403)
            self.assertEqual(client.delete("/api/delete_room/10", headers={"Origin": ORIGIN}).status_code, 403)
        self.assertEqual(self.state_counts(), initial)

    def test_exact_origin_and_session_cookie(self):
        client = self.app.test_client()
        credentials = {"username": "member-a", "password": PASSWORD}
        for foreign in (None, "http://localhost.evil.example", "null", "http://other.example"):
            headers = {} if foreign is None else {"Origin": foreign}
            self.assertEqual(client.post("/api/login", json=credentials, headers=headers).status_code, 403)
        logged_in = self.post(client, "/api/login", credentials)
        self.assertEqual(logged_in.status_code, 200)
        self.assertIn("HttpOnly", logged_in.headers["Set-Cookie"])
        self.assertIn("SameSite=Strict", logged_in.headers["Set-Cookie"])
        self.assertEqual(client.get("/api/history/10", headers={"Origin": "http://evil.example"}).status_code, 403)
        self.assertFalse(self.socket(client, "http://evil.example").is_connected())
        self.assertEqual(client.get("/api/history/10").headers["Cache-Control"], "no-store")
        handshake = client.get(
            "/socket.io/?EIO=4&transport=polling",
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(handshake.status_code, 400)
        shell = client.get("/")
        self.assertIn("script-src 'nonce-", shell.headers["Content-Security-Policy"])
        self.assertIn(b"sha384-", shell.data)
        self.assertNotIn(b"onclick=", shell.data)

    def test_login_throttle_does_not_block_sign_out(self):
        client = self.login()
        limiter = self.legacy.limiter
        limiter.reset()
        limiter.enabled = True
        try:
            credentials = {"username": "member-a", "password": "wrong-password"}
            for _ in range(10):
                self.assertEqual(self.post(client, "/api/login", credentials).status_code, 401)
            self.assertEqual(self.post(client, "/api/login", credentials).status_code, 429)
            self.assertEqual(client.get("/api/session").status_code, 200)
            self.assertEqual(self.post(client, "/api/logout").status_code, 200)
            self.assertEqual(client.get("/api/session").status_code, 401)
        finally:
            limiter.enabled = False
            limiter.reset()

    def test_invalid_messages_and_corrupt_latest_key_do_not_write(self):
        client = self.login()
        socket = self.socket(client)
        self.join(socket)
        initial = self.state_counts()
        for invalid in (None, "", "  ", ["bad"], "x" * (self.legacy.MAX_MESSAGE_BYTES + 1)):
            self.assertIn("error", self.send(socket, invalid))
        self.assertEqual(self.state_counts(), initial)
        with self.app.app_context():
            key = self.legacy.RoomKey.query.filter_by(room_id=ROOM_ID).first()
            key.key_value = "not-a-valid-wrapped-key"
            self.legacy.db.session.commit()
        self.assertIn("error", self.send(socket))
        self.assertEqual(self.state_counts(), initial)
        self.assertEqual(client.get("/api/history/10").get_json()[0]["id"], 1)

    def test_bad_configuration_fails_closed(self):
        for variable, value in (
            ("SECRET_KEY", ""),
            ("SECRET_KEY", "ghost_secret"),
            ("LEGACY_ORIGIN", "*"),
            ("LEGACY_ORIGIN", "http://example.com"),
            ("LEGACY_ORIGIN", "https://example.com/path"),
            ("LEGACY_MEMBER_IDS", "1,1"),
            ("LEGACY_MEMBER_IDS", "1,2,3"),
            ("LEGACY_ROOM_ID", ""),
            ("DATABASE_URL", ""),
        ):
            with self.subTest(variable=variable, value=value):
                environment = os.environ.copy()
                environment[variable] = value
                result = subprocess.run(
                    [sys.executable, "-c", "import app"],
                    env=environment, cwd=ROOT, capture_output=True, check=False,
                )
                self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
