-- Core chat operations. All write paths derive membership and room from verified claims.
create table public.receipts (
    room_id uuid not null references public.room(id),
    user_id uuid not null references private.members(user_id) on delete restrict,
    received_seq bigint not null default 0 check (received_seq >= 0),
    read_seq bigint not null default 0 check (read_seq >= 0 and read_seq <= received_seq),
    updated_at timestamptz not null default now(),
    primary key (room_id, user_id)
);
alter table public.receipts enable row level security;
revoke all on public.receipts from public, anon, authenticated, service_role;
create policy unlocked_receipt_read on public.receipts for select to authenticated
    using ((select private.can_access_room()));
grant select on public.receipts to authenticated;

-- All authenticated writes lock the current member row before the room row or
-- a dependent object. PIN changes, explicit lock and revocation use this same
-- lock, so none can race a message transaction to issue a stale authorization.
create function private.require_unlocked()
returns uuid language plpgsql set search_path = '' as $$
declare
    caller uuid := auth.uid();
begin
    perform 1 from private.members where user_id = caller for update;
    if not private.can_access_room() or not exists (
        select 1 from private.unlock_grants g
        join auth.sessions s on s.id = g.session_id and s.user_id = g.user_id
        where g.user_id = caller and g.session_id = private.request_session_id()
            and g.expires_at > clock_timestamp() and g.absolute_expiry > clock_timestamp()
            and (s.not_after is null or s.not_after > clock_timestamp())
    ) then
        raise exception using errcode = '42501', message = 'unlock_required';
    end if;
    return caller;
end;
$$;

create function private.require_read_access()
returns void language plpgsql stable set search_path = '' as $$
begin
    if not private.can_access_room() then
        raise exception using errcode = '42501', message = 'unlock_required';
    end if;
end;
$$;

create function private.encode_base64url(value bytea)
returns text language sql immutable strict set search_path = '' as $$
    select rtrim(translate(replace(encode(value, 'base64'), chr(10), ''), '+/', '-_'), '=');
$$;

create function private.decode_base64url(value text, max_bytes integer)
returns bytea language plpgsql immutable set search_path = '' as $$
declare
    decoded bytea;
begin
    if value is null or max_bytes is null or max_bytes < 1 or char_length(value) = 0
        or char_length(value) > (max_bytes::bigint * 4 + 2) / 3
        or value !~ '^[A-Za-z0-9_-]+$' or char_length(value) % 4 = 1 then
        raise exception using errcode = '22023', message = 'invalid_envelope';
    end if;
    decoded := decode(translate(value, '-_', '+/') || repeat('=', (4 - char_length(value) % 4) % 4), 'base64');
    if octet_length(decoded) > max_bytes or private.encode_base64url(decoded) <> value then
        raise exception using errcode = '22023', message = 'invalid_envelope';
    end if;
    return decoded;
end;
$$;

create function private.message_json(message public.messages)
returns jsonb language sql immutable strict set search_path = '' as $$
    select jsonb_build_object('id', message.id, 'room_id', message.room_id, 'seq', message.seq,
        'sender_id', message.sender_id, 'kind', message.kind, 'ciphertext', private.encode_base64url(message.ciphertext),
        'iv', private.encode_base64url(message.iv), 'encryption_version', message.encryption_version,
        'key_version', message.key_version, 'created_at', message.created_at, 'audio_id', message.audio_id);
$$;

-- Both text and audio commit through this transaction. The later push migration
-- attaches an AFTER INSERT trigger; retries return the existing canonical row
-- without producing a second event, sequence number or notification job.
create function private.commit_message(
    p_id uuid, p_kind text, p_ciphertext bytea, p_iv bytea,
    p_encryption_version smallint, p_key_version integer, p_audio_id uuid default null
)
returns public.messages language plpgsql set search_path = '' as $$
declare
    caller uuid := private.require_unlocked();
    fixed_room constant uuid := '00000000-0000-4000-8000-000000000001';
    result public.messages;
    new_seq bigint;
begin
    if p_id is null or p_kind is null or p_kind not in ('text', 'audio')
        or p_ciphertext is null or octet_length(p_ciphertext) not between 16 and 65552
        or p_iv is null or octet_length(p_iv) <> 12
        or p_encryption_version is distinct from 1 or p_key_version is distinct from 1
        or (p_kind = 'audio') <> (p_audio_id is not null) then
        raise exception using errcode = '22023', message = 'invalid_envelope';
    end if;
    -- Lock the singleton counter even on duplicate IDs. A competing transaction
    -- can only observe a committed row or the unchanged counter after rollback.
    perform 1 from public.room where id = fixed_room for update;
    perform private.require_unlocked();
    select * into result from public.messages where id = p_id;
    if found then
        if result.sender_id = caller and result.room_id = fixed_room and result.kind = p_kind
            and result.ciphertext = p_ciphertext and result.iv = p_iv
            and result.encryption_version = p_encryption_version and result.key_version = p_key_version
            and result.audio_id is not distinct from p_audio_id then
            return result;
        end if;
        raise exception using errcode = '23505', message = 'message_id_conflict';
    end if;
    if not exists (select 1 from public.room_key_checks where room_id = fixed_room and key_version = p_key_version) then
        raise exception using errcode = '22023', message = 'room_key_not_enrolled';
    end if;
    update public.room set next_seq = next_seq + 1 where id = fixed_room returning next_seq - 1 into new_seq;
    insert into public.messages (id, room_id, seq, sender_id, kind, ciphertext, iv,
        encryption_version, key_version, audio_id, created_at)
        values (p_id, fixed_room, new_seq, caller, p_kind, p_ciphertext, p_iv,
            p_encryption_version, p_key_version, p_audio_id, clock_timestamp())
        returning * into result;
    return result;
end;
$$;

create function private.send_message(p_id uuid, p_ciphertext text, p_iv text,
    p_encryption_version smallint, p_key_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
    perform private.require_unlocked();
    return private.message_json(private.commit_message(p_id, 'text',
        private.decode_base64url(p_ciphertext, 65552), private.decode_base64url(p_iv, 12),
        p_encryption_version, p_key_version));
end;
$$;

create function private.page_messages(p_before_seq bigint, p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    result jsonb;
begin
    perform private.require_read_access();
    if (p_before_seq is not null and p_before_seq <= 0) or p_limit is null or p_limit not between 1 and 100 then
        raise exception using errcode = '22023', message = 'invalid_cursor';
    end if;
    with candidates as materialized (
        select m.* from public.messages m
        where m.room_id = '00000000-0000-4000-8000-000000000001'::uuid
            and (p_before_seq is null or m.seq < p_before_seq)
        order by m.seq desc limit p_limit + 1
    ), page as (
        select * from candidates order by seq desc limit p_limit
    )
    select jsonb_build_object('messages', coalesce(jsonb_agg(private.message_json(page) order by page.seq), '[]'::jsonb),
        'has_more', (select count(*) > p_limit from candidates), 'next_cursor', min(page.seq))
        into result from page;
    return result;
end;
$$;

create function private.sync_after(p_after_seq bigint, p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    result jsonb;
begin
    perform private.require_read_access();
    if p_after_seq is null or p_after_seq < 0 or p_limit is null or p_limit not between 1 and 100 then
        raise exception using errcode = '22023', message = 'invalid_cursor';
    end if;
    with candidates as materialized (
        select m.* from public.messages m where m.room_id = '00000000-0000-4000-8000-000000000001'::uuid
            and m.seq > p_after_seq order by m.seq limit p_limit + 1
    ), page as (
        select * from candidates order by seq limit p_limit
    )
    select jsonb_build_object('messages', coalesce(jsonb_agg(private.message_json(page) order by page.seq), '[]'::jsonb),
        'has_more', (select count(*) > p_limit from candidates), 'next_cursor', coalesce(max(page.seq), p_after_seq))
        into result from page;
    return result;
end;
$$;

create function private.receipt_json(receipt public.receipts)
returns jsonb language sql immutable strict set search_path = '' as $$
    select jsonb_build_object('user_id', receipt.user_id, 'received_seq', receipt.received_seq,
        'read_seq', receipt.read_seq, 'updated_at', receipt.updated_at);
$$;

create function private.update_receipt(p_seq bigint, p_read boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    caller uuid := private.require_unlocked();
    fixed_room constant uuid := '00000000-0000-4000-8000-000000000001';
    max_seq bigint;
    result public.receipts;
begin
    select next_seq - 1 into max_seq from public.room where id = fixed_room;
    if p_seq is null or p_seq < 0 or p_seq > max_seq or p_read is null then
        raise exception using errcode = '22023', message = 'invalid_receipt_cursor';
    end if;
    insert into public.receipts as r (room_id, user_id, received_seq, read_seq, updated_at)
        values (fixed_room, caller, p_seq, case when p_read then p_seq else 0 end, clock_timestamp())
        on conflict (room_id, user_id) do update set
            received_seq = greatest(r.received_seq, excluded.received_seq),
            read_seq = greatest(r.read_seq, excluded.read_seq), updated_at = excluded.updated_at
        where excluded.received_seq > r.received_seq or excluded.read_seq > r.read_seq
        returning * into result;
    if not found then
        select * into result from public.receipts where room_id = fixed_room and user_id = caller;
    end if;
    return private.receipt_json(result);
end;
$$;

create function private.get_receipts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    result jsonb;
begin
    perform private.require_read_access();
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'received_seq', coalesce(r.received_seq, 0),
        'read_seq', coalesce(r.read_seq, 0), 'updated_at', r.updated_at) order by m.slot)
        into result from private.members m left join public.receipts r on r.user_id = m.user_id
            and r.room_id = '00000000-0000-4000-8000-000000000001'::uuid;
    return result;
end;
$$;

create function private.key_check_json(record public.room_key_checks)
returns jsonb language sql immutable strict set search_path = '' as $$
    select jsonb_build_object('room_id', record.room_id, 'key_version', record.key_version,
        'encryption_version', record.encryption_version, 'iv', private.encode_base64url(record.iv),
        'ciphertext', private.encode_base64url(record.ciphertext));
$$;

create function private.get_room_key_check()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    result public.room_key_checks;
begin
    perform private.require_read_access();
    select * into result from public.room_key_checks where room_id = '00000000-0000-4000-8000-000000000001'::uuid
        and key_version = 1;
    if not found then return null; end if;
    return private.key_check_json(result);
end;
$$;

create function private.enroll_room_key_check(p_ciphertext text, p_iv text, p_encryption_version smallint, p_key_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    fixed_room constant uuid := '00000000-0000-4000-8000-000000000001';
    checked_ciphertext bytea;
    checked_iv bytea;
    result public.room_key_checks;
begin
    perform private.require_unlocked();
    checked_ciphertext := private.decode_base64url(p_ciphertext, 256);
    checked_iv := private.decode_base64url(p_iv, 12);
    if octet_length(checked_ciphertext) < 16 or octet_length(checked_iv) <> 12
        or p_encryption_version is distinct from 1 or p_key_version is distinct from 1 then
        raise exception using errcode = '22023', message = 'invalid_envelope';
    end if;
    -- A concurrent enrollment returns the immutable winner. The browser must
    -- decrypt/verify that record before adopting its candidate recovery key.
    perform 1 from public.room where id = fixed_room for update;
    perform private.require_unlocked();
    insert into public.room_key_checks (room_id, key_version, encryption_version, iv, ciphertext)
        values (fixed_room, p_key_version, p_encryption_version, checked_iv, checked_ciphertext)
        on conflict (room_id, key_version) do nothing;
    select * into result from public.room_key_checks where room_id = fixed_room and key_version = p_key_version;
    return private.key_check_json(result);
end;
$$;

create function private.get_profile()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    caller uuid := auth.uid();
    current_session uuid := private.request_session_id();
    unlocked boolean;
    result jsonb;
begin
    if not private.is_active_session(caller, current_session) then
        raise exception using errcode = '42501', message = 'forbidden';
    end if;
    unlocked := private.can_access_room();
    select jsonb_build_object('user_id', caller, 'session_id', current_session, 'display_name', m.display_name,
        'pin_enrolled', exists (select 1 from private.pin_credentials where user_id = caller),
        'unlocked', unlocked, 'expires_at', case when unlocked then g.expires_at else null end,
        'partner_id', case when unlocked then partner.user_id else null end,
        'partner_display_name', case when unlocked then partner.display_name else null end)
        into result from private.members m join private.members partner on partner.user_id <> m.user_id
        left join private.unlock_grants g on g.user_id = m.user_id and g.session_id = current_session
        where m.user_id = caller;
    return result;
end;
$$;

create function private.list_devices()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    result jsonb;
begin
    perform private.require_read_access();
    select coalesce(jsonb_agg(jsonb_build_object('session_id', d.session_id, 'label', d.label,
        'created_at', d.created_at, 'last_active_at', d.last_active_at, 'revoked_at', d.revoked_at)
        order by d.last_active_at desc), '[]'::jsonb) into result
        from private.devices d where d.user_id = auth.uid();
    return result;
end;
$$;

create function private.rename_device(p_session_id uuid, p_label text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
    caller uuid := private.require_unlocked();
begin
    if p_label is null or char_length(trim(p_label)) not between 1 and 80 or p_label ~ '[[:cntrl:]]' then
        raise exception using errcode = '22023', message = 'invalid_device_label';
    end if;
    update private.devices set label = trim(p_label) where session_id = p_session_id and user_id = caller;
    return found;
end;
$$;

-- Service-only routes. The Edge adapter must authenticate the caller and
-- independently reauthenticate their password for enrollment/change. The PIN
-- argument here is a 64-character hex HMAC proof, never the user's literal PIN.
create function private.enroll_pin(p_user_id uuid, p_session_id uuid, p_pin_proof text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
    perform 1 from private.members where user_id = p_user_id for update;
    if not private.is_active_session(p_user_id, p_session_id) then
        return jsonb_build_object('code', 'forbidden');
    end if;
    if p_pin_proof is null or p_pin_proof !~ '^[0-9a-f]{64}$' then
        return jsonb_build_object('code', 'invalid_pin');
    end if;
    insert into private.pin_credentials(user_id, pin_hash, hash_version, changed_at)
        values (p_user_id, extensions.crypt(p_pin_proof, extensions.gen_salt('bf', 10)), 2, clock_timestamp())
        on conflict (user_id) do nothing;
    if not found then return jsonb_build_object('code', 'pin_already_enrolled'); end if;
    return private.verify_pin(p_user_id, p_session_id, p_pin_proof);
end;
$$;

create function private.change_pin(p_user_id uuid, p_session_id uuid, p_old_pin_proof text, p_new_pin_proof text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    verification jsonb;
begin
    if p_old_pin_proof is null or p_old_pin_proof !~ '^[0-9a-f]{64}$'
        or p_new_pin_proof is null or p_new_pin_proof !~ '^[0-9a-f]{64}$'
        or p_old_pin_proof = p_new_pin_proof then
        return jsonb_build_object('code', 'invalid_pin');
    end if;
    -- verify_pin serializes the attempt and takes the member lock. On success
    -- replace the hash and clear every grant for that member in this transaction.
    verification := private.verify_pin(p_user_id, p_session_id, p_old_pin_proof);
    if verification->>'code' <> 'unlocked' then return verification; end if;
    update private.pin_credentials set pin_hash = extensions.crypt(p_new_pin_proof, extensions.gen_salt('bf', 10)),
        hash_version = 2, changed_at = clock_timestamp() where user_id = p_user_id;
    delete from private.unlock_grants where user_id = p_user_id;
    return jsonb_build_object('code', 'pin_changed');
end;
$$;

-- Public invoker wrappers expose precisely the intended RPC signatures. Grants
-- remain explicit; no table write or private credential query is exposed.
create function public.send_message(p_id uuid, p_ciphertext text, p_iv text, p_encryption_version smallint, p_key_version integer)
returns jsonb language sql set search_path = '' as $$ select private.send_message(p_id, p_ciphertext, p_iv, p_encryption_version, p_key_version); $$;
create function public.page_messages(p_before_seq bigint default null, p_limit integer default 50)
returns jsonb language sql stable set search_path = '' as $$ select private.page_messages(p_before_seq, p_limit); $$;
create function public.sync_after(p_after_seq bigint, p_limit integer default 100)
returns jsonb language sql stable set search_path = '' as $$ select private.sync_after(p_after_seq, p_limit); $$;
create function public.get_receipts() returns jsonb language sql stable set search_path = '' as $$ select private.get_receipts(); $$;
create function public.ack_received(p_seq bigint) returns jsonb language sql set search_path = '' as $$ select private.update_receipt(p_seq, false); $$;
create function public.mark_read(p_seq bigint) returns jsonb language sql set search_path = '' as $$ select private.update_receipt(p_seq, true); $$;
create function public.get_room_key_check() returns jsonb language sql stable set search_path = '' as $$ select private.get_room_key_check(); $$;
create function public.enroll_room_key_check(p_ciphertext text, p_iv text, p_encryption_version smallint, p_key_version integer)
returns jsonb language sql set search_path = '' as $$ select private.enroll_room_key_check(p_ciphertext, p_iv, p_encryption_version, p_key_version); $$;
create function public.get_profile() returns jsonb language sql stable set search_path = '' as $$ select private.get_profile(); $$;
create function public.list_devices() returns jsonb language sql stable set search_path = '' as $$ select private.list_devices(); $$;
create function public.rename_device(p_session_id uuid, p_label text) returns boolean language sql set search_path = '' as $$ select private.rename_device(p_session_id, p_label); $$;
create function public.enroll_pin(p_user_id uuid, p_session_id uuid, p_pin_proof text)
returns jsonb language sql set search_path = '' as $$ select private.enroll_pin(p_user_id, p_session_id, p_pin_proof); $$;
create function public.change_pin(p_user_id uuid, p_session_id uuid, p_old_pin_proof text, p_new_pin_proof text)
returns jsonb language sql set search_path = '' as $$ select private.change_pin(p_user_id, p_session_id, p_old_pin_proof, p_new_pin_proof); $$;

-- Default ACLs were revoked in the initial migration, but keep the complete
-- interface explicit for projects with legacy Supabase default grants.
revoke all on function public.send_message(uuid,text,text,smallint,integer), public.page_messages(bigint,integer),
    public.sync_after(bigint,integer), public.get_receipts(), public.ack_received(bigint), public.mark_read(bigint),
    public.get_room_key_check(), public.enroll_room_key_check(text,text,smallint,integer), public.get_profile(),
    public.list_devices(), public.rename_device(uuid,text), public.enroll_pin(uuid,uuid,text), public.change_pin(uuid,uuid,text,text)
    from public, anon, authenticated, service_role;
grant execute on function public.send_message(uuid,text,text,smallint,integer), public.page_messages(bigint,integer),
    public.sync_after(bigint,integer), public.get_receipts(), public.ack_received(bigint), public.mark_read(bigint),
    public.get_room_key_check(), public.enroll_room_key_check(text,text,smallint,integer), public.get_profile(),
    public.list_devices(), public.rename_device(uuid,text), private.send_message(uuid,text,text,smallint,integer),
    private.page_messages(bigint,integer), private.sync_after(bigint,integer), private.get_receipts(),
    private.update_receipt(bigint,boolean), private.get_room_key_check(), private.enroll_room_key_check(text,text,smallint,integer),
    private.get_profile(), private.list_devices(), private.rename_device(uuid,text) to authenticated;
grant execute on function public.enroll_pin(uuid,uuid,text), public.change_pin(uuid,uuid,text,text),
    private.enroll_pin(uuid,uuid,text), private.change_pin(uuid,uuid,text,text) to service_role;

-- Postgres Changes checks SELECT RLS per insert/update event. Disallow delete
-- and truncate publication events, which cannot safely authorize removed rows.
-- The native fallback has no Supabase publication, and tests SQL only.
do $$ begin
    if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
        alter publication supabase_realtime set (publish = 'insert, update');
        alter publication supabase_realtime add table public.messages, public.receipts;
    end if;
end $$;
