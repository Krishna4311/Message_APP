-- Idempotent ephemeral typing policies on the existing private room.
-- Apply once after 20261225000100_presence.sql in Supabase Dashboard -> SQL Editor.
-- No stored messages, grants, or key changes.
do $$
begin
    if to_regclass('realtime.messages') is not null then
        if not exists (
            select 1 from pg_policies
            where schemaname = 'realtime'
              and tablename = 'messages'
              and policyname = 'unlocked_room_typing_read'
        ) then
            execute $policy$
                create policy unlocked_room_typing_read on realtime.messages
                    for select to authenticated
                    using (
                        extension = 'broadcast'
                        and (select realtime.topic()) = 'room:00000000-0000-4000-8000-000000000001:presence'
                        and (select private.can_access_room())
                    )
            $policy$;
        end if;
        if not exists (
            select 1 from pg_policies
            where schemaname = 'realtime'
              and tablename = 'messages'
              and policyname = 'unlocked_room_typing_write'
        ) then
            execute $policy$
                create policy unlocked_room_typing_write on realtime.messages
                    for insert to authenticated
                    with check (
                        extension = 'broadcast'
                        and (select realtime.topic()) = 'room:00000000-0000-4000-8000-000000000001:presence'
                        and (select private.can_access_room())
                    )
            $policy$;
        end if;
    end if;
end $$;
