-- Run only in a disposable local database after applying the migrations.
-- Synthetic Auth rows and claims exercise database roles/RLS, not JWT signing.
begin;
create extension if not exists pgtap with schema extensions;
-- The migration's default ACL also applies to newly installed test helpers.
-- This temporary test-only grant rolls back with the transaction.
grant execute on all functions in schema extensions to anon, authenticated, service_role;
set local search_path = public, extensions;
select plan(58);

insert into auth.users (id, email) values
    ('10000000-0000-4000-8000-000000000001', 'a@example.invalid'),
    ('10000000-0000-4000-8000-000000000002', 'b@example.invalid'),
    ('10000000-0000-4000-8000-000000000003', 'c@example.invalid');
insert into auth.sessions (id, user_id, created_at, updated_at) values
    ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', now(), now()),
    ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', now(), now()),
    ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', now(), now()),
    ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000002', now(), now()),
    ('20000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000003', now(), now());
insert into private.members (user_id, slot, display_name) values
    ('10000000-0000-4000-8000-000000000001', 'A', 'Synthetic A'),
    ('10000000-0000-4000-8000-000000000002', 'B', 'Synthetic B');
insert into private.pin_credentials (user_id, pin_hash, hash_version)
select user_id, extensions.crypt('654321', extensions.gen_salt('bf', 10)), 1 from private.members;
insert into public.messages (id, room_id, seq, sender_id, kind, ciphertext, iv, encryption_version, key_version)
values ('30000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 1,
    '10000000-0000-4000-8000-000000000001', 'text', decode(repeat('ab', 32), 'hex'),
    decode(repeat('aa', 12), 'hex'), 1, 1);
insert into public.room_key_checks (room_id, key_version, encryption_version, ciphertext, iv)
values ('00000000-0000-4000-8000-000000000001', 1, 1, decode(repeat('cd', 32), 'hex'), decode(repeat('bb', 12), 'hex'));

-- The slot and room constraints apply even to a privileged writer.
select throws_ok($$insert into private.members (user_id, slot, display_name)
    values ('10000000-0000-4000-8000-000000000003', 'C', 'Synthetic C')$$, '23514', null, 'third member slot fails');
select throws_ok($$insert into private.members (user_id, slot, display_name)
    values ('10000000-0000-4000-8000-000000000003', 'A', 'Synthetic C')$$, '23505', null, 'duplicate member slot fails');
select throws_ok($$insert into public.room (id) values ('00000000-0000-4000-8000-000000000002')$$,
    '23514', null, 'second room fails');

set local role anon;
select throws_ok('select * from public.messages', '42501', null, 'anon cannot read messages');
select throws_ok('select * from public.room_key_checks', '42501', null, 'anon cannot read key checks');
select throws_ok('select * from public.room', '42501', null, 'anon cannot read room');
select throws_ok('select public.lock_session()', '42501', null, 'anon cannot call lock');
reset role;

-- All fixtures use the same synthetic PIN. Only authorization behavior matters.
set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000005', '654321')->>'code',
    'forbidden', 'third identity cannot unlock');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000004', '654321')->>'code',
    'forbidden', 'mismatched session owner cannot unlock');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000099', '654321')->>'code',
    'forbidden', 'unknown session cannot unlock');
reset role;

-- Fixture helper installs the claims as Supabase/PostgREST would do after
-- authentication. It is temporary and rolled back with the test transaction.
create function pg_temp.as_session(p_user uuid, p_session uuid, p_exp bigint default null, p_anonymous boolean default false)
returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_user,
        'session_id', p_session, 'exp', coalesce(p_exp, floor(extract(epoch from now()) + 3600)::bigint),
        'is_anonymous', p_anonymous)::text, true);
end;
$$;
grant execute on function pg_temp.as_session(uuid, uuid, bigint, boolean) to authenticated;

set local role authenticated;
select pg_temp.as_session('10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000005');
select is((select count(*) from public.messages), 0::bigint, 'third identity has no messages');
select is((select count(*) from public.room), 0::bigint, 'third identity has no room');
select pg_temp.as_session('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001');
select is((select count(*) from public.messages), 0::bigint, 'locked member cannot read messages');
select is((select count(*) from public.room_key_checks), 0::bigint, 'locked member cannot read key checks');
select is(public.renew_session(), null::timestamptz, 'locked member cannot renew');
select throws_ok('select * from private.pin_credentials', '42501', null, 'browser cannot inspect PIN hash');
select throws_ok('select * from private.pin_attempts', '42501', null, 'browser cannot inspect attempts');
select throws_ok('select * from private.unlock_grants', '42501', null, 'browser cannot inspect grants');
select throws_ok('select * from private.devices', '42501', null, 'browser cannot inspect devices');
select throws_ok('select * from private.members', '42501', null, 'browser cannot inspect private members');
select throws_ok($$select public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '654321')$$,
    '42501', null, 'browser cannot call trusted PIN verifier');
select throws_ok($$select private.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '654321')$$,
    '42501', null, 'browser cannot call private PIN verifier');
reset role;

set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '654321')->>'code',
    'unlocked', 'correct PIN creates session grant');
reset role;

set local role authenticated;
select is((select count(*) from public.messages), 1::bigint, 'first session can read ciphertext');
select is((select count(*) from public.room), 1::bigint, 'first session can read room');
select is((select count(*) from public.room_key_checks), 1::bigint, 'first session can read key check ciphertext');
select throws_ok($$insert into public.messages (id, room_id, seq, sender_id, kind, ciphertext, iv, encryption_version, key_version)
values ('30000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 2,
    '10000000-0000-4000-8000-000000000002', 'text', decode(repeat('ab', 32), 'hex'),
    decode(repeat('aa', 12), 'hex'), 1, 1)$$, '42501', null, 'unlocked member cannot spoof sender with direct insert');
select throws_ok('update public.messages set seq = 3', '42501', null, 'unlocked member cannot rewrite history');
select throws_ok('delete from public.messages', '42501', null, 'unlocked member cannot delete history');
select throws_ok('update public.room set next_seq = 2', '42501', null, 'unlocked member cannot manipulate seq counter');
select throws_ok('delete from private.members', '42501', null, 'unlocked member cannot change membership');
select pg_temp.as_session('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002');
select is((select count(*) from public.messages), 0::bigint, 'same identity new session remains locked');
select pg_temp.as_session('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001');
select is((select count(*) from public.messages), 0::bigint, 'claim user must match Auth session and grant');
select pg_temp.as_session('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 1);
select is((select count(*) from public.messages), 0::bigint, 'expired token cannot read');
select pg_temp.as_session('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', null, true);
select is((select count(*) from public.messages), 0::bigint, 'anonymous-sign-in claim cannot read');
reset role;

set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '000000')->>'code',
    'wrong_pin', 'failure one');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000003', '000000')->>'code',
    'wrong_pin', 'failure two on separate session');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '000000')->>'code',
    'wrong_pin', 'failure three');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000003', '000000')->>'code',
    'wrong_pin', 'failure four');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '000000')->>'code',
    'wrong_pin', 'failure five');
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000003', '654321')->>'code',
    'rate_limited', 'correct PIN on another device observes account backoff');
select is(public.verify_pin('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000004', '654321')->>'code',
    'unlocked', 'other member unaffected by backoff');
reset role;
select is((select failed_count from private.pin_attempts where user_id = '10000000-0000-4000-8000-000000000001' and scope = 'account'),
    5, 'account failure count is durable and blocked calls do not increase it');
select ok((select next_allowed_at > clock_timestamp() + interval '4 minutes' from private.pin_attempts
    where user_id = '10000000-0000-4000-8000-000000000001' and scope = 'account'), 'fifth failure sets five minute backoff');

set local role authenticated;
select pg_temp.as_session('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001');
select is((select count(*) from public.messages), 1::bigint, 'existing unlocked device stays independent of other-device attempts');
select ok(public.lock_session(), 'explicit lock succeeds');
select is((select count(*) from public.messages), 0::bigint, 'explicit lock immediately denies reads');
select pg_temp.as_session('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000004');
select is((select count(*) from public.messages), 1::bigint, 'other member remains unlocked');
select is(public.revoke_device('20000000-0000-4000-8000-000000000001'), false, 'cannot revoke another member device');
select ok(public.revoke_device('20000000-0000-4000-8000-000000000004'), 'revokes own device');
select is((select count(*) from public.messages), 0::bigint, 'revoked device immediately loses data access');
reset role;

set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000004', '654321')->>'code',
    'forbidden', 'revoked device cannot re-unlock');
reset role;

-- Simulate elapsed backoff, re-unlock, and expiry without sleeping.
update private.pin_attempts set next_allowed_at = now() - interval '1 second';
set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '654321')->>'code',
    'unlocked', 'unlock succeeds after backoff');
reset role;
set local role authenticated;
select pg_temp.as_session('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001');
select ok(public.renew_session() is not null, 'unlocked session can renew');
reset role;
update private.unlock_grants set unlocked_at = now() - interval '31 minutes', last_activity_at = now() - interval '31 minutes',
    expires_at = now() - interval '1 minute', absolute_expiry = now() + interval '11 hours'
    where session_id = '20000000-0000-4000-8000-000000000001';
set local role authenticated;
select is((select count(*) from public.messages), 0::bigint, 'expired grant denies history');
select is(public.renew_session(), null::timestamptz, 'expired grant cannot renew');
reset role;
set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '654321')->>'code',
    'unlocked', 'PIN restores expired grant');
reset role;
delete from auth.sessions where id = '20000000-0000-4000-8000-000000000001';
set local role authenticated;
select is((select count(*) from public.messages), 0::bigint, 'deleted Auth session denies an otherwise valid grant');
reset role;

select * from finish();
rollback;
