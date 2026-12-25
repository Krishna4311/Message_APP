-- Optional additive migration for private Realtime Presence on the fixed room.
-- Apply only after owner review. Existing chat, auth, and keys require no change
-- and no re-registration; the client fails closed silently if this is absent.
-- Note: RLS is already enabled by Supabase on realtime.messages; do NOT run
-- ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY (throws permission error).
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
