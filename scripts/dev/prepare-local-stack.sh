#!/usr/bin/env bash
# Copy only application source into a private disposable Supabase CLI project.
# Existing local secrets are retained across prepare runs.
set -euo pipefail
umask 077
repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
stack_dir=/tmp/message-grid-local-stack
export PATH="/tmp/message-grid-tools/node-v24.24.0-linux-x64/bin:$PATH"
cd "$repo_root"
install -d -m 700 "$stack_dir" "$stack_dir/supabase" "$stack_dir/supabase/migrations" "$stack_dir/supabase/functions"
install -m 600 supabase/config.toml "$stack_dir/supabase/config.toml"
for migration in supabase/migrations/*.sql; do
    install -m 600 "$migration" "$stack_dir/$migration"
done
for source in supabase/functions/*/*.ts; do
    install -D -m 600 "$source" "$stack_dir/$source"
done
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { generateVAPIDKeys } from 'web-push';
const path = '/tmp/message-grid-local-stack/supabase/functions/.env';
if (!existsSync(path)) {
  const keys = generateVAPIDKeys();
  writeFileSync(path, [
    'MESSAGE_GRID_ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173',
    `MESSAGE_GRID_PIN_PEPPER=${randomBytes(32).toString('base64url')}`,
    `PUSH_DISPATCH_SECRET=${randomBytes(32).toString('base64url')}`,
    'VAPID_SUBJECT=mailto:local-smoke@example.invalid',
    `VAPID_PUBLIC_KEY=${keys.publicKey}`,
    `VAPID_PRIVATE_KEY=${keys.privateKey}`,
  ].join('\n') + '\n', { mode: 0o600, flag: 'wx' });
}
JS
printf 'Prepared disposable Supabase project at %s\n' "$stack_dir"
