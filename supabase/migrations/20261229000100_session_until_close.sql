-- Idempotent additive migration: align unlock_grants.expires_at with the
-- existing 12-hour absolute_expiry hard cap so mobile OS background freezes
-- past 30 minutes do not prematurely lock an already-open session.
-- Existing messages, accounts, PINs, encryption keys, and absolute_expiry
-- (12 hours) are unchanged. Safe to run once or re-run in Supabase SQL Editor.

do $$
declare
    rec record;
begin
    -- PostgreSQL formats interval '30 minutes' as '00:30:00'::interval in pg_get_constraintdef().
    for rec in
        select conname
        from pg_constraint
        where conrelid = 'private.unlock_grants'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%expires_at%'
          and pg_get_constraintdef(oid) ilike '%last_activity_at%'
          and (
              pg_get_constraintdef(oid) ilike '%00:30:00%'
              or pg_get_constraintdef(oid) ilike '%30 min%'
          )
    loop
        execute format('alter table private.unlock_grants drop constraint %I', rec.conname);
    end loop;

    if not exists (
        select 1
        from pg_constraint
        where conrelid = 'private.unlock_grants'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%expires_at%'
          and pg_get_constraintdef(oid) ilike '%last_activity_at%'
          and (
              pg_get_constraintdef(oid) ilike '%12:00:00%'
              or pg_get_constraintdef(oid) ilike '%12 hour%'
          )
    ) then
        alter table private.unlock_grants
            add constraint unlock_grants_expires_max_12h
            check (expires_at <= last_activity_at + interval '12 hours');
    end if;
end $$;

create or replace function private.verify_pin(p_user_id uuid, p_session_id uuid, p_pin text)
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

    -- A grant is bound to one Auth session and lasts until close, reload,
    -- manual lock, revocation, or the 12-hour hard cap.
    attempt_at := clock_timestamp();
    if not private.is_active_session(p_user_id, p_session_id) then
        return jsonb_build_object('code', 'forbidden');
    end if;
    insert into private.devices (session_id, user_id, last_active_at)
        values (p_session_id, p_user_id, attempt_at)
        on conflict (session_id) do update set last_active_at = excluded.last_active_at;
    grant_expiry := attempt_at + interval '12 hours';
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

create or replace function private.renew_session()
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
            expires_at = least(renewed_at + interval '12 hours', absolute_expiry)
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

revoke all on function private.verify_pin(uuid, uuid, text), private.renew_session()
    from public, anon, authenticated, service_role;
grant execute on function private.verify_pin(uuid, uuid, text) to service_role;
grant execute on function private.renew_session() to authenticated;
