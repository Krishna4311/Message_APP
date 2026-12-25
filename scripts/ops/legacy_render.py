"""Read only the required legacy settings through Render's documented GET API."""

import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, unquote
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from legacy_archive import CONFIG_NAMES, RecoveryError


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RecoveryError("Render redirected the request; credential forwarding was refused.")


class RenderHTTPError(RecoveryError):
    def __init__(self, status: int):
        self.status = status
        super().__init__(f"Render GET failed (HTTP {status}). Check resource ID, permissions or availability.")


class RenderClient:
    def __init__(self, token: str):
        if not token or any(char.isspace() for char in token):
            raise RecoveryError("A valid Render API token is required.")
        self._token = token
        self._opener = build_opener(ProxyHandler({}), NoRedirect())

    def get(self, path: str):
        request = Request(
            "https://api.render.com/v1/" + path,
            headers={"Authorization": f"Bearer {self._token}", "Accept": "application/json"},
            method="GET",
        )
        try:
            with self._opener.open(request, timeout=30) as response:
                return json.load(response)
        except HTTPError as error:
            raise RenderHTTPError(error.code) from None
        except (URLError, OSError, ValueError):
            raise RecoveryError("Render API request failed. Check network, TLS trust and API access.") from None

    def service_value(self, service_id: str, key: str, *, optional: bool = False) -> str | None:
        validate_id(service_id, "srv")
        if key not in CONFIG_NAMES:
            raise RecoveryError("Only the required legacy environment variables can be recovered.")
        # Render's OpenAPI spec defines the individual response as {key, value}.
        # Avoid collecting unrelated service credentials.
        try:
            entry = self.get(f"services/{service_id}/env-vars/{key}")
        except RenderHTTPError as error:
            if error.status == 404 and optional:
                return None
            raise
        if isinstance(entry, dict) and entry.get("key") == key and isinstance(entry.get("value"), str) and entry["value"]:
            return entry["value"]
        if optional and isinstance(entry, dict) and entry.get("key") == key and entry.get("value") == "":
            return None
        raise RecoveryError(f"{key} unavailable in direct service variables. Use the owner dashboard and manual mode.")

    def postgres_connection(self, postgres_id: str, service_url: str) -> str:
        validate_id(postgres_id, "dpg")
        info = self.get(f"postgres/{postgres_id}/connection-info")
        try:
            internal = parse_postgres_url(info["internalConnectionString"])
            external_url = info["externalConnectionString"]
            external = parse_postgres_url(external_url)
            service = parse_postgres_url(service_url)
            if service["host"] not in (internal["host"], external["host"]):
                raise ValueError()
            for field in ("dbname", "user", "password"):
                if service[field] != internal[field] or service[field] != external[field]:
                    raise ValueError()
        except (KeyError, ValueError, TypeError, RecoveryError):
            raise RecoveryError("Render database information does not match the legacy service DATABASE_URL. Verify it privately in the dashboard.") from None
        return external_url


def validate_id(value: str, prefix: str) -> None:
    if not re.fullmatch(prefix + r"-[A-Za-z0-9-]+", value):
        raise RecoveryError("Invalid Render resource ID.")


def parse_postgres_url(url: str) -> dict[str, str]:
    """Extract only connection fields; ignore query options supplied by the URL."""
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in ("postgres", "postgresql") or not parsed.hostname:
            raise ValueError()
        params = {
            "host": parsed.hostname,
            "port": str(parsed.port or 5432),
            "dbname": unquote(parsed.path.removeprefix("/")),
            "user": unquote(parsed.username or ""),
            "password": unquote(parsed.password or ""),
        }
        if not all(params.values()) or any("\x00" in value for value in params.values()):
            raise ValueError()
        # Never allow libpq's comma-separated multi-host connection syntax.
        if "," in params["host"] or "/" in params["host"] or "=" in params["dbname"] or "/" in params["dbname"]:
            raise ValueError()
    except (ValueError, AttributeError, TypeError):
        raise RecoveryError("A complete PostgreSQL connection URL is required.") from None
    return params
