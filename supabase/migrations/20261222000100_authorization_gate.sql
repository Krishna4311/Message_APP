-- Phase 0 authorization gate. No identities or private data are populated here.
create schema private;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Supabase installations can automatically grant new objects to browser roles.
-- Explicit grants below are the complete application API for this migration.
revoke all on schema private from public, anon, authenticated, service_role;
revoke create on schema public from public, anon, authenticated;
alter default privileges revoke execute on functions from public, anon, authenticated, service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges in schema public revoke all on functions from anon, authenticated, service_role;
alter default privileges in schema private revoke all on tables from anon, authenticated, service_role;
alter default privileges in schema private revoke all on functions from anon, authenticated, service_role;

create table private.members (
    user_id uuid primary key references auth.users(id) on delete restrict,
    slot text not null unique check (slot in ('A', 'B')),
    active boolean not null default true,
    display_name text not null check (char_length(display_name) between 1 and 80)
);

-- Keep device revocation tombstones independently of Supabase Auth session cleanup.
create table private.devices (
    session_id uuid primary key,
    user_id uuid not null references private.members(user_id) on delete restrict,
    label text not null default 'Browser' check (char_length(label) between 1 and 80),
    created_at timestamptz not null default now(),
    last_active_at timestamptz not null default now(),
    revoked_at timestamptz,
    unique (session_id, user_id)
);

create table private.pin_credentials (
    user_id uuid primary key references private.members(user_id) on delete restrict,
    pin_hash text not null check (pin_hash ~ '^\$2a\$10\$[./A-Za-z0-9]{53}$'),
    hash_version smallint not null default 2 check (hash_version in (1, 2)),
    changed_at timestamptz not null default now()
);

create table private.unlock_grants (
    session_id uuid primary key,
    user_id uuid not null,
    unlocked_at timestamptz not null,
    last_activity_at timestamptz not null,
    expires_at timestamptz not null,
    absolute_expiry timestamptz not null,
    foreign key (session_id, user_id) references private.devices(session_id, user_id) on delete restrict,
    check (unlocked_at <= last_activity_at and last_activity_at <= expires_at),
    check (expires_at <= absolute_expiry),
    check (absolute_expiry <= unlocked_at + interval '12 hours'),
    check (expires_at <= last_activity_at + interval '30 minutes')
);

create table private.pin_attempts (
    user_id uuid not null references private.members(user_id) on delete restrict,
    scope text not null check (scope in ('account', 'session')),
    scope_id uuid not null,
    failed_count integer not null check (failed_count between 1 and 8),
    window_start timestamptz not null,
    next_allowed_at timestamptz not null,
    primary key (user_id, scope, scope_id),
    check (scope <> 'account' or scope_id = user_id)
);

create table public.room (
    id uuid primary key check (id = '00000000-0000-4000-8000-000000000001'::uuid),
    next_seq bigint not null default 1 check (next_seq > 0),
    created_at timestamptz not null default now()
);
insert into public.room (id) values ('00000000-0000-4000-8000-000000000001');

-- Ciphertext-only relations for testing data-plane authorization. The later
-- send/finalize migration must implement transactional seq assignment and writes.
create table public.messages (
    id uuid primary key,
    room_id uuid not null references public.room(id),
    seq bigint not null check (seq > 0),
    sender_id uuid not null references private.members(user_id) on delete restrict,
    kind text not null check (kind in ('text', 'audio')),
    ciphertext bytea not null check (octet_length(ciphertext) between 16 and 65552),
    iv bytea not null check (octet_length(iv) = 12),
    encryption_version smallint not null check (encryption_version = 1),
    key_version integer not null check (key_version > 0),
    created_at timestamptz not null default now(),
    audio_id uuid unique,
    check ((kind = 'audio') = (audio_id is not null)),
    unique (room_id, seq)
);

create table public.room_key_checks (
    room_id uuid not null references public.room(id),
    key_version integer not null check (key_version > 0),
    encryption_version smallint not null check (encryption_version = 1),
    iv bytea not null check (octet_length(iv) = 12),
    ciphertext bytea not null check (octet_length(ciphertext) between 16 and 256),
    primary key (room_id, key_version)
);

alter table private.members enable row level security;
alter table private.devices enable row level security;
alter table private.pin_credentials enable row level security;
alter table private.unlock_grants enable row level security;
alter table private.pin_attempts enable row level security;
alter table public.room enable row level security;
alter table public.messages enable row level security;
alter table public.room_key_checks enable row level security;

revoke all on all tables in schema private from public, anon, authenticated, service_role;
revoke all on public.room, public.messages, public.room_key_checks from public, anon, authenticated, service_role;

-- Read claims only from Supabase's verified request context. Reject incomplete,
-- expired and anonymous claims, even when using the authenticated database role.
create function private.request_session_id()
returns uuid
language plpgsql stable
set search_path = ''
as $$
declare
    claims jsonb := auth.jwt();
    session_claim text := claims->>'session_id';
    expiry_claim text := claims->>'exp';
begin
    if claims->>'role' is distinct from 'authenticated'
        or claims->>'is_anonymous' = 'true'
        or session_claim is null
        or session_claim !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        or expiry_claim is null
        or expiry_claim !~ '^[0-9]{1,12}$' then
        return null;
    end if;
    if expiry_claim::numeric <= extract(epoch from statement_timestamp()) then
        return null;
    end if;
    return session_claim::uuid;
end;
$$;

-- The caller's session must still exist in Auth (sign-out removes it). Do not
-- attach a foreign key to Auth sessions because our device tombstones must persist.
create function private.is_active_session(p_user_id uuid, p_session_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
    select exists (
        select 1
        from private.members m
        join auth.sessions s on s.user_id = m.user_id
        where m.user_id = p_user_id
            and m.active
            and s.id = p_session_id
            and (s.not_after is null or s.not_after > statement_timestamp())
            and (select count(*) from private.members) = 2
            and not exists (
                select 1 from private.devices d
                where d.session_id = s.id and (d.revoked_at is not null or d.user_id <> m.user_id)
            )
    );
$$;

-- Only this boolean helper is executable by the browser role. The helper is in
-- an unexposed schema and takes no parameters that could query another session.
create function private.can_access_room()
returns boolean
language sql stable security definer
set search_path = ''
as $$
    select private.is_active_session(auth.uid(), private.request_session_id())
        and exists (
            select 1
            from private.unlock_grants g
            join private.devices d on d.session_id = g.session_id and d.user_id = g.user_id
            join private.pin_credentials c on c.user_id = g.user_id
            where g.session_id = private.request_session_id()
                and g.user_id = auth.uid()
                and d.revoked_at is null
                and c.changed_at <= g.unlocked_at
                and g.expires_at > statement_timestamp()
                and g.absolute_expiry > statement_timestamp()
        );
$$;

create policy unlocked_room_read on public.room for select to authenticated
    using ((select private.can_access_room()));
create policy unlocked_message_read on public.messages for select to authenticated
    using ((select private.can_access_room()));
create policy unlocked_key_check_read on public.room_key_checks for select to authenticated
    using ((select private.can_access_room()));
grant select on public.room, public.messages, public.room_key_checks to authenticated;

-- Phase 0 trusted PIN verifier. An Edge adapter must verify its caller's JWT and
-- derive user/session IDs before calling this narrow service-only RPC. PIN setup
-- and change/reset are later flows, and must invalidate old grants. No PIN value
-- is returned or persisted. The lock on the member row serializes guesses across
-- every browser session for this identity, including sessions not yet enrolled.
create function private.verify_pin(p_user_id uuid, p_session_id uuid, p_pin text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
    credential_hash text;
    credential_version smallint;
    attempt_at timestamptz;
    blocked_until timestamptz;
    grant_expiry timestamptz;
begin
    perform 1 from private.members where user_id = p_user_id for update;
    if not private.is_active_session(p_user_id, p_session_id) then
        return jsonb_build_object('code', 'forbidden');
    end if;

    attempt_at := clock_timestamp();
    select max(next_allowed_at) into blocked_until
        from private.pin_attempts
        where user_id = p_user_id
            and ((scope = 'account' and scope_id = p_user_id)
                or (scope = 'session' and scope_id = p_session_id));
    if blocked_until > attempt_at then
        return jsonb_build_object('code', 'rate_limited', 'retryAfter',
            ceil(extract(epoch from blocked_until - attempt_at))::integer);
    end if;

    select pin_hash, hash_version into credential_hash, credential_version
        from private.pin_credentials where user_id = p_user_id;
    if credential_hash is null then
        return jsonb_build_object('code', 'pin_not_enrolled');
    end if;
    -- v1 is the local risk-gate fixture format; the Edge adapter uses only
    -- v2 HMAC-SHA-256 hex proofs, with a server-only pepper.
    if p_pin is null or (credential_version = 1 and p_pin !~ '^[0-9]{6,32}$')
        or (credential_version = 2 and p_pin !~ '^[0-9a-f]{64}$') then
        return jsonb_build_object('code', 'invalid_pin');
    end if;

    if extensions.crypt(p_pin, credential_hash) is distinct from credential_hash then
        -- Each quiet period of 30 minutes after the last backoff starts a new
        -- window. Calls during backoff cannot increase the failure count or delay.
        insert into private.pin_attempts as a
            (user_id, scope, scope_id, failed_count, window_start, next_allowed_at)
        values
            (p_user_id, 'account', p_user_id, 1, attempt_at, attempt_at),
            (p_user_id, 'session', p_session_id, 1, attempt_at, attempt_at)
        on conflict (user_id, scope, scope_id) do update set
            failed_count = case when a.next_allowed_at + interval '30 minutes' <= attempt_at
                then 1 else least(8, a.failed_count + 1) end,
            window_start = case when a.next_allowed_at + interval '30 minutes' <= attempt_at
                then attempt_at else a.window_start end,
            next_allowed_at = attempt_at + case
                when a.next_allowed_at + interval '30 minutes' <= attempt_at or a.failed_count < 4
                    then interval '0 seconds'
                else least(30, 5 * power(2, least(3, a.failed_count - 4))) * interval '1 minute'
            end;
        select max(next_allowed_at) into blocked_until from private.pin_attempts
            where user_id = p_user_id and ((scope = 'account' and scope_id = p_user_id)
                or (scope = 'session' and scope_id = p_session_id));
        return jsonb_build_object('code', 'wrong_pin', 'retryAfter',
            greatest(0, ceil(extract(epoch from blocked_until - clock_timestamp()))::integer));
    end if;

    -- A grant is bound to one Auth session. Successful PIN verification creates
    -- or renews it, but can never clear a revoked device's tombstone.
    attempt_at := clock_timestamp();
    if not private.is_active_session(p_user_id, p_session_id) then
        return jsonb_build_object('code', 'forbidden');
    end if;
    insert into private.devices (session_id, user_id, last_active_at)
        values (p_session_id, p_user_id, attempt_at)
        on conflict (session_id) do update set last_active_at = excluded.last_active_at;
    grant_expiry := attempt_at + interval '30 minutes';
    insert into private.unlock_grants (session_id, user_id, unlocked_at, last_activity_at, expires_at, absolute_expiry)
        values (p_session_id, p_user_id, attempt_at, attempt_at, grant_expiry, attempt_at + interval '12 hours')
        on conflict (session_id) do update set
            unlocked_at = excluded.unlocked_at,
            last_activity_at = excluded.last_activity_at,
            expires_at = excluded.expires_at,
            absolute_expiry = excluded.absolute_expiry;
    delete from private.pin_attempts where user_id = p_user_id
        and ((scope = 'account' and scope_id = p_user_id) or (scope = 'session' and scope_id = p_session_id));
    return jsonb_build_object('code', 'unlocked', 'expiresAt', grant_expiry);
end;
$$;

-- An invoker wrapper makes the trusted verifier reachable by the Edge adapter;
-- direct browser calls have no EXECUTE grant. No browser-supplied IDs are trusted.
create function public.verify_pin(p_user_id uuid, p_session_id uuid, p_pin text)
returns jsonb
language sql
set search_path = ''
as $$
    select private.verify_pin(p_user_id, p_session_id, p_pin);
$$;

-- Lock and revocation are serialized against verification and renewals for the
-- same member. Lock may be called from a still-authenticated masked page.
create function private.lock_session()
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
    perform 1 from private.members where user_id = auth.uid() for update;
    if not private.is_active_session(auth.uid(), private.request_session_id()) then
        return false;
    end if;
    delete from private.unlock_grants where session_id = private.request_session_id() and user_id = auth.uid();
    return true;
end;
$$;

create function private.renew_session()
returns timestamptz
language plpgsql security definer
set search_path = ''
as $$
declare
    result timestamptz;
    renewed_at timestamptz;
begin
    perform 1 from private.members where user_id = auth.uid() for update;
    if not private.can_access_room() then
        return null;
    end if;
    renewed_at := clock_timestamp();
    update private.unlock_grants
        set last_activity_at = renewed_at,
            expires_at = least(renewed_at + interval '30 minutes', absolute_expiry)
        where session_id = private.request_session_id() and user_id = auth.uid()
            and expires_at > renewed_at and absolute_expiry > renewed_at
            and last_activity_at <= renewed_at - interval '1 minute';
    if found then
        update private.devices set last_active_at = renewed_at where session_id = private.request_session_id();
    end if;
    select expires_at into result from private.unlock_grants
        where session_id = private.request_session_id() and user_id = auth.uid()
            and expires_at > renewed_at and absolute_expiry > renewed_at;
    return result;
end;
$$;

create function private.revoke_device(p_session_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
    perform 1 from private.members where user_id = auth.uid() for update;
    if not private.can_access_room() then
        return false;
    end if;
    update private.devices set revoked_at = coalesce(revoked_at, clock_timestamp())
        where session_id = p_session_id and user_id = auth.uid();
    if not found then
        return false;
    end if;
    delete from private.unlock_grants where session_id = p_session_id and user_id = auth.uid();
    return true;
end;
$$;

create function public.lock_session() returns boolean language sql set search_path = ''
as $$ select private.lock_session(); $$;
create function public.renew_session() returns timestamptz language sql set search_path = ''
as $$ select private.renew_session(); $$;
create function public.revoke_device(p_session_id uuid) returns boolean language sql set search_path = ''
as $$ select private.revoke_device(p_session_id); $$;

revoke all on all functions in schema private from public, anon, authenticated, service_role;
revoke all on function public.verify_pin(uuid, uuid, text), public.lock_session(), public.renew_session(),
    public.revoke_device(uuid) from public, anon, authenticated, service_role;
grant usage on schema private to authenticated, service_role;
grant execute on function private.can_access_room(), private.lock_session(), private.renew_session(),
    private.revoke_device(uuid), public.lock_session(), public.renew_session(), public.revoke_device(uuid) to authenticated;
grant execute on function private.verify_pin(uuid, uuid, text), public.verify_pin(uuid, uuid, text) to service_role;

-- No voice bucket, other public tables, or Realtime publication is opened by
-- this gate. Later migrations must add tested policies before enabling them.
