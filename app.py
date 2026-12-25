"""Protected legacy application retained until a verified history migration."""

import json
import os
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from flask import Flask, g, jsonify, render_template, request, session
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from flask_socketio import SocketIO
from flask_sqlalchemy import SQLAlchemy
from gevent.lock import RLock
from sqlalchemy.exc import SQLAlchemyError
from werkzeug.security import check_password_hash


def required_setting(name):
    value = os.getenv(name)
    if not value:
        raise ValueError(f"Missing required setting: {name}")
    return value


def utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


secret_key = required_setting("SECRET_KEY")
if len(secret_key.encode()) < 32 or len(set(secret_key)) < 8:
    raise ValueError("SECRET_KEY must be a strong random secret of at least 32 bytes")

origin = required_setting("LEGACY_ORIGIN")
parsed_origin = urlsplit(origin)
if (
    not parsed_origin.hostname
    or parsed_origin.username is not None
    or parsed_origin.password is not None
    or parsed_origin.path
    or parsed_origin.query
    or parsed_origin.fragment
    or origin != f"{parsed_origin.scheme}://{parsed_origin.netloc}"
):
    raise ValueError("LEGACY_ORIGIN must be an exact origin")
# Accessing port validates its range, syntax and numeric form.
if parsed_origin.port == 0:
    raise ValueError("LEGACY_ORIGIN must have a valid port")
if parsed_origin.scheme != "https" and not (
    parsed_origin.scheme == "http"
    and parsed_origin.hostname in {"localhost", "127.0.0.1", "::1"}
):
    raise ValueError("LEGACY_ORIGIN must use HTTPS except on loopback")

try:
    room_id = int(required_setting("LEGACY_ROOM_ID"))
    member_ids = tuple(
        int(value) for value in required_setting("LEGACY_MEMBER_IDS").split(",")
    )
except ValueError:
    raise ValueError("Configure one legacy room and two member IDs") from None
if room_id <= 0 or len(member_ids) != 2 or len(set(member_ids)) != 2 or min(member_ids) <= 0:
    raise ValueError("Configure one legacy room and two distinct positive member IDs")

master_cipher = Fernet(required_setting("MASTER_KEY"))
database_url = required_setting("DATABASE_URL")
if database_url.startswith("postgres://"):
    database_url = database_url.replace("postgres://", "postgresql://", 1)

SESSION_SECONDS = 12 * 60 * 60
MAX_MESSAGE_BYTES = 16 * 1024
app = Flask(__name__)
app.config.update(
    SECRET_KEY=secret_key,
    SQLALCHEMY_DATABASE_URI=database_url,
    SQLALCHEMY_TRACK_MODIFICATIONS=False,
    SQLALCHEMY_ENGINE_OPTIONS={"hide_parameters": True},
    SESSION_COOKIE_NAME="message_grid_session",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SECURE=parsed_origin.scheme == "https",
    SESSION_COOKIE_SAMESITE="Strict",
    PERMANENT_SESSION_LIFETIME=timedelta(seconds=SESSION_SECONDS),
    SESSION_REFRESH_EACH_REQUEST=False,
    MAX_CONTENT_LENGTH=64 * 1024,
)

db = SQLAlchemy(app)
socketio = SocketIO(
    app, async_mode="gevent", cors_allowed_origins=[origin],
    max_http_buffer_size=64 * 1024,
)
limiter = Limiter(
    get_remote_address,
    app=app,
    storage_uri="memory://",
)

# Legacy containment uses the existing single-worker deployment. Sessions are
# deliberately invalid after a worker restart, including any old signed cookie.
# Authorization always re-checks the configured members against the database.
state_lock = RLock()
active_sessions = {}
connected_sockets = {}
subscribed_sockets = set()
user_last_message_time = {}


class User(db.Model):
    __tablename__ = "users"
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(50), unique=True, nullable=False)
    password_hash = db.Column(db.String(256), nullable=False)


class Room(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(50))
    pin = db.Column(db.String(20))  # Historical field retained for migration.
    created_by = db.Column(db.Integer, nullable=False)


class RoomKey(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    room_id = db.Column(db.Integer, db.ForeignKey("room.id"), nullable=False)
    key_value = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.DateTime, default=utc_now)


class RoomMember(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    room_id = db.Column(db.Integer, db.ForeignKey("room.id"), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), nullable=False)


class Message(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    room_id = db.Column(db.Integer, nullable=False)
    sender = db.Column(db.String(50), nullable=False)
    encrypted_content = db.Column(db.Text, nullable=False)
    timestamp = db.Column(db.DateTime, default=utc_now)
    key_id = db.Column(db.Integer, db.ForeignKey("room_key.id"), nullable=False)

    def to_dict(self):
        result = {
            "id": self.id,
            "room_id": self.room_id,
            "sender": self.sender,
            "raw_time": self.timestamp.isoformat() + "Z" if self.timestamp else None,
            "date": self.timestamp.strftime("%Y-%m-%d") if self.timestamp else None,
        }
        try:
            key_record = db.session.get(RoomKey, self.key_id)
            if not key_record or key_record.room_id != self.room_id:
                raise ValueError("Missing or mismatched room key")
            raw_key = master_cipher.decrypt(key_record.key_value.encode())
            packet = json.loads(Fernet(raw_key).decrypt(self.encrypted_content.encode()))
            if not isinstance(packet, dict) or not isinstance(packet.get("message"), str):
                raise ValueError("Invalid message packet")
            result["message"] = packet["message"]
        except (InvalidToken, ValueError, TypeError, AttributeError):
            result.update(sender="System", message="[Message could not be decrypted]")
        return result


def member_user(user_id):
    """A configured account must also have an existing membership."""
    if user_id not in member_ids:
        return None
    return (
        User.query.join(RoomMember, RoomMember.user_id == User.id)
        .join(Room, Room.id == RoomMember.room_id)
        .filter(User.id == user_id, Room.id == room_id)
        .first()
    )


def revoke_session(token):
    """Called while holding the state lock."""
    active_sessions.pop(token, None)
    sockets = [
        sid for sid, socket_token in connected_sockets.items() if socket_token == token
    ]
    for sid in sockets:
        connected_sockets.pop(sid, None)
        subscribed_sockets.discard(sid)
        socketio.server.disconnect(sid, namespace="/")


def user_for_token(token):
    """Called while holding the state lock."""
    if not isinstance(token, str):
        return None
    record = active_sessions.get(token)
    if record is None:
        return None
    user_id, expires_at = record
    if expires_at <= time.monotonic():
        revoke_session(token)
        return None
    user = member_user(user_id)
    if user is None:
        revoke_session(token)
    return user


def current_user():
    with state_lock:
        return user_for_token(session.get("token"))


def unauthorized():
    return jsonify({"error": "Unauthorized"}), 401


@app.before_request
def check_origin():
    supplied = request.headers.get("Origin")
    if supplied is not None and supplied != origin:
        return jsonify({"error": "Invalid origin"}), 403
    if request.method in {"POST", "PUT", "PATCH", "DELETE"} and supplied != origin:
        return jsonify({"error": "Invalid origin"}), 403


@app.after_request
def secure_response(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    restrictions = "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'"
    nonce = getattr(g, "script_nonce", None)
    if nonce:
        socket_origin = f"{'wss' if parsed_origin.scheme == 'https' else 'ws'}://{parsed_origin.netloc}"
        restrictions += (
            f"; default-src 'self'; script-src 'nonce-{nonce}'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src https://fonts.gstatic.com; "
            f"connect-src 'self' {socket_origin}"
        )
    else:
        restrictions += "; default-src 'none'"
    response.headers["Content-Security-Policy"] = restrictions
    return response


@app.errorhandler(SQLAlchemyError)
def database_error(_error):
    db.session.rollback()
    app.logger.error("Legacy database operation failed")
    return jsonify({"error": "Server error"}), 500


@app.route("/")
def index():
    g.script_nonce = secrets.token_urlsafe(24)
    return render_template("chat.html", script_nonce=g.script_nonce)


@app.route("/api/register", methods=["POST"])
@app.route("/api/create_room", methods=["POST"])
@app.route("/api/join_room", methods=["POST"])
@app.route("/api/delete_room/<int:unused_room_id>", methods=["DELETE"])
def disabled_mutation(unused_room_id=None):
    return jsonify({"error": "This operation is disabled"}), 403


@app.route("/api/login", methods=["POST"])
@limiter.limit("10 per minute")
def login():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid credentials"}), 400

    username = data.get("username")
    password = data.get("password")
    if (
        not isinstance(username, str)
        or not 0 < len(username) <= 50
        or not isinstance(password, str)
        or not 0 < len(password) <= 1024
    ):
        return jsonify({"error": "Invalid credentials"}), 400

    user = User.query.filter(User.username == username, User.id.in_(member_ids)).first()
    try:
        valid_credentials = (
            user is not None
            and member_user(user.id) is not None
            and check_password_hash(user.password_hash, password)
        )
    except (ValueError, TypeError):
        valid_credentials = False
    if not valid_credentials:
        return jsonify({"error": "Invalid credentials"}), 401

    with state_lock:
        # A new successful login revokes any previous session in this browser.
        old_token = session.get("token")
        if isinstance(old_token, str):
            revoke_session(old_token)
        now = time.monotonic()
        for token, (_, deadline) in list(active_sessions.items()):
            if deadline <= now:
                revoke_session(token)
        token = secrets.token_urlsafe(32)
        active_sessions[token] = (user.id, now + SESSION_SECONDS)
        session.clear()
        session.permanent = True
        session["token"] = token
    return jsonify({"user_id": user.id, "username": user.username})


@app.route("/api/session")
def get_session():
    user = current_user()
    if not user:
        return unauthorized()
    return jsonify({"user_id": user.id, "username": user.username})


@app.route("/api/logout", methods=["POST"])
def logout():
    with state_lock:
        token = session.get("token")
        if isinstance(token, str):
            revoke_session(token)
        session.clear()
    return jsonify({"success": True})


@app.route("/api/rooms")
def get_rooms():
    if not current_user():
        return unauthorized()
    room = db.session.get(Room, room_id)
    return jsonify([{"id": room.id, "name": room.name}])


@app.route("/api/history/<int:requested_room_id>")
def get_history(requested_room_id):
    if not current_user():
        return unauthorized()
    if requested_room_id != room_id:
        return jsonify({"error": "Forbidden"}), 403

    messages = (
        Message.query.filter_by(room_id=room_id)
        .order_by(Message.id.desc())
        .limit(50)
        .all()
    )
    return jsonify([message.to_dict() for message in reversed(messages)])


def get_or_create_active_key():
    latest_key = (
        RoomKey.query.filter_by(room_id=room_id)
        .order_by(RoomKey.created_at.desc(), RoomKey.id.desc())
        .first()
    )
    now = utc_now()
    if latest_key:
        # Verify the existing history key before creating any new key.
        raw_key = master_cipher.decrypt(latest_key.key_value.encode())
        Fernet(raw_key)
        if latest_key.created_at and now - latest_key.created_at <= timedelta(hours=24):
            return latest_key, raw_key

    raw_key = Fernet.generate_key()
    new_key = RoomKey(
        room_id=room_id,
        key_value=master_cipher.encrypt(raw_key).decode(),
        created_at=now,
    )
    db.session.add(new_key)
    db.session.flush()
    return new_key, raw_key


@socketio.on("connect")
def on_socket_connect(auth=None):
    supplied = request.headers.get("Origin")
    if supplied is not None and supplied != origin:
        return False
    token = session.get("token")
    with state_lock:
        if not user_for_token(token):
            return False
        connected_sockets[request.sid] = token
    return True


@socketio.on("disconnect")
def on_socket_disconnect(reason=None):
    with state_lock:
        connected_sockets.pop(request.sid, None)
        subscribed_sockets.discard(request.sid)


def authorized_socket_user():
    token = connected_sockets.get(request.sid)
    return user_for_token(token)


def valid_socket_room(data):
    return (
        isinstance(data, dict)
        and type(data.get("room_id")) is int
        and data["room_id"] == room_id
    )


@socketio.on("join")
def on_join(data=None):
    with state_lock:
        if not authorized_socket_user():
            return {"error": "Unauthorized"}
        if not valid_socket_room(data):
            return {"error": "Forbidden"}
        subscribed_sockets.add(request.sid)
        return {"success": True}


@socketio.on("send_message")
def handle_send(data=None):
    # The lock also serializes key rotation and fanout against session logout
    # within the single legacy worker. A room or sender supplied by the client
    # is never used as the authority for either persistence or dissemination.
    with state_lock:
        user = authorized_socket_user()
        if not user:
            return {"error": "Unauthorized"}
        if not valid_socket_room(data) or request.sid not in subscribed_sockets:
            return {"error": "Forbidden"}
        text = data.get("message")
        if not isinstance(text, str) or not text.strip():
            return {"error": "Invalid message"}
        try:
            if len(text.encode("utf-8")) > MAX_MESSAGE_BYTES:
                return {"error": "Message is too long"}
        except UnicodeEncodeError:
            return {"error": "Invalid message"}

        now = time.monotonic()
        if now - user_last_message_time.get(user.id, float("-inf")) < 0.1:
            return {"error": "Please wait before sending another message"}
        try:
            key, raw_key = get_or_create_active_key()
            timestamp = utc_now()
            packet = {
                "id": str(uuid.uuid4()),
                "room_id": room_id,
                "sender": user.username,
                "message": text,
                "time": timestamp.strftime("%I:%M %p"),
                "date": timestamp.strftime("%Y-%m-%d"),
                "raw_time": timestamp.isoformat() + "Z",
            }
            encrypted_content = Fernet(raw_key).encrypt(json.dumps(packet).encode())
            message = Message(
                room_id=room_id,
                sender=user.username,
                encrypted_content=encrypted_content.decode(),
                timestamp=timestamp,
                key_id=key.id,
            )
            db.session.add(message)
            db.session.flush()
            message_id = message.id
            db.session.commit()
        except (SQLAlchemyError, InvalidToken, ValueError):
            db.session.rollback()
            app.logger.error("Legacy message write failed")
            return {"error": "Message could not be saved"}

        user_last_message_time[user.id] = now
        packet["id"] = message_id
        for sid in list(subscribed_sockets):
            # Membership and session validity are checked before every delivery.
            token = connected_sockets.get(sid)
            if user_for_token(token):
                socketio.emit("new_message", packet, to=sid, namespace="/")
        return {"success": True, "id": message_id}


@socketio.on_error_default
def socket_error(_error):
    db.session.rollback()
    app.logger.error("Legacy socket operation failed")
    return {"error": "Server error"}


def start_app():
    socketio.run(app, debug=False, host="127.0.0.1", port=5000)


if __name__ == "__main__":
    start_app()
