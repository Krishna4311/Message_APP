#!/usr/bin/env bash
# Isolate browser security tests from the interactive preview and hosted settings.
set -euo pipefail
umask 077
repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
stack_dir=/tmp/message-grid-e2e-stack
cd "$repo_root"
install -d -m 700 "$stack_dir/supabase"
sed -e 's/message-grid-local/message-grid-e2e/g' -e 's/5432/5532/g' -e 's/localhost:5173/127.0.0.1:4180/g' supabase/config.toml > "$stack_dir/supabase/config.toml"
for source in supabase/migrations/*.sql supabase/functions/*/*.ts; do
    install -D -m 600 "$source" "$stack_dir/$source"
done
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { generateVAPIDKeys } from 'web-push';
const path = '/tmp/message-grid-e2e-stack/supabase/functions/.env';
if (!existsSync(path)) {
  const keys = generateVAPIDKeys();
  writeFileSync(path, [
    'MESSAGE_GRID_ALLOWED_ORIGINS=http://127.0.0.1:4180',
    `MESSAGE_GRID_PIN_PEPPER=${randomBytes(32).toString('base64url')}`,
    `PUSH_DISPATCH_SECRET=${randomBytes(32).toString('base64url')}`,
    'VAPID_SUBJECT=mailto:local-e2e@example.invalid',
    `VAPID_PUBLIC_KEY=${keys.publicKey}`,
    `VAPID_PRIVATE_KEY=${keys.privateKey}`,
  ].join('\n') + '\n', { mode: 0o600, flag: 'wx' });
}
JS
