-- Optional additive migration for private Realtime Presence AND partner
-- "online / last online" timestamps on the fixed room.
-- Apply once in Supabase Dashboard -> SQL Editor. Existing chat, auth, and
-- encryption keys require no change and no re-registration; the client fails
-- closed gracefully if this migration has not been applied yet.
-- Note: RLS is already enabled by Supabase on realtime.messages; do NOT run
-- ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY (throws 42501).
do $$
begin
    if to_regclass('realtime.messages') is not null then
        if not exists (
            select 1 from pg_policies
            where schemaname = 'realtime'
              and tablename = 'messages'
              and policyname = 'unlocked_room_presence_read'
        ) then
            execute $policy$
                create policy unlocked_room_presence_read on realtime.messages
                    for select to authenticated
                    using (
                        extension = 'presence'
                        and (select realtime.topic()) = 'room:00000000-0000-4000-8000-000000000001:presence'
                        and (select private.can_access_room())
                    )
            $policy$;
        end if;
        if not exists (
            select 1 from pg_policies
            where schemaname = 'realtime'
              and tablename = 'messages'
              and policyname = 'unlocked_room_presence_write'
        ) then
            execute $policy$
                create policy unlocked_room_presence_write on realtime.messages
                    for insert to authenticated
                    with check (
                        extension = 'presence'
                        and (select realtime.topic()) = 'room:00000000-0000-4000-8000-000000000001:presence'
                        and (select private.can_access_room())
                    )
            $policy$;
        end if;
    end if;
end $$;

create table if not exists private.member_presence (
    user_id uuid primary key references private.members(user_id) on delete restrict,
    last_seen_at timestamptz not null default now()
);

alter table private.member_presence enable row level security;
revoke all on private.member_presence from public, anon, authenticated, service_role;

create or replace function private.get_partner_last_seen()
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    partner_seen timestamptz;
begin
    if not private.can_access_room() then
        raise exception using errcode = '42501', message = 'forbidden';
    end if;
    select coalesce(mp.last_seen_at, max(d.last_active_at))
      into partner_seen
      from private.members m
      left join private.member_presence mp on mp.user_id = m.user_id
      left join private.devices d on d.user_id = m.user_id and d.revoked_at is null
     where m.user_id <> caller
     group by mp.last_seen_at;
    return partner_seen;
end;
$$;

create or replace function private.touch_presence()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
begin
    if not private.can_access_room() then
        raise exception using errcode = '42501', message = 'forbidden';
    end if;
    insert into private.member_presence (user_id, last_seen_at)
    values (caller, now())
    on conflict (user_id) do update set last_seen_at = now();
    return private.get_partner_last_seen();
end;
$$;

create or replace function public.get_partner_last_seen()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
    select private.get_partner_last_seen();
$$;

create or replace function public.touch_presence()
returns timestamptz
language sql
security definer
set search_path = ''
as $$
    select private.touch_presence();
$$;

revoke all on function private.get_partner_last_seen(), private.touch_presence(),
    public.get_partner_last_seen(), public.touch_presence()
    from public, anon, authenticated, service_role;
grant execute on function public.get_partner_last_seen(), public.touch_presence()
    to authenticated;
