"""Dry-run by default. Configure precisely two owner-approved identities."""
import argparse
from contextlib import closing
from target_ops import Target, mappings, private_json, query, require, rows, safe_cli


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, help='Mode-0600 JSON configuration')
    parser.add_argument('--apply', action='store_true', help='Authorize creating the two configured accounts')
    args = parser.parse_args()
    config = private_json(args.config)
    accounts = config['accounts']
    require(len(accounts) == 2 and {a['slot'] for a in accounts} == {'A', 'B'} and
            len({a['email'].lower() for a in accounts}) == 2 and
            all('@' in a['email'] and a['email'] == a['email'].strip().lower() and
                len(a['password']) >= 12 and 1 <= len(a['display_name']) <= 80 for a in accounts),
            'Provide exactly two distinct valid accounts in slots A and B.')
    require(all('id' not in a for a in accounts), 'Provisioning assigns new Auth UUIDs.')
    target = Target(config)
    with closing(target.connect(read_only=not args.apply)) as conn, conn:
        if args.apply:
            query(conn, 'SELECT pg_advisory_xact_lock(810862102)')
        identities, members = mappings(conn), rows(conn, 'private.members')
        by_email = {a['email']: a['id'] for a in identities}
        if identities or members:
            expected = {(by_email.get(a['email']), a['slot'], a['display_name'], True) for a in accounts}
            actual = {(m['user_id'], m['slot'], m['display_name'], m['active']) for m in members}
            require(len(identities) == len(members) == 2 and actual == expected,
                    'Existing or conflicting identities. No accounts will be changed.')
            print('Both requested memberships already exist. No changes made.')
            return
        if not args.apply:
            print('Dry run passed: empty Auth and membership tables; two accounts eligible for creation.')
            return
        for account in accounts:
            identity = target.admin_create(account)
            # Auth API commits on a separate connection. The membership transaction
            # must use a fresh snapshot to see the new Auth UUIDs.
            account['created_id'] = identity
        with closing(target.connect(read_only=False)) as writer, writer:
            require({(a['id'], a['email']) for a in mappings(writer)} ==
                    {(a['created_id'], a['email']) for a in accounts},
                    'Auth account state changed. Memberships were not created.')
            for account in accounts:
                query(writer, 'INSERT INTO private.members(user_id,slot,display_name) VALUES (%s,%s,%s)',
                      (account['created_id'], account['slot'], account['display_name']))
        print('Two approved memberships created. Enroll PINs and room recovery keys on trusted devices.')


if __name__ == '__main__':
    safe_cli(main)
