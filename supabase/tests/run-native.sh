#!/usr/bin/env bash
# Fallback for machines with PostgreSQL + pgcrypto + pgTAP, but no Supabase stack.
# Creates and destroys one isolated cluster. No external database URL is accepted.
# The modeled Auth schema/JWT context checks SQL behavior only.
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
cluster_dir=$(mktemp -d /tmp/message-grid-sql.XXXXXX)
port=55432
cleanup() {
    pg_ctl -D "$cluster_dir/data" stop -m fast >/dev/null 2>&1 || true
    rm -rf -- "$cluster_dir"
}
trap cleanup EXIT

initdb -D "$cluster_dir/data" --no-sync --username=message_grid_test --auth=trust --encoding=UTF8 --locale=C >/dev/null
pg_ctl -D "$cluster_dir/data" -l "$cluster_dir/postgres.log" -o "-k $cluster_dir -h '' -p $port" start >/dev/null
psql_base=(psql -X -qAt -h "$cluster_dir" -p "$port" -U message_grid_test -d postgres -v ON_ERROR_STOP=1)

"${psql_base[@]}" <<'SQL'
create role anon noinherit;
create role authenticated noinherit;
create role service_role noinherit bypassrls;
create schema auth;
create schema extensions;
grant usage on schema auth, extensions to anon, authenticated, service_role;
create table auth.users(id uuid primary key, email text);
create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users,
    created_at timestamptz, updated_at timestamptz, not_after timestamptz);
create function auth.jwt() returns jsonb stable language sql as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;
create function auth.uid() returns uuid stable language sql as $$ select (auth.jwt()->>'sub')::uuid; $$;
-- Model the provider-owned Storage relations and operation-aware policy helper.
-- This validates SQL authorization, not the actual Storage HTTP service.
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets(id text primary key, name text not null, public boolean not null default false,
    file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
    name text not null, metadata jsonb, unique(bucket_id,name));
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
create function storage.allow_only_operation(operation text) returns boolean stable language sql as $$
    select regexp_replace(coalesce(current_setting('storage.operation',true),''),'^storage\.','') = regexp_replace(operation,'^storage\.','');
$$;
-- Model hosted default object ACLs to exercise the migration's explicit revokes.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
SQL

"${psql_base[@]}" --single-transaction -f "$repo_root/supabase/migrations/20261222000100_authorization_gate.sql"
"${psql_base[@]}" --single-transaction -f "$repo_root/supabase/migrations/20261222000200_core.sql"
"${psql_base[@]}" -f "$repo_root/supabase/tests/authorization_gate.test.sql" | tee "$cluster_dir/tap.txt"
if rg -q 'not ok|Looks like' "$cluster_dir/tap.txt"; then exit 1; fi
"${psql_base[@]}" -f "$repo_root/supabase/tests/core.test.sql" | tee "$cluster_dir/core-tap.txt"
if rg -q 'not ok|Looks like' "$cluster_dir/core-tap.txt"; then exit 1; fi
"${psql_base[@]}" --single-transaction -f "$repo_root/supabase/migrations/20261222000300_voice_push.sql"
"${psql_base[@]}" -f "$repo_root/supabase/tests/voice_push.test.sql" | tee "$cluster_dir/voice-tap.txt"
if rg -q 'not ok|Looks like' "$cluster_dir/voice-tap.txt"; then exit 1; fi

# Separate connections need committed synthetic rows. This isolated cluster is
# destroyed on exit, including if a worker or assertion fails.
"${psql_base[@]}" <<'SQL'
insert into auth.users (id, email) values
    ('10000000-0000-4000-8000-000000000001', 'a@example.invalid'),
    ('10000000-0000-4000-8000-000000000002', 'b@example.invalid');
insert into private.members (user_id, slot, display_name) values
    ('10000000-0000-4000-8000-000000000001', 'A', 'Synthetic A'),
    ('10000000-0000-4000-8000-000000000002', 'B', 'Synthetic B');
insert into private.pin_credentials (user_id, pin_hash, hash_version)
select user_id, extensions.crypt('654321', extensions.gen_salt('bf', 10)), 1 from private.members;
insert into auth.sessions (id, user_id, created_at, updated_at)
select ('20000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
    '10000000-0000-4000-8000-000000000001', now(), now() from generate_series(1, 12) n;
SQL

pids=()
for n in {1..12}; do
    session_id=$(printf '20000000-0000-4000-8000-%012d' "$n")
    "${psql_base[@]}" -c "set role service_role; select public.verify_pin('10000000-0000-4000-8000-000000000001', '$session_id', '000000')->>'code';" > "$cluster_dir/attempt-$n.txt" &
    pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
sort "$cluster_dir"/attempt-*.txt | uniq -c
wrong=$(rg -l '^wrong_pin$' "$cluster_dir"/attempt-*.txt | wc -l)
blocked=$(rg -l '^rate_limited$' "$cluster_dir"/attempt-*.txt | wc -l)
count=$("${psql_base[@]}" -c "select failed_count from private.pin_attempts where scope='account';")
grants=$("${psql_base[@]}" -c "select count(*) from private.unlock_grants;")
if [[ "$wrong" != 5 || "$blocked" != 7 || "$count" != 5 || "$grants" != 0 ]]; then
    printf 'Concurrent PIN assertion failed.\n' >&2
    exit 1
fi
printf 'Concurrent PIN test passed. Account failures: %s, unlock grants: %s\n' "$count" "$grants"
