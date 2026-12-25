"""Owner-only target operations. No provider access until explicitly invoked."""
import base64
from contextlib import closing
from datetime import datetime, timezone
from getpass import getpass
import hashlib
import io
import json
import os
from pathlib import Path
import ssl
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen, HTTPRedirectHandler, build_opener
from uuid import UUID
import zipfile

import psycopg2
from psycopg2.extensions import parse_dsn
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from legacy_archive import RecoveryError, archive_key, read_private_file, write_archive
from legacy_postgres import pg_environment, run_postgres

ROOM = '00000000-0000-4000-8000-000000000001'
NIL = '00000000-0000-0000-0000-000000000000'
MAGIC = b'MESSAGE_GRID_TARGET_V1\0'
TABLES = ('private.members', 'private.devices', 'private.pin_credentials',
          'public.room', 'public.messages', 'public.room_key_checks', 'public.receipts',
          'private.voice_budget', 'public.audio_assets')
EMPTY_TABLES = tuple(t for t in TABLES if t not in ('public.room', 'private.voice_budget')) + (
    'private.unlock_grants', 'private.pin_attempts', 'private.push_subscriptions',
    'private.push_outbox', 'auth.users', 'auth.identities', 'auth.sessions')


class OpsError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise OpsError(message)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def private_json(path):
    return json.loads(read_private_file(Path(path)))


def secret(path, prompt):
    value = read_private_file(Path(path)).decode().rstrip('\r\n') if path else getpass(prompt)
    require(bool(value), 'A secret is required.')
    return value


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Target:
    def __init__(self, config, local_only=False):
        self.api = config['api_url'].rstrip('/')
        self.key = config['service_role_key']
        self.params = parse_dsn(config['database_url'])
        api = urlsplit(self.api)
        host = self.params.get('host', '')
        local = api.hostname in ('localhost', '127.0.0.1')
        require(not api.path and not api.query and not api.fragment and not api.username,
                'Use the exact Supabase API origin.')
        require(not local_only or local, 'Restore requires a fresh loopback Supabase instance.')
        if local:
            require(api.scheme == 'http' and host in ('localhost', '127.0.0.1') and
                    api.port and int(self.params.get('port', 5432)) == api.port + 1,
                    'Local database and API ports must refer to the same stack.')
        else:
            ref = (api.hostname or '').removesuffix('.supabase.co')
            require(api.scheme == 'https' and api.hostname == f'{ref}.supabase.co' and '.' not in ref and
                    (host == f'db.{ref}.supabase.co' or
                     (host.endswith('.pooler.supabase.com') and self.params.get('user') == f'postgres.{ref}' and
                      self.params.get('port') == '5432')),
                    'Use a matching Supabase project API and direct/session PostgreSQL connection.')
            root_cert = self.params.get('sslrootcert') or ssl.get_default_verify_paths().cafile
            require(bool(root_cert), 'Configure a trusted PostgreSQL TLS root certificate.')
            self.params.update(sslmode='verify-full', sslrootcert=root_cert)
        allowed = {'host', 'port', 'dbname', 'user', 'password', 'sslmode', 'sslrootcert'}
        require(set(self.params) <= allowed, 'Unsupported PostgreSQL connection options.')
        self.params.update(connect_timeout='15', options='-c timezone=UTC')
        self.opener = build_opener(NoRedirect())

    def connect(self, read_only=True):
        conn = psycopg2.connect(**self.params)
        conn.set_session(readonly=read_only, isolation_level='REPEATABLE READ' if read_only else 'READ COMMITTED')
        return conn

    def request(self, path, method='GET', data=None, content_type='application/json'):
        headers = {'apikey': self.key, 'Authorization': f'Bearer {self.key}', 'Content-Type': content_type}
        request = Request(self.api + path, data=data, headers=headers, method=method)
        with self.opener.open(request, timeout=90) as response:
            return response.read()

    def admin_create(self, account):
        data = {k: account[k] for k in ('email', 'password')}
        if 'id' in account:
            data['id'] = account['id']
        data['email_confirm'] = True
        result = json.loads(self.request('/auth/v1/admin/users', 'POST', canonical(data)))
        return str(UUID(result['id']))

    def voice(self, path, data=None):
        route = '/storage/v1/object/voice/' + quote(path, safe='/')
        return self.request(route, 'POST' if data is not None else 'GET', data, 'application/octet-stream')


def query(conn, sql, args=None):
    with conn.cursor() as cur:
        cur.execute(sql, args)
        return cur.fetchall() if cur.description else None


def rows(conn, table):
    return [r[0] for r in query(conn, f'SELECT row_to_json(t) FROM {table} t ORDER BY row_to_json(t)::text')]


def versions(conn):
    return [r[0] for r in query(conn, 'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version')]


def mappings(conn):
    return [dict(zip(('id', 'email'), r)) for r in query(conn, 'SELECT id::text,email FROM auth.users ORDER BY id')]


def manifest_rows(conn):
    return {table: {'count': len(data), 'sha256': digest(canonical(data))}
            for table in TABLES for data in [rows(conn, table)]}


def storage_index(conn):
    require(query(conn, "SELECT public FROM storage.buckets WHERE id='voice'") == [(False,)],
            'The voice bucket must exist and be private.')
    return [dict(zip(('path', 'size', 'id', 'updated_at'), r)) for r in query(conn,
        "SELECT name,(metadata->>'size')::bigint,id::text,updated_at::text FROM storage.objects WHERE bucket_id='voice' ORDER BY name")]


def validate_objects(conn, index):
    sizes = {obj['path']: obj['size'] for obj in index}
    assets = {r[0]: (r[1], r[2]) for r in query(conn, 'SELECT object_path,state,ciphertext_size FROM public.audio_assets')}
    require(all(path in assets for path in sizes), 'Unexpected orphan voice object. Resolve privately before backup.')
    require(all(state != 'ready' or sizes.get(path) == size for path, (state, size) in assets.items()),
            'A committed voice object is missing or has an unexpected size.')
    for path in sizes:
        require(path == ROOM + '/' + str(UUID(path.split('/')[-1])), 'Unexpected voice object path.')


def snapshot(conn, target, verify_key):
    schema = versions(conn)
    require(schema == ['20261222000100', '20261222000200', '20261222000300'],
            'Unsupported migration version. Review backup table coverage before continuing.')
    members = rows(conn, 'private.members')
    identities = mappings(conn)
    require(len(members) == len(identities) == 2 and {m['user_id'] for m in members} == {a['id'] for a in identities}
            and all(a['email'] for a in identities), 'Expected exactly two mapped Auth identities.')
    table_manifest = manifest_rows(conn)
    index = storage_index(conn)
    validate_objects(conn, index)
    snapshot_id = query(conn, 'SELECT pg_export_snapshot()')[0][0]
    dump = run_postgres(['pg_dump', '--format=custom', '--data-only', '--no-owner', '--no-acl',
                         '--snapshot=' + snapshot_id] + [f'--table={t}' for t in TABLES], pg_environment(target.params))
    objects = {}
    for obj in index:
        content = target.voice(obj['path'])
        require(len(content) == obj['size'], 'Voice object size changed during backup.')
        obj['sha256'] = digest(content)
        objects[obj['path']] = content
    with closing(target.connect()) as recent:
        require(manifest_rows(recent) == table_manifest and mappings(recent) == identities and versions(recent) == schema and
                storage_index(recent) == [{k: v for k, v in o.items() if k != 'sha256'} for o in index],
                'Source changed during backup. Retry in a quiet window.')
    samples = verify_decryption(conn, objects, verify_key)
    meta = {'format': 1, 'created_at': datetime.now(timezone.utc).isoformat(), 'schema': schema,
            'tables': table_manifest, 'identities': identities, 'objects': index,
            'dump_sha256': digest(dump), 'samples': samples}
    return meta, dump, objects


def decode64(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))


def verify_decryption(conn, objects, code):
    checks = rows(conn, 'public.room_key_checks')
    messages = rows(conn, 'public.messages')
    if not checks and not messages:
        return {'check': 0, 'text': 0, 'audio': 0}
    require(bool(code), 'A recovery code is required for sample decryption.')
    label, encoded, checksum = code.strip().split('.')
    raw = decode64(encoded)
    require(label == 'MG1' and len(raw) == 32 and hashlib.sha256(raw).digest()[:4] == decode64(checksum),
            'Invalid recovery code.')
    keys = {purpose: AESGCM(HKDF(algorithm=SHA256(), length=32, salt=f'MESSAGE_GRID/room/v1/{ROOM}'.encode(),
              info=f'MESSAGE_GRID/aes-gcm/{purpose}/key/1'.encode()).derive(raw)) for purpose in ('check', 'text', 'audio')}
    def decrypt(purpose, msg, sender, kind, iv, ct):
        return keys[purpose].decrypt(iv, ct, canonical(['MESSAGE_GRID', 1, 1, ROOM, msg, sender, kind, purpose]))
    def field(value):
        return bytes.fromhex(value.removeprefix('\\x'))
    require(len(checks) == 1 and checks[0]['key_version'] == checks[0]['encryption_version'] == 1,
            'Unsupported room key version.')
    check = checks[0]
    require(decrypt('check', NIL, NIL, 'check', field(check['iv']), field(check['ciphertext'])) == b'MESSAGE_GRID/key-check/v1',
            'Room recovery key check failed.')
    results = {'check': 1, 'text': 0, 'audio': 0}
    for kind in ('text', 'audio'):
        sample = next((m for m in messages if m['kind'] == kind), None)
        if sample is None:
            continue
        require(sample['key_version'] == sample['encryption_version'] == 1, 'Unsupported message key version.')
        payload = json.loads(decrypt('text', sample['id'], sample['sender_id'], kind, field(sample['iv']), field(sample['ciphertext'])))
        require(payload['type'] == kind, 'Message payload type mismatch.')
        if kind == 'audio':
            require(payload['assetId'] == sample['audio_id'], 'Voice asset identity mismatch.')
            voice = decrypt('audio', sample['id'], sample['sender_id'], kind, decode64(payload['iv']), objects[ROOM + '/' + payload['assetId']])
            require(len(voice) == payload['bytes'], 'Voice plaintext size mismatch.')
        results[kind] = 1
    return results


def seal(path, password, meta, dump, objects):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_STORED) as archive:
        archive.writestr('manifest.json', canonical(meta))
        archive.writestr('database.dump', dump)
        for name, content in objects.items():
            archive.writestr('voice/' + name, content)
    salt, nonce = os.urandom(16), os.urandom(12)
    header = MAGIC + salt + nonce
    write_archive(Path(path), header + AESGCM(archive_key(password, salt)).encrypt(nonce, buf.getvalue(), header))


def unseal(path, password):
    archive = read_private_file(Path(path))
    require(archive.startswith(MAGIC), 'Invalid target archive format.')
    offset = len(MAGIC)
    header = archive[:offset + 28]
    contents = AESGCM(archive_key(password, header[offset:offset + 16])).decrypt(header[-12:], archive[len(header):], header)
    with zipfile.ZipFile(io.BytesIO(contents)) as bundle:
        meta = json.loads(bundle.read('manifest.json'))
        dump = bundle.read('database.dump')
        require(meta['format'] == 1 and dump.startswith(b'PGDMP') and digest(dump) == meta['dump_sha256'], 'Database checksum failed.')
        objects = {obj['path']: bundle.read('voice/' + obj['path']) for obj in meta['objects']}
        for obj in meta['objects']:
            content = objects[obj['path']]
            require(len(content) == obj['size'] and digest(content) == obj['sha256'], 'Voice checksum failed.')
        require(set(bundle.namelist()) == {'manifest.json', 'database.dump'} | {'voice/' + p for p in objects}, 'Unexpected archive contents.')
    return meta, dump, objects


def assert_fresh(conn, expected_versions):
    require(versions(conn) == expected_versions, 'Target schema migration version differs.')
    require(all(query(conn, f'SELECT count(*) FROM {table}')[0][0] == 0 for table in EMPTY_TABLES),
            'Target is not fresh. Existing identities and history are preserved.')
    require(not storage_index(conn), 'Target voice bucket is not empty.')
    require(query(conn, 'SELECT id::text,next_seq FROM public.room') == [(ROOM, 1)], 'Target room seed differs.')


def report(meta):
    print('Verified database table counts and complete row hashes (including IDs and timestamps):')
    for table, info in meta['tables'].items():
        print(f'  {table}: {info["count"]}')
    print(f'Voice objects: {len(meta["objects"])}; decryption samples: {meta["samples"]}')


def safe_cli(function):
    try:
        function()
    except Exception as exc:
        # Never print SQL diagnostics, HTTP bodies, URLs, account data or secrets.
        print(str(exc) if isinstance(exc, (OpsError, RecoveryError)) else 'Operation failed. Check private configuration, credentials, database tools, or archive integrity.', file=__import__('sys').stderr)
        raise SystemExit(1) from None
