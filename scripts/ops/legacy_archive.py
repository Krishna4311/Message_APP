"""Local encrypted preservation of legacy secrets and PostgreSQL snapshots."""

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import tempfile

from cryptography.exceptions import InvalidTag
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt


class RecoveryError(Exception):
    """An error safe to display without revealing recovered data."""


MAGIC = b"MESSAGE_GRID_LEGACY_V1\x00"
SALT_SIZE = 16
NONCE_SIZE = 12
HEADER_SIZE = len(MAGIC) + SALT_SIZE + NONCE_SIZE
CONFIG_NAMES = ("MASTER_KEY", "DATABASE_URL", "SECRET_KEY", "PYTHON_VERSION", "BROKER_URL", "MQTT_USER", "MQTT_PASS")


def validate_master_key(value: str) -> str:
    try:
        Fernet(value.encode("ascii"))
    except (ValueError, UnicodeError, AttributeError):
        raise RecoveryError("The recovered MASTER_KEY is not a valid Fernet key.") from None
    return value


def archive_key(password: str, salt: bytes) -> bytes:
    if not password:
        raise RecoveryError("An archive passphrase is required.")
    return Scrypt(salt=salt, length=32, n=2**17, r=8, p=1).derive(password.encode("utf-8"))


def validate_config(config: dict, master_key: str) -> None:
    if (not isinstance(config, dict) or config.get("MASTER_KEY") != master_key or
            any(name not in CONFIG_NAMES or not isinstance(value, str) or not value
                for name, value in config.items())):
        raise RecoveryError("Invalid legacy runtime configuration archive.")


def archive_kind(dump: bytes, config: dict | None) -> str:
    if dump:
        return "postgres"
    if config is not None:
        return "config"
    return "key"


def seal(password: str, master_key: str, dump: bytes = b"", report: dict | None = None,
         config: dict | None = None) -> bytes:
    if dump and (not dump.startswith(b"PGDMP") or not isinstance(report, dict)):
        raise RecoveryError("A valid PostgreSQL snapshot and source verification report are required.")
    if config is not None:
        validate_config(config, master_key)
        if dump:
            raise RecoveryError("Runtime configuration must be stored in its own encrypted archive.")
    meta = {
        "format": 1,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "kind": archive_kind(dump, config),
        "master_key": validate_master_key(master_key),
        "sha256": hashlib.sha256(dump).hexdigest(),
        "verification": report,
        "configuration": config,
    }
    encoded = json.dumps(meta, sort_keys=True).encode("utf-8")
    salt, nonce = os.urandom(SALT_SIZE), os.urandom(NONCE_SIZE)
    header = MAGIC + salt + nonce
    plaintext = struct.pack(">Q", len(encoded)) + encoded + dump
    return header + AESGCM(archive_key(password, salt)).encrypt(nonce, plaintext, header)


def unseal(password: str, archive: bytes) -> tuple[dict, bytes]:
    if len(archive) < HEADER_SIZE + 16 or not archive.startswith(MAGIC):
        raise RecoveryError("Unsupported or damaged legacy archive.")
    salt = archive[len(MAGIC):len(MAGIC) + SALT_SIZE]
    nonce = archive[HEADER_SIZE - NONCE_SIZE:HEADER_SIZE]
    try:
        plaintext = AESGCM(archive_key(password, salt)).decrypt(
            nonce, archive[HEADER_SIZE:], archive[:HEADER_SIZE]
        )
        size = struct.unpack(">Q", plaintext[:8])[0]
        if size == 0 or size > len(plaintext) - 8:
            raise ValueError()
        meta = json.loads(plaintext[8:8 + size])
        dump = plaintext[8 + size:]
        validate_master_key(meta["master_key"])
        config = meta.get("configuration")
        if meta["format"] != 1 or meta["kind"] != archive_kind(dump, config):
            raise ValueError()
        if config is not None:
            validate_config(config, meta["master_key"])
            if dump:
                raise ValueError()
        if hashlib.sha256(dump).hexdigest() != meta["sha256"]:
            raise ValueError()
        if dump and (not dump.startswith(b"PGDMP") or not isinstance(meta["verification"], dict)):
            raise ValueError()
    except (InvalidTag, ValueError, KeyError, TypeError, struct.error, UnicodeError):
        raise RecoveryError("Archive authentication or integrity check failed.") from None
    return meta, dump


def read_private_file(path: Path) -> bytes:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise RecoveryError("Private input must be a regular file owned by you with mode 0600 or stricter.")
            return stream.read()
    except OSError:
        raise RecoveryError("Unable to open protected input file.") from None


def write_archive(path: Path, archive: bytes) -> None:
    """Publish only complete authenticated ciphertext, never overwrite a backup."""
    temporary = None
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(prefix=".legacy-", dir=path.parent)
        with os.fdopen(fd, "wb") as stream:
            stream.write(archive)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    except FileExistsError:
        raise RecoveryError("Backup already exists. Choose a new output filename.") from None
    except OSError:
        raise RecoveryError("Unable to write the encrypted backup.") from None
    finally:
        if temporary is not None:
            os.unlink(temporary)
