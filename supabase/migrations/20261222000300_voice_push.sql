-- Private voice Storage and durable generic push jobs. Run after the core
-- message transaction is installed. No provider credentials live in SQL.
create table private.voice_budget (
    singleton boolean primary key default true check (singleton),
    budget_bytes bigint not null check (budget_bytes between 1 and 1000000000)
);
insert into private.voice_budget (budget_bytes) values (1000000000);
alter table private.voice_budget enable row level security;

create table public.audio_assets (
    id uuid primary key,
    owner_id uuid not null references private.members(user_id) on delete restrict,
    object_path text not null unique check (object_path = '00000000-0000-4000-8000-000000000001/' || id::text),
    ciphertext_size bigint not null check (ciphertext_size between 16 and 2097152),
    state text not null default 'pending' check (state in ('pending', 'ready', 'deleting', 'cancelled')),
    message_id uuid unique references public.messages(id) on delete restrict,
    created_at timestamptz not null default now(),
    cleanup_after timestamptz not null default now() + interval '24 hours',
    cleanup_token uuid,
    cleanup_lease_until timestamptz,
    check ((state = 'ready') = (message_id is not null)),
    check ((cleanup_token is null) = (cleanup_lease_until is null)),
    check (cleanup_token is null or state = 'deleting')
);
alter table public.messages add constraint messages_audio_asset_fk foreign key (audio_id) references public.audio_assets(id) on delete restrict;
create index audio_assets_cleanup_idx on public.audio_assets(state, cleanup_after);
alter table public.audio_assets enable row level security;
revoke all on private.voice_budget, public.audio_assets from public, anon, authenticated, service_role;
-- Only committed assets are exposed to unlocked participants. Reservations and
-- cleanup lease internals stay server-only.
create policy audio_asset_read on public.audio_assets for select to authenticated
    using (state = 'ready' and (select private.can_access_room()));
grant select (id, owner_id, object_path, ciphertext_size, state, message_id, created_at) on public.audio_assets to authenticated;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('voice', 'voice', false, 2097152, array['application/octet-stream']);

-- Charge the full per-object limit while an upload is pending, because the
-- Storage authorization probe can run before actual object size is available.
-- Exactly-sized successful finalization releases unused reservation capacity.
create function private.voice_usage() returns bigint language sql stable set search_path = '' as $$
    select coalesce(sum(case when a.state = 'ready' then a.ciphertext_size
        when a.state in ('pending', 'deleting') or exists (
            select 1 from storage.objects o where o.bucket_id = 'voice' and o.name = a.object_path
        ) then 2097152 else 0 end), 0)::bigint
    from public.audio_assets a;
$$;

create function public.voice_quota() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    budget bigint;
    used bigint;
    percent numeric;
begin
    if not private.can_access_room() then raise exception 'forbidden' using errcode = '42501'; end if;
    select budget_bytes into strict budget from private.voice_budget;
    used := private.voice_usage();
    percent := used::numeric * 100 / budget;
    return jsonb_build_object('used_bytes', used, 'budget_bytes', budget,
        'percentage', round(percent, 1), 'state', case when percent >= 90 then 'blocked'
        when percent >= 85 then 'maintenance' when percent >= 70 then 'warning' else 'normal' end);
end;
$$;

create function public.reserve_audio(p_id uuid, p_size bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    viewer uuid := private.require_unlocked();
    asset public.audio_assets%rowtype;
    budget bigint;
begin
    if p_id is null or p_size is null or p_size not between 16 and 2097152 then
        raise exception 'invalid_audio_size' using errcode = '22023';
    end if;
    perform 1 from public.room where id = '00000000-0000-4000-8000-000000000001' for update;
    select * into asset from public.audio_assets where id = p_id for update;
    if found then
        if asset.owner_id <> viewer or asset.ciphertext_size <> p_size or asset.state not in ('pending','ready')
            or (asset.state = 'pending' and asset.cleanup_after <= clock_timestamp()) then
            raise exception 'audio_reservation_conflict' using errcode = '23505';
        end if;
    else
        select budget_bytes into strict budget from private.voice_budget where singleton for update;
        if (private.voice_usage() + 2097152)::numeric * 100 > budget::numeric * 90 then
            raise exception 'voice_quota_exceeded' using errcode = '22023';
        end if;
        insert into public.audio_assets (id, owner_id, object_path, ciphertext_size)
        values (p_id, viewer, '00000000-0000-4000-8000-000000000001/' || p_id::text, p_size)
        returning * into asset;
    end if;
    return jsonb_build_object('id', asset.id, 'object_path', asset.object_path,
        'ciphertext_size', asset.ciphertext_size, 'state', asset.state);
end;
$$;

-- Storage's operation-aware helpers are required: granting unrestricted
-- SELECT/INSERT would permit signed URLs that bypass later lock/revocation.
-- Only standard, non-upserting uploads and authenticated downloads are allowed.
create function private.can_upload_audio(p_path text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
    if not private.can_access_room() then return false; end if;
    -- Serialize the provider's final upload authorization with cancellation and
    -- cleanup. No storage object lock is needed by application finalization.
    perform 1 from private.members where user_id = auth.uid() for update;
    if not private.can_access_room() then return false; end if;
    perform 1 from public.audio_assets where object_path = p_path and owner_id = auth.uid()
        and state = 'pending' and cleanup_after > clock_timestamp() for update;
    return found;
end;
$$;

create function private.can_read_audio(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
    select private.can_access_room() and exists (
        select 1 from public.audio_assets a join public.messages m on m.id = a.message_id and m.audio_id = a.id
        where a.object_path = p_path and a.state = 'ready'
    );
$$;

create policy voice_upload on storage.objects for insert to authenticated
    with check (bucket_id = 'voice' and storage.allow_only_operation('object.upload')
        and private.can_upload_audio(name));
create policy voice_download on storage.objects for select to authenticated
    using (bucket_id = 'voice' and storage.allow_only_operation('object.get_authenticated')
        and private.can_read_audio(name));
-- Some Storage versions use INSERT ... RETURNING when probing upload rights.
-- Permit the owned pending row only during that operation, never signed URLs.
create policy voice_upload_return on storage.objects for select to authenticated
    using (bucket_id = 'voice' and storage.allow_only_operation('object.upload')
        and private.can_upload_audio(name));

create function public.send_audio(p_id uuid, p_ciphertext text, p_iv text, p_encryption_version smallint,
    p_key_version integer, p_audio_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    viewer uuid := private.require_unlocked();
    asset public.audio_assets%rowtype;
    committed public.messages%rowtype;
    observed_size text;
    observed_mime text;
begin
    perform 1 from public.room where id = '00000000-0000-4000-8000-000000000001' for update;
    select * into asset from public.audio_assets where id = p_audio_id and owner_id = viewer for update;
    if not found or asset.state not in ('pending','ready') then
        raise exception 'audio_reservation_missing' using errcode = '22023';
    end if;
    if asset.state = 'ready' and asset.message_id is distinct from p_id then
        raise exception 'audio_reservation_conflict' using errcode = '23505';
    end if;
    if asset.state = 'pending' then
        if asset.cleanup_after <= clock_timestamp() then raise exception 'audio_reservation_expired' using errcode = '22023'; end if;
        select o.metadata->>'size', o.metadata->>'mimetype' into observed_size, observed_mime
        from storage.objects o where o.bucket_id = 'voice' and o.name = asset.object_path;
        if observed_size is null or observed_size !~ '^[0-9]{1,7}$' or observed_mime is distinct from 'application/octet-stream' then
            raise exception 'audio_upload_incomplete' using errcode = '22023';
        end if;
        if observed_size::bigint <> asset.ciphertext_size then
            raise exception 'audio_size_mismatch' using errcode = '22023';
        end if;
    end if;
    committed := private.commit_message(p_id, 'audio', private.decode_base64url(p_ciphertext,65552),
        private.decode_base64url(p_iv,12), p_encryption_version, p_key_version, p_audio_id);
    if asset.state = 'pending' then
        update public.audio_assets set state = 'ready', message_id = committed.id where id = asset.id;
    end if;
    return private.message_json(committed);
end;
$$;

create function public.cancel_audio(p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare viewer uuid := private.require_unlocked();
begin
    perform 1 from public.room where id = '00000000-0000-4000-8000-000000000001' for update;
    update public.audio_assets a set state = 'deleting', cleanup_after = clock_timestamp() + interval '15 minutes'
    where a.id = p_id and a.owner_id = viewer and a.state = 'pending'
        and not exists (select 1 from public.messages m where m.audio_id = a.id);
    return found;
end;
$$;

-- Workers claim, delete through Storage API, and acknowledge absence. Database
-- metadata is never deleted directly. Cancelled rows are durable path tombstones.
create function public.claim_audio_cleanup(p_limit integer default 8) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
    perform 1 from public.room where id = '00000000-0000-4000-8000-000000000001' for update;
    with candidates as (
        select a.id from public.audio_assets a where a.state in ('pending','deleting','cancelled')
        and a.cleanup_after <= clock_timestamp() and (a.cleanup_lease_until is null or a.cleanup_lease_until <= clock_timestamp())
        and (a.state <> 'cancelled' or exists (select 1 from storage.objects o where o.bucket_id = 'voice' and o.name = a.object_path))
        and not exists (select 1 from public.messages m where m.audio_id = a.id)
        order by a.cleanup_after, a.id limit greatest(0,least(coalesce(p_limit,0),20)) for update skip locked
    ), claimed as (
        update public.audio_assets a set state = 'deleting', cleanup_token = gen_random_uuid(),
            cleanup_lease_until = clock_timestamp() + interval '2 minutes'
        from candidates c where a.id = c.id returning a.id, a.object_path, a.cleanup_token
    ) select coalesce(jsonb_agg(to_jsonb(claimed)), '[]'::jsonb) into result from claimed;
    return result;
end;
$$;

create function public.finish_audio_cleanup(p_id uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
    perform 1 from public.room where id = '00000000-0000-4000-8000-000000000001' for update;
    update public.audio_assets a set state = 'cancelled', cleanup_token = null, cleanup_lease_until = null
    where a.id = p_id and a.state = 'deleting' and a.cleanup_token = p_token
        and not exists (select 1 from storage.objects o where o.bucket_id = 'voice' and o.name = a.object_path)
        and not exists (select 1 from public.messages m where m.audio_id = a.id);
    return found;
end;
$$;

-- Exactly one push subscription per Auth device/session. Lock alone keeps a
-- subscription active, but revoked/expired/signed-out sessions are ineligible.
create table private.push_subscriptions (
    id uuid primary key default gen_random_uuid(),
    session_id uuid not null unique,
    user_id uuid not null,
    endpoint text not null unique,
    p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
    auth_key text not null check (auth_key ~ '^[A-Za-z0-9_-]{22}$'),
    enabled boolean not null default true,
    expiration_at timestamptz,
    last_success_at timestamptz,
    created_at timestamptz not null default now(),
    foreign key (session_id, user_id) references private.devices(session_id, user_id) on delete restrict
);

create table private.push_outbox (
    id uuid primary key default gen_random_uuid(),
    message_id uuid not null references public.messages(id) on delete restrict,
    subscription_id uuid not null references private.push_subscriptions(id) on delete cascade,
    state text not null default 'pending' check (state in ('pending','sending','sent','failed')),
    attempts integer not null default 0 check (attempts between 0 and 12),
    next_attempt_at timestamptz not null default now(),
    expires_at timestamptz not null default now() + interval '24 hours',
    claim_token uuid,
    lease_until timestamptz,
    last_error text check (last_error in ('retryable','permanent','expired','inactive','gone','attempts_exhausted')),
    unique(message_id, subscription_id),
    check ((claim_token is null) = (lease_until is null)),
    check ((state = 'sending') = (claim_token is not null))
);
create index push_outbox_due_idx on private.push_outbox(state,next_attempt_at);
alter table private.push_subscriptions enable row level security;
alter table private.push_outbox enable row level security;
revoke all on private.push_subscriptions, private.push_outbox from public, anon, authenticated, service_role;

create function private.valid_push_endpoint(p_endpoint text) returns boolean language sql immutable set search_path = '' as $$
    select coalesce(length(p_endpoint) <= 2048 and p_endpoint !~ '[[:space:][:cntrl:]#]' and strpos(p_endpoint, chr(92)) = 0
        and p_endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com)/[^/].*$', false);
$$;
alter table private.push_subscriptions add constraint push_subscription_endpoint_valid check (private.valid_push_endpoint(endpoint));

create function private.push_active(sub private.push_subscriptions) returns boolean language sql stable set search_path = '' as $$
    select sub.enabled and (sub.expiration_at is null or sub.expiration_at > statement_timestamp())
        and private.is_active_session(sub.user_id, sub.session_id);
$$;

create function public.register_push(p_endpoint text, p_p256dh text, p_auth text, p_expiration_at timestamptz default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
    viewer uuid := private.require_unlocked();
    session uuid := private.request_session_id();
    existing private.push_subscriptions%rowtype;
begin
    if not private.valid_push_endpoint(p_endpoint) or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
        or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}$'
        or (p_expiration_at is not null and p_expiration_at <= clock_timestamp()) then
        raise exception 'invalid_push_subscription' using errcode = '22023';
    end if;
    -- Serialize subscription changes across both members and with message
    -- commits. An active subscription cannot be appropriated by another session.
    perform 1 from public.room where id = '00000000-0000-4000-8000-000000000001' for update;
    select * into existing from private.push_subscriptions where endpoint = p_endpoint for update;
    if found and existing.session_id <> session then
        if private.push_active(existing) then raise exception 'push_endpoint_already_registered' using errcode = '23505'; end if;
        delete from private.push_subscriptions where id = existing.id;
    end if;
    select * into existing from private.push_subscriptions where session_id = session for update;
    if found and (existing.endpoint <> p_endpoint or existing.p256dh <> p_p256dh or existing.auth_key <> p_auth or not existing.enabled) then
        -- A replaced subscription must not inherit notifications queued for an
        -- old endpoint/key pair or jobs already claimed by a worker.
        delete from private.push_subscriptions where id = existing.id;
    end if;
    insert into private.push_subscriptions (session_id,user_id,endpoint,p256dh,auth_key,expiration_at)
    values (session,viewer,p_endpoint,p_p256dh,p_auth,p_expiration_at)
    on conflict (session_id) do update set enabled = true, expiration_at = excluded.expiration_at;
    return true;
end;
$$;

create function public.unsubscribe_push() returns boolean language plpgsql security definer set search_path = '' as $$
begin
    perform 1 from private.members where user_id = auth.uid() for update;
    if not private.is_active_session(auth.uid(), private.request_session_id()) then return false; end if;
    delete from private.push_subscriptions where session_id = private.request_session_id() and user_id = auth.uid();
    return true;
end;
$$;

create function public.push_enabled() returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
    if not private.can_access_room() then raise exception 'forbidden' using errcode = '42501'; end if;
    return exists (select 1 from private.push_subscriptions s
        where s.session_id = private.request_session_id() and s.user_id = auth.uid() and private.push_active(s));
end;
$$;

create function private.disable_revoked_push() returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if new.revoked_at is not null and old.revoked_at is null then
        delete from private.push_subscriptions where session_id = new.session_id;
    end if;
    return new;
end;
$$;
create trigger revoke_push_device after update of revoked_at on private.devices
for each row execute function private.disable_revoked_push();

create function private.queue_generic_push() returns trigger language plpgsql security definer set search_path = '' as $$
begin
    insert into private.push_outbox(message_id,subscription_id)
    select new.id, s.id from private.push_subscriptions s
    where s.user_id <> new.sender_id and private.push_active(s)
    on conflict (message_id,subscription_id) do nothing;
    return new;
end;
$$;
create trigger queue_push_after_message after insert on public.messages
for each row execute function private.queue_generic_push();

create function public.push_work_pending() returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from private.push_outbox o where o.state in ('pending','sending') and o.next_attempt_at <= statement_timestamp())
        or exists (select 1 from public.audio_assets a where a.state in ('pending','deleting') and a.cleanup_after <= statement_timestamp())
        or exists (select 1 from public.audio_assets a join storage.objects o on o.name = a.object_path and o.bucket_id = 'voice'
            where a.state = 'cancelled');
$$;

-- Claim metadata only. Endpoint/key data is fetched with the claim token just
-- before network transmission so revoked or changed subscriptions are skipped.
create function public.claim_push_jobs(p_limit integer default 8) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
    delete from private.push_outbox where state in ('sent','failed') and expires_at < clock_timestamp() - interval '7 days';
    update private.push_outbox o set state = 'failed', claim_token = null, lease_until = null,
        last_error = case when o.expires_at <= clock_timestamp() then 'expired'
            when o.attempts >= 12 then 'attempts_exhausted' else 'inactive' end
    where o.state in ('pending','sending') and (o.state = 'pending' or o.lease_until <= clock_timestamp())
        and (o.expires_at <= clock_timestamp() or o.attempts >= 12 or not exists (
            select 1 from private.push_subscriptions s where s.id = o.subscription_id and private.push_active(s)));
    with candidates as (
        select o.id from private.push_outbox o where o.state in ('pending','sending')
            and o.next_attempt_at <= clock_timestamp() and (o.lease_until is null or o.lease_until <= clock_timestamp())
            and o.expires_at > clock_timestamp() and o.attempts < 12
            and exists (select 1 from private.push_subscriptions s where s.id = o.subscription_id and private.push_active(s))
            order by o.next_attempt_at, o.id limit greatest(0,least(coalesce(p_limit,0),20)) for update skip locked
    ), claimed as (
        update private.push_outbox o set state = 'sending', attempts = attempts + 1,
            claim_token = gen_random_uuid(), lease_until = clock_timestamp() + interval '2 minutes'
        from candidates c where o.id = c.id returning o.id, o.claim_token
    ) select coalesce(jsonb_agg(to_jsonb(claimed)), '[]'::jsonb) into result from claimed;
    return result;
end;
$$;

create function public.push_job_subscription(p_id uuid, p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth_key))
    from private.push_outbox o join private.push_subscriptions s on s.id = o.subscription_id
    where o.id = p_id and o.claim_token = p_token and o.state = 'sending' and o.lease_until > statement_timestamp()
        and o.expires_at > statement_timestamp() and private.push_active(s);
$$;

create function public.finish_push_job(p_id uuid, p_token uuid, p_outcome text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare job private.push_outbox%rowtype;
begin
    if p_outcome not in ('sent','retryable','permanent','gone','inactive') or p_outcome is null then
        raise exception 'invalid_push_outcome' using errcode = '22023';
    end if;
    -- Subscription registration/removal locks the subscription before cascading
    -- into jobs. Follow the same order so a worker and logout cannot deadlock.
    select * into job from private.push_outbox where id = p_id and claim_token = p_token and state = 'sending';
    if not found then return false; end if;
    perform 1 from private.push_subscriptions where id = job.subscription_id for update;
    if not found then return false; end if;
    select * into job from private.push_outbox where id = p_id and claim_token = p_token and state = 'sending' for update;
    if not found then return false; end if;
    if p_outcome = 'gone' then
        -- Removing the stale subscription also removes its queued jobs.
        delete from private.push_subscriptions where id = job.subscription_id;
        return true;
    end if;
    if p_outcome = 'sent' then
        update private.push_subscriptions set last_success_at = clock_timestamp() where id = job.subscription_id;
        update private.push_outbox set state='sent', claim_token=null, lease_until=null, last_error=null where id=job.id;
    elsif p_outcome = 'retryable' and job.attempts < 12 and job.expires_at > clock_timestamp() then
        update private.push_outbox set state='pending', claim_token=null, lease_until=null, last_error='retryable',
            next_attempt_at=least(job.expires_at,clock_timestamp() + least(3600, power(2,job.attempts)*30) * interval '1 second') where id=job.id;
    else
        update private.push_outbox set state='failed', claim_token=null, lease_until=null,
            last_error=case when job.attempts >= 12 then 'attempts_exhausted' when job.expires_at <= clock_timestamp() then 'expired' else p_outcome end
            where id=job.id;
    end if;
    return true;
end;
$$;

-- Browser roles can use only the scoped public RPCs and the two Storage policy
-- helpers. Service workers get narrowly scoped claims and acknowledgments.
revoke all on function private.voice_usage(), private.can_upload_audio(text), private.can_read_audio(text),
    private.valid_push_endpoint(text), private.push_active(private.push_subscriptions), private.disable_revoked_push(),
    private.queue_generic_push() from public, anon, authenticated, service_role;
revoke all on function public.voice_quota(), public.reserve_audio(uuid,bigint), public.send_audio(uuid,text,text,smallint,integer,uuid),
    public.cancel_audio(uuid), public.register_push(text,text,text,timestamptz), public.unsubscribe_push(), public.push_enabled(),
    public.claim_audio_cleanup(integer), public.finish_audio_cleanup(uuid,uuid), public.push_work_pending(),
    public.claim_push_jobs(integer), public.push_job_subscription(uuid,uuid), public.finish_push_job(uuid,uuid,text)
    from public, anon, authenticated, service_role;
grant execute on function private.can_upload_audio(text), private.can_read_audio(text) to authenticated;
grant execute on function public.voice_quota(), public.reserve_audio(uuid,bigint), public.send_audio(uuid,text,text,smallint,integer,uuid),
    public.cancel_audio(uuid), public.register_push(text,text,text,timestamptz), public.unsubscribe_push(), public.push_enabled() to authenticated;
grant execute on function public.claim_audio_cleanup(integer), public.finish_audio_cleanup(uuid,uuid), public.push_work_pending(),
    public.claim_push_jobs(integer), public.push_job_subscription(uuid,uuid), public.finish_push_job(uuid,uuid,text) to service_role;
