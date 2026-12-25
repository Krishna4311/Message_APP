-- Synthetic database integration tests; all fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
grant execute on all functions in schema extensions to anon, authenticated, service_role;
set local search_path = public, extensions;
select plan(78);

insert into auth.users (id, email) values
    ('11000000-0000-4000-8000-000000000001', 'a@example.invalid'),
    ('11000000-0000-4000-8000-000000000002', 'b@example.invalid'),
    ('11000000-0000-4000-8000-000000000003', 'c@example.invalid');
insert into auth.sessions (id, user_id, created_at, updated_at) values
    ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000001', now(), now()),
    ('21000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000001', now(), now()),
    ('21000000-0000-4000-8000-000000000003', '11000000-0000-4000-8000-000000000002', now(), now()),
    ('21000000-0000-4000-8000-000000000004', '11000000-0000-4000-8000-000000000003', now(), now());
insert into private.members (user_id, slot, display_name) values
    ('11000000-0000-4000-8000-000000000001', 'A', 'Synthetic A'),
    ('11000000-0000-4000-8000-000000000002', 'B', 'Synthetic B');

create function pg_temp.as_session(p_user uuid, p_session uuid) returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_user,
        'session_id', p_session, 'exp', floor(extract(epoch from now()) + 3600), 'is_anonymous', false)::text, true);
end;
$$;
grant execute on function pg_temp.as_session(uuid,uuid) to authenticated;

set local role anon;
select throws_ok('select public.page_messages()', '42501', null, 'anonymous cannot call history RPC');
select throws_ok('select public.get_profile()', '42501', null, 'anonymous cannot get profile');
select throws_ok('select public.get_receipts()', '42501', null, 'anonymous cannot read receipts');
reset role;
set local role authenticated;
select pg_temp.as_session('11000000-0000-4000-8000-000000000003', '21000000-0000-4000-8000-000000000004');
select throws_ok('select public.get_profile()', '42501', null, 'third user profile denied');
select pg_temp.as_session('11000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001');
select is(public.get_profile()->>'pin_enrolled', 'false', 'first member needs PIN enrollment');
select is(public.get_profile()->>'unlocked', 'false', 'profile reports locked state');
select is(public.get_profile()->>'partner_id', null::text, 'locked profile omits partner');
select throws_ok('select public.page_messages()', '42501', null, 'locked member history denied');
select throws_ok('select public.sync_after(0)', '42501', null, 'locked member sync denied');
select throws_ok('select public.get_room_key_check()', '42501', null, 'locked member key check denied');
select throws_ok('select public.get_receipts()', '42501', null, 'locked member receipts denied');
select throws_ok('select public.list_devices()', '42501', null, 'locked member device list denied');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001', repeat('A',43), repeat('A',16), 1::smallint, 1)$$,
    '42501', null, 'locked member send denied');
select throws_ok($$select public.enroll_pin('11000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001', repeat('a',64))$$,
    '42501', null, 'browser cannot call privileged PIN enrollment');
reset role;

set local role service_role;
select is(public.enroll_pin('11000000-0000-4000-8000-000000000003','21000000-0000-4000-8000-000000000004',repeat('c',64))->>'code',
    'forbidden', 'third user cannot enroll PIN');
select is(public.enroll_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001',repeat('a',64))->>'code',
    'unlocked', 'trusted enrollment creates first session grant');
select is(public.enroll_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000002',repeat('a',64))->>'code',
    'pin_already_enrolled', 'enrollment cannot overwrite existing PIN');
select is(public.verify_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000002',repeat('a',64))->>'code',
    'unlocked', 'separate session explicitly unlocked');
select is(public.enroll_pin('11000000-0000-4000-8000-000000000002','21000000-0000-4000-8000-000000000003',repeat('b',64))->>'code',
    'unlocked', 'partner enrolls a separate PIN');
reset role;
select is((select hash_version from private.pin_credentials where user_id = '11000000-0000-4000-8000-000000000001'), 2::smallint, 'enrollment uses peppered hash version');
select ok((select pin_hash <> repeat('a',64) from private.pin_credentials where user_id = '11000000-0000-4000-8000-000000000001'), 'proof is stored only as bcrypt hash');

set local role authenticated;
select is(public.get_profile()->>'unlocked', 'true', 'unlocked profile reports grant');
select is(public.get_profile()->>'partner_id', '11000000-0000-4000-8000-000000000002', 'unlocked profile includes partner');
select is(public.get_room_key_check(), null::jsonb, 'fresh room has no encrypted key check');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',43),repeat('A',16),1::smallint,1)$$,
    '22023', null, 'send before key check is rejected');
select is(public.enroll_room_key_check(repeat('A',43),repeat('A',16),1::smallint,1)->>'ciphertext', repeat('A',43), 'first key check stored');
select is(public.enroll_room_key_check(repeat('B',42)||'A',repeat('A',16),1::smallint,1)->>'ciphertext', repeat('A',43), 'reenrollment returns immutable first check');
select throws_ok('update public.room_key_checks set key_version=2', '42501', null, 'direct key check overwrite denied');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001','not%base64',repeat('A',16),1::smallint,1)$$,
    '22023', null, 'malformed base64url rejected');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',42)||'B',repeat('A',16),1::smallint,1)$$,
    '22023', null, 'noncanonical base64url rejected');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',43),repeat('A',15),1::smallint,1)$$,
    '22023', null, 'wrong IV length rejected');
select is(public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',43),repeat('A',16),1::smallint,1)->>'seq', '1', 'first send commits canonical sequence');
select is(public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',43),repeat('A',16),1::smallint,1)->>'sender_id',
    '11000000-0000-4000-8000-000000000001', 'retry derives correct sender');
select is(public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',43),repeat('A',16),1::smallint,1)->>'seq', '1', 'retry returns original sequence');
select is((select count(*) from public.messages), 1::bigint, 'retry does not append');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001',repeat('B',42)||'A',repeat('A',16),1::smallint,1)$$,
    '23505', null, 'conflicting ciphertext under same UUID rejected');
select is((select next_seq from public.room), 2::bigint, 'failed and repeated sends do not consume sequence');
select pg_temp.as_session('11000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000003');
select throws_ok($$select public.send_message('31000000-0000-4000-8000-000000000001',repeat('A',43),repeat('A',16),1::smallint,1)$$,
    '23505', null, 'partner cannot reuse first sender UUID');
select is(public.send_message('31000000-0000-4000-8000-000000000002',repeat('B',42)||'A',repeat('A',16),1::smallint,1)->>'seq', '2', 'partner send gets next committed sequence');

-- More than one independently paginated history and catch-up window.
do $$ begin
    for n in 3..1012 loop
        perform public.send_message(('31000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
            repeat('A',43), repeat('A',16), 1::smallint, 1);
    end loop;
end $$;
select is((select count(*) from public.messages), 1012::bigint, 'all 1012 committed messages are retained');
select is(jsonb_array_length(public.page_messages()->'messages'), 50, 'default history page contains 50');
select is(public.page_messages()->'messages'->0->>'seq', '963', 'latest history page is ascending');
select is(public.page_messages()->>'next_cursor', '963', 'older cursor matches oldest row');
select is(public.page_messages()->>'has_more', 'true', 'older history advertised');
select is(public.page_messages(963,50)->'messages'->0->>'seq', '913', 'older page has no overlap');
select is(jsonb_array_length(public.page_messages(14,50)->'messages'), 13, 'oldest page includes all remaining rows');
select is(public.page_messages(14,50)->'messages'->0->>'seq', '1', 'first committed row is reachable');
select is(public.page_messages(14,50)->>'has_more', 'false', 'oldest page terminates');
select is(public.sync_after(0,100)->>'next_cursor', '100', 'sync advances contiguous forward cursor');
select is(public.sync_after(100,100)->'messages'->0->>'seq', '101', 'following catch-up starts next sequence');
select is(public.sync_after(1000,100)->>'next_cursor', '1012', 'final sync page advances to newest');
select is(public.sync_after(1012,100)->>'has_more', 'false', 'no missing catch-up rows');
select throws_ok('select public.page_messages(null,101)', '22023', null, 'page size bound enforced');
select throws_ok('select public.sync_after(-1)', '22023', null, 'negative sync cursor rejected');
select is(jsonb_array_length(public.get_receipts()), 2, 'receipt response includes exactly two participants');
select is(public.ack_received(10)->>'received_seq', '10', 'received cursor advances');
select is(public.ack_received(3)->>'received_seq', '10', 'out-of-order receive cannot regress cursor');
select is(public.mark_read(12)->>'read_seq', '12', 'read cursor advances');
select is(public.mark_read(6)->>'received_seq', '12', 'read implies received and never regresses it');
select is(public.mark_read(6)->>'read_seq', '12', 'out-of-order read cannot regress cursor');
select throws_ok('select public.mark_read(1013)', '22023', null, 'future receipt cursor rejected');
select throws_ok('update public.receipts set read_seq=0', '42501', null, 'direct receipt update denied');
select is(jsonb_array_length(public.list_devices()), 1, 'partner sees only own device');
select is(public.rename_device('21000000-0000-4000-8000-000000000001','forged'), false, 'partner cannot rename another device');
select pg_temp.as_session('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001');
select is(public.get_receipts()->0->>'received_seq', '0', 'own cursor unaffected by partner receipt');
select is(jsonb_array_length(public.list_devices()), 2, 'first member sees both own device sessions');
select ok(public.rename_device('21000000-0000-4000-8000-000000000001','Synthetic laptop'), 'own device label updated');
select is((select item->>'label' from jsonb_array_elements(public.list_devices()) item
    where item->>'session_id'='21000000-0000-4000-8000-000000000001'), 'Synthetic laptop', 'renamed label is returned');
reset role;

set local role service_role;
select is(public.change_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001',repeat('c',64),repeat('d',64))->>'code',
    'wrong_pin', 'PIN change verifies old PIN');
select is(public.change_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001',repeat('a',64),repeat('d',64))->>'code',
    'pin_changed', 'verified PIN change commits new hash');
reset role;
set local role authenticated;
select is(public.get_profile()->>'unlocked', 'false', 'PIN change invalidates initiating grant');
select pg_temp.as_session('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000002');
select is(public.get_profile()->>'unlocked', 'false', 'PIN change invalidates every own session grant');
select throws_ok('select public.page_messages()', '42501', null, 'old grant cannot read after PIN change');
select pg_temp.as_session('11000000-0000-4000-8000-000000000002','21000000-0000-4000-8000-000000000003');
select is(public.get_profile()->>'unlocked', 'true', 'partner grant unaffected by PIN change');
reset role;
set local role service_role;
select is(public.verify_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001',repeat('a',64))->>'code',
    'wrong_pin', 'old proof no longer unlocks');
select is(public.verify_pin('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001',repeat('d',64))->>'code',
    'unlocked', 'new proof unlocks');
reset role;
update auth.sessions set not_after = now() - interval '1 second' where id='21000000-0000-4000-8000-000000000001';
set local role authenticated;
select pg_temp.as_session('11000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001');
select throws_ok('select public.get_profile()', '42501', null, 'expired Auth session denies profile');
select throws_ok('select public.page_messages()', '42501', null, 'expired Auth session denies history despite grant');
reset role;
select * from finish();
rollback;
