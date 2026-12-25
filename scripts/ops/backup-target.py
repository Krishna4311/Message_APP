"""Read-only, authenticated encrypted backup of target history and private voice."""
import argparse
from contextlib import closing
from target_ops import Target, private_json, report, safe_cli, seal, secret, snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--passphrase-file')
    parser.add_argument('--recovery-code-file')
    args = parser.parse_args()
    target = Target(private_json(args.config))
    password = secret(args.passphrase_file, 'Backup passphrase: ')
    recovery = secret(args.recovery_code_file, 'Room recovery code (for sample verification): ')
    with closing(target.connect()) as conn:
        meta, dump, objects = snapshot(conn, target, recovery)
    seal(args.output, password, meta, dump, objects)
    report(meta)
    print('Encrypted backup created.')


if __name__ == '__main__':
    safe_cli(main)
