"""Verify or restore a target archive into a fresh disposable loopback project."""
import argparse
from contextlib import closing
from target_ops import (Target, TABLES, assert_fresh, digest, manifest_rows, mappings, pg_environment,
                        private_json, query, report, require, run_postgres, safe_cli, secret,
                        storage_index, unseal, validate_objects, verify_decryption)


def restore(target, meta, dump, objects, passwords, recovery, apply):
    with closing(target.connect(read_only=not apply)) as guard, guard:
        if apply:
            query(guard, 'SELECT pg_advisory_xact_lock(810862102)')
        assert_fresh(guard, meta['schema'])
        require(set(passwords) == {a['email'] for a in meta['identities']} and
                all(len(password) >= 12 for password in passwords.values()),
                'Provide one new password per archived Auth email.')
        if not apply:
            print('Restore dry run passed: fresh local project, matching schema and two identity passwords.')
            return
        for account in meta['identities']:
            created = target.admin_create({**account, 'password': passwords[account['email']]})
            require(created == account['id'], 'Auth did not preserve the archived identity UUID. Discard this disposable target.')
        # Stage each COPY into a temporary table, then restore in foreign-key
        # order. The two sides of the audio/message cycle are connected last.
        # Supabase's postgres role does not have superuser privileges.
        sql = run_postgres(['pg_restore', '--data-only', '--no-owner', '--no-acl', '-f', '-'],
                           pg_environment(target.params), dump)
        prefix, suffix = [], []
        for table in TABLES:
            stage = 'restore_' + table.split('.')[1]
            prefix.append(f'CREATE TEMP TABLE {stage} (LIKE {table});')
            old = f'COPY {table} ('.encode()
            require(sql.count(old) == 1, 'Unexpected database dump table layout.')
            sql = sql.replace(old, f'COPY pg_temp.{stage} ('.encode(), 1)
        suffix.extend(['DELETE FROM public.room;', 'DELETE FROM private.voice_budget;'])
        for table in ('private.members', 'private.devices', 'private.pin_credentials', 'public.room',
                      'public.room_key_checks', 'private.voice_budget'):
            suffix.append(f'INSERT INTO {table} SELECT * FROM pg_temp.restore_{table.split(".")[1]};')
        suffix.extend([
            "UPDATE pg_temp.restore_audio_assets SET state='pending' WHERE state='ready';",
            "INSERT INTO public.audio_assets SELECT id,owner_id,object_path,ciphertext_size,state,NULL,created_at,cleanup_after,cleanup_token,cleanup_lease_until FROM pg_temp.restore_audio_assets;",
            'INSERT INTO public.messages SELECT * FROM pg_temp.restore_messages;',
            "UPDATE public.audio_assets a SET state='ready',message_id=s.message_id FROM pg_temp.restore_audio_assets s WHERE a.id=s.id AND s.message_id IS NOT NULL;",
            'INSERT INTO public.receipts SELECT * FROM pg_temp.restore_receipts;',
        ])
        script = ('\n'.join(prefix) + '\n').encode() + sql + ('\n' + '\n'.join(suffix)).encode()
        run_postgres(['psql', '-X', '-q', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
                     pg_environment(target.params), script)
        for path, content in objects.items():
            target.voice(path, content)
        with closing(target.connect()) as restored:
            require(mappings(restored) == meta['identities'], 'Restored identity mapping differs.')
            require(manifest_rows(restored) == meta['tables'], 'Restored database row counts or hashes differ.')
            index = storage_index(restored)
            validate_objects(restored, index)
            require({o['path']: o['size'] for o in index} == {o['path']: o['size'] for o in meta['objects']},
                    'Restored voice paths or sizes differ.')
            downloaded = {path: target.voice(path) for path in objects}
            require(all(digest(downloaded[p]) == digest(objects[p]) for p in objects), 'Restored voice checksum differs.')
            require(verify_decryption(restored, downloaded, recovery) == meta['samples'], 'Restored decryption samples differ.')
        report(meta)
        print('Restore verified. Re-enroll devices; previous Auth sessions, grants and push registrations were excluded.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive')
    parser.add_argument('--config', help='Mode-0600 destination JSON configuration')
    parser.add_argument('--passphrase-file')
    parser.add_argument('--recovery-code-file')
    parser.add_argument('--apply', action='store_true', help='Write to the explicitly configured fresh local target')
    args = parser.parse_args()
    require(not args.apply or args.config, 'A destination configuration is required to apply a restore.')
    meta, dump, objects = unseal(args.archive, secret(args.passphrase_file, 'Backup passphrase: '))
    if not args.config:
        report(meta)
        print('Archive authentication and embedded checksums passed.')
        return
    config = private_json(args.config)
    target = Target(config, local_only=True)
    recovery = secret(args.recovery_code_file, 'Room recovery code: ')
    restore(target, meta, dump, objects, config['passwords'], recovery, args.apply)


if __name__ == '__main__':
    safe_cli(main)
