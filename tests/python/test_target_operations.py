"""Destructive synthetic drill only on the explicitly disposable E2E project."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
from uuid import uuid4
from urllib.request import Request, urlopen
import wave

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts' / 'ops'))
from target_ops import Target, ROOM, NIL, canonical, query, mappings, digest, unseal
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

STACK = Path('/tmp/message-grid-e2e-stack')
CONTAINER = 'supabase_db_message-grid-e2e'


def guarded_reset():
    label = subprocess.check_output(['docker', 'inspect', '--format',
        '{{index .Config.Labels "com.supabase.cli.project"}}|{{index .Config.Labels "com.supabase.cli.workdir"}}', CONTAINER], text=True).strip()
    assert label == f'message-grid-e2e|{STACK}'
    count = subprocess.check_output(['docker', 'exec', CONTAINER, 'psql', '-U', 'postgres', '-Atc',
        "SELECT count(*) FROM auth.users WHERE email IS NULL OR email !~ '^e2e-[abc]-[0-9a-f]+@example[.]invalid$'"], text=True).strip()
    assert count == '0'
    subprocess.run([str(ROOT / 'node_modules/.bin/supabase'), 'db', 'reset', '--local'], cwd=STACK,
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print('Disposable synthetic database reset', flush=True)


def protected(path, value):
    with path.open('x') as f:
        os.chmod(path, 0o600)
        f.write(value)
    return str(path)


def command(name, *args, success=True):
    result = subprocess.run([sys.executable, str(ROOT / 'scripts' / name), *args])
    assert (result.returncode == 0) == success, name


def enc64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip('=')


def main():
    status = json.loads((STACK / 'status.json').read_text())
    assert status['API_URL'] in ('http://127.0.0.1:55321', 'http://localhost:55321')
    assert ':55322/' in status['DB_URL']
    config = {'api_url': status['API_URL'], 'database_url': status['DB_URL'], 'service_role_key': status['SERVICE_ROLE_KEY']}
    guarded_reset()
    accounts = [{'slot': slot, 'display_name': f'Synthetic {slot}', 'email': f'e2e-{slot.lower()}-{secrets.token_hex(8)}@example.invalid',
                 'password': secrets.token_urlsafe(24)} for slot in ('A', 'B')]
    target = Target(config, local_only=True)
    def authenticate(account, password):
        return json.loads(target.request('/auth/v1/token?grant_type=password', 'POST',
                          canonical({'email': account['email'], 'password': password})))
    def user_request(token, route, body=None):
        request = Request(target.api + route, data=None if body is None else canonical(body),
                          headers={'apikey': status['ANON_KEY'], 'Authorization': 'Bearer ' + token,
                                   'Origin': 'http://127.0.0.1:4180', 'Content-Type': 'application/json'})
        with urlopen(request, timeout=30) as response:
            return json.load(response)
    for account in accounts:
        account['pin'] = str(secrets.randbelow(900000) + 100000)
    with tempfile.TemporaryDirectory(prefix='message-grid-target-test-') as work:
        path = Path(work)
        provision = protected(path/'provision.json', json.dumps({**config, 'accounts': accounts}))
        command('provision-users.py', '--config', provision)
        with target.connect() as conn:
            assert not mappings(conn)
        command('provision-users.py', '--config', provision, '--apply')
        command('provision-users.py', '--config', provision, '--apply')
        conflict = protected(path/'conflict.json', json.dumps({**config, 'accounts': [{**accounts[0], 'display_name': 'Conflicting'}, accounts[1]]}))
        command('provision-users.py', '--config', conflict, '--apply', success=False)
        for account in accounts:
            login = authenticate(account, account['password'])
            assert user_request(login['access_token'], '/functions/v1/unlock',
                {'action':'enroll', 'pin':account['pin'], 'password':account['password']})['code'] == 'unlocked'
        raw = secrets.token_bytes(32)
        recovery = protected(path/'recovery', f'MG1.{enc64(raw)}.{enc64(hashlib.sha256(raw).digest()[:4])}')
        passphrase = protected(path/'passphrase', secrets.token_urlsafe(32))
        source = protected(path/'source.json', json.dumps(config))
        archive = str(path/'target.backup')
        keys = {p: AESGCM(HKDF(algorithm=SHA256(), length=32, salt=f'MESSAGE_GRID/room/v1/{ROOM}'.encode(),
                  info=f'MESSAGE_GRID/aes-gcm/{p}/key/1'.encode()).derive(raw)) for p in ('check', 'text', 'audio')}
        def encrypt(purpose, message_id, sender, kind, data):
            iv = secrets.token_bytes(12)
            return iv, keys[purpose].encrypt(iv, data, canonical(['MESSAGE_GRID',1,1,ROOM,message_id,sender,kind,purpose]))
        with target.connect(read_only=False) as conn:
            a, b = [r[0] for r in query(conn, 'SELECT user_id::text FROM private.members ORDER BY slot')]
            iv, ct = encrypt('check', NIL, NIL, 'check', b'MESSAGE_GRID/key-check/v1')
            query(conn, 'INSERT INTO public.room_key_checks VALUES (%s,1,1,%s,%s)', (ROOM,iv,ct))
            text_id, voice_id, asset_id = [str(uuid4()) for _ in range(3)]
            recording = io.BytesIO()
            with wave.open(recording, 'wb') as audio:
                audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(8000)
                audio.writeframes(b'\x00\x00' * 4000)
            voice = recording.getvalue()
            voice_iv, voice_ct = encrypt('audio',voice_id,b,'audio',voice)
            object_path = ROOM + '/' + asset_id
            query(conn, 'INSERT INTO public.audio_assets(id,owner_id,object_path,ciphertext_size) VALUES (%s,%s,%s,%s)', (asset_id,b,object_path,len(voice_ct)))
            for ident, sender, kind, payload, seq, asset in [
                (text_id,a,'text',{'type':'text','text':'Synthetic Tamil தமிழ்'},1,None),
                (voice_id,b,'audio', {'type':'audio','assetId':asset_id,'iv':enc64(voice_iv),'mime':'audio/wav','durationMs':500,'bytes':len(voice)},2,asset_id)]:
                iv, ct = encrypt('text',ident,sender,kind,canonical(payload))
                query(conn, 'INSERT INTO public.messages(id,room_id,seq,sender_id,kind,ciphertext,iv,encryption_version,key_version,audio_id) VALUES (%s,%s,%s,%s,%s,%s,%s,1,1,%s)', (ident,ROOM,seq,sender,kind,ct,iv,asset))
            query(conn, "UPDATE public.audio_assets SET state='ready',message_id=%s WHERE id=%s",(voice_id,asset_id))
            query(conn, 'UPDATE public.room SET next_seq=3')
            query(conn, 'INSERT INTO public.receipts(room_id,user_id,received_seq,read_seq) VALUES (%s,%s,2,1)',(ROOM,b))
            query(conn, 'INSERT INTO private.devices(session_id,user_id,revoked_at) VALUES (%s,%s,now())',(str(uuid4()),a))
        target.voice(object_path, voice_ct)
        backup_args = ('--config',source,'--output',archive,'--passphrase-file',passphrase,'--recovery-code-file',recovery)
        command('backup-target.py', *backup_args)
        command('backup-target.py', *backup_args, success=False)
        command('restore-target.py', archive, '--passphrase-file', passphrase)
        meta,dump,objects = unseal(archive, Path(passphrase).read_text())
        assert meta['samples'] == {'check':1,'text':1,'audio':1} and digest(objects[object_path]) == digest(voice_ct)
        tampered = path/'tampered.backup'
        data = bytearray(Path(archive).read_bytes()); data[-1] ^= 1
        tampered.write_bytes(data); tampered.chmod(0o600)
        command('restore-target.py',str(tampered),'--passphrase-file',passphrase,success=False)
        destination = protected(path/'restore.json',json.dumps({**config,'passwords':{a['email']:secrets.token_urlsafe(24) for a in accounts}}))
        restore_args = (archive,'--config',destination,'--passphrase-file',passphrase,'--recovery-code-file',recovery)
        command('restore-target.py',*restore_args,'--apply',success=False)
        guarded_reset()
        command('restore-target.py',*restore_args)
        command('restore-target.py',*restore_args,'--apply')
        # Fresh passwords and retained PINs work; old Auth sessions/grants did not migrate.
        with target.connect() as conn:
            assert query(conn,'SELECT count(*) FROM auth.sessions') == [(0,)]
            assert query(conn,'SELECT count(*) FROM private.unlock_grants') == [(0,)]
            assert query(conn,'SELECT count(*) FROM private.devices WHERE revoked_at IS NOT NULL') == [(1,)]
        new_passwords = json.loads(Path(destination).read_text())['passwords']
        for account in accounts:
            result = authenticate(account, new_passwords[account['email']])
            assert result['user']['id'] in {a['id'] for a in meta['identities']}
            token = result['access_token']
            assert user_request(token, '/rest/v1/messages?select=id') == []
            assert user_request(token, '/functions/v1/unlock', {'action':'unlock','pin':account['pin']})['code'] == 'unlocked'
            assert {row['id'] for row in user_request(token, '/rest/v1/messages?select=id')} == {text_id, voice_id}
        print('Synthetic provisioning, encrypted backup, tamper refusal, fresh restore, row/voice hashes, sample decryption and new Auth sign-in passed.')


if __name__ == '__main__':
    main()
