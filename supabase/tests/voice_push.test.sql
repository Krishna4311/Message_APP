-- Synthetic SQL policy and transaction tests. Run after all migrations.
-- Native fallback models Storage operation context and metadata only; an actual
-- Supabase Storage HTTP test remains necessary before release.
begin;
create extension if not exists pgtap with schema extensions;
grant execute on all functions in schema extensions to anon, authenticated, service_role;
set local search_path = public, extensions;
select no_plan();

insert into auth.users(id,email) values
    ('10000000-0000-4000-8000-000000000001','a@example.invalid'),
    ('10000000-0000-4000-8000-000000000002','b@example.invalid'),
    ('10000000-0000-4000-8000-000000000003','c@example.invalid');
insert into private.members(user_id,slot,display_name) values
    ('10000000-0000-4000-8000-000000000001','A','Synthetic A'),
    ('10000000-0000-4000-8000-000000000002','B','Synthetic B');
insert into auth.sessions(id,user_id,created_at,updated_at) values
    ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',now(),now()),
    ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',now(),now()),
    ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002',now(),now()),
    ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003',now(),now());
insert into private.pin_credentials(user_id,pin_hash) select user_id,extensions.crypt(repeat('a',64),extensions.gen_salt('bf',10)) from private.members;
insert into public.room_key_checks (room_id,key_version,encryption_version,ciphertext,iv)
values ('00000000-0000-4000-8000-000000000001',1,1,decode(repeat('cd',32),'hex'),decode(repeat('bb',12),'hex'));
create function pg_temp.as_voice_session(p_user uuid,p_session uuid) returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',p_user,'session_id',p_session,
        'exp',floor(extract(epoch from now())+3600)::bigint)::text,true);
end;
$$;
grant execute on function pg_temp.as_voice_session(uuid,uuid) to authenticated;

set local role anon;
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000001',128)$$,'42501',null,'anon cannot reserve');
select throws_ok('select public.push_enabled()','42501',null,'anon cannot inspect push');
select throws_ok('select public.claim_push_jobs(1)','42501',null,'anon cannot claim push jobs');
reset role;
set local role authenticated;
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000004');
select throws_ok('select public.voice_quota()','42501',null,'third identity cannot inspect quota');
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000001',128)$$,'42501',null,'locked member cannot reserve');
select throws_ok($$select public.register_push('https://fcm.googleapis.com/synthetic',repeat('A',87),repeat('B',22),null)$$,'42501',null,'locked member cannot register push');
select throws_ok('select public.claim_audio_cleanup(1)','42501',null,'browser cannot claim cleanup');
select throws_ok('select * from private.push_subscriptions','42501',null,'browser cannot read endpoints');
select throws_ok('select * from private.push_outbox','42501',null,'browser cannot read jobs');
reset role;

set local role service_role;
select is(public.verify_pin('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',repeat('a',64))->>'code','unlocked','A unlocked');
select is(public.verify_pin('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',repeat('a',64))->>'code','unlocked','B device one unlocked');
select is(public.verify_pin('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000003',repeat('a',64))->>'code','unlocked','B device two unlocked');
reset role;

set local role authenticated;
select throws_ok($$select public.register_push('https://127.0.0.1/synthetic',repeat('A',87),repeat('B',22),null)$$,'22023',null,'private push host denied');
select throws_ok($$select public.register_push('https://fcm.googleapis.com@evil.invalid/synthetic',repeat('A',87),repeat('B',22),null)$$,'22023',null,'userinfo attack denied');
select throws_ok($$select public.register_push('https://fcm.googleapis.com/synthetic','invalid',repeat('B',22),null)$$,'22023',null,'bad push keys denied');
select ok(public.register_push('https://fcm.googleapis.com/synthetic-a',repeat('A',87),repeat('B',22),null),'A registers push');
select ok(public.push_enabled(),'A sees enabled status only');
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000001',2097153)$$,'22023',null,'oversize reservation denied');
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000001',15)$$,'22023',null,'short ciphertext denied');
select is(public.reserve_audio('40000000-0000-4000-8000-000000000001',128)->>'object_path',
    '00000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000001','reservation creates fixed path');
select is(public.reserve_audio('40000000-0000-4000-8000-000000000001',128)->>'state','pending','reservation retry is idempotent');
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000001',129)$$,'23505',null,'same reservation incompatible size denied');
select is((public.voice_quota()->>'used_bytes')::bigint,2097152::bigint,'pending reservation charged full maximum');
select throws_ok($$select public.send_audio('30000000-0000-4000-8000-000000000001',repeat('A',22),repeat('A',16),1::smallint,1,'40000000-0000-4000-8000-000000000001')$$,'22023',null,'cannot finalize absent object');
select is((select count(id) from public.audio_assets),0::bigint,'pending assets are not exposed');
reset role;
update private.voice_budget set budget_bytes=2900000;
set local role authenticated;
select is(public.voice_quota()->>'state','warning','70 percent capacity warning');
reset role;
update private.voice_budget set budget_bytes=2400000;
set local role authenticated;
select is(public.voice_quota()->>'state','maintenance','85 percent maintenance warning');
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000002',128)$$,'22023',null,'projected usage exceeding 90 percent denied');
reset role;
update private.voice_budget set budget_bytes=2200000;
set local role authenticated;
select is(public.voice_quota()->>'state','blocked','90 percent capacity blocked');
reset role;
update private.voice_budget set budget_bytes=1000000000;

set local role authenticated;
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');
select ok(public.register_push('https://updates.push.services.mozilla.com/synthetic-b1',repeat('A',87),repeat('B',22),null),'B first device registers');
select throws_ok($$select public.reserve_audio('40000000-0000-4000-8000-000000000001',128)$$,'23505',null,'B cannot take A reservation');
select set_config('storage.operation','storage.object.upload',true);
select throws_ok($$insert into storage.objects(bucket_id,name,metadata) values ('voice','00000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000001','{"size":128,"mimetype":"application/octet-stream"}')$$,'42501',null,'B cannot upload to A path');
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000003');
select ok(public.register_push('https://web.push.apple.com/synthetic-b2',repeat('A',87),repeat('B',22),null),'B second device registers');
select ok(public.lock_session(),'B second device locks while push stays enabled');
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
select throws_ok($$insert into storage.objects(bucket_id,name,metadata) values ('voice','wrong-path','{"size":128,"mimetype":"application/octet-stream"}')$$,'42501',null,'unreserved upload denied');
select set_config('storage.operation','storage.object.sign_upload_url',true);
select throws_ok($$insert into storage.objects(bucket_id,name,metadata) values ('voice','00000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000001','{}')$$,'42501',null,'signed upload cannot bypass a future lock');
select set_config('storage.operation','storage.object.upload',true);
select lives_ok($$insert into storage.objects(bucket_id,name,metadata) values ('voice','00000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000001','{"size":127,"mimetype":"application/octet-stream"}') returning name$$,'owner can stage standard upload');
select throws_ok($$select public.send_audio('30000000-0000-4000-8000-000000000001',repeat('A',22),repeat('A',16),1::smallint,1,'40000000-0000-4000-8000-000000000001')$$,'22023',null,'size mismatch cannot finalize');
select set_config('storage.operation','storage.object.get_authenticated',true);
select is((select count(*) from storage.objects where bucket_id='voice'),0::bigint,'uncommitted object cannot be downloaded');
reset role;
-- Model the metadata from a successful actual Storage upload. Never run this
-- direct modification in production; the Storage API owns these rows.
update storage.objects set metadata='{"size":128,"mimetype":"application/octet-stream"}' where bucket_id='voice';
set local role authenticated;
select is((public.send_audio('30000000-0000-4000-8000-000000000001',repeat('A',22),repeat('A',16),1::smallint,1,'40000000-0000-4000-8000-000000000001')->>'seq')::bigint,1::bigint,'audio finalization allocates first seq');
select is((public.send_audio('30000000-0000-4000-8000-000000000001',repeat('A',22),repeat('A',16),1::smallint,1,'40000000-0000-4000-8000-000000000001')->>'seq')::bigint,1::bigint,'audio resend returns canonical seq');
select throws_ok($$select public.send_audio('30000000-0000-4000-8000-000000000002',repeat('A',22),repeat('A',16),1::smallint,1,'40000000-0000-4000-8000-000000000001')$$,'23505',null,'ready asset cannot attach to another message');
select is((public.voice_quota()->>'used_bytes')::bigint,128::bigint,'finalization releases unused capacity');
select is((select count(id) from public.audio_assets),1::bigint,'ready assets visible to authorized user');
select is((select count(*) from storage.objects where bucket_id='voice'),1::bigint,'ready object can download with JWT');
select set_config('storage.operation','storage.object.sign',true);
select is((select count(*) from storage.objects where bucket_id='voice'),0::bigint,'signed download prohibited');
select set_config('storage.operation','storage.object.upload',true);
select is((select count(*) from storage.objects where bucket_id='voice'),0::bigint,'ready object cannot be upserted');
select is(public.cancel_audio('40000000-0000-4000-8000-000000000001'),false,'accepted voice cannot cancel');
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');
select set_config('storage.operation','storage.object.get_authenticated',true);
select is((select count(*) from storage.objects where bucket_id='voice'),1::bigint,'other unlocked member can download committed voice');
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000003');
select is((select count(*) from storage.objects where bucket_id='voice'),0::bigint,'locked same-identity device denied voice');
reset role;
select is((select count(*) from private.push_outbox),2::bigint,'exactly once per other-member device, including locked subscription');
select is((select count(*) from private.push_outbox o join private.push_subscriptions s on s.id=o.subscription_id where s.user_id='10000000-0000-4000-8000-000000000001'),0::bigint,'sender devices excluded');
select is((select count(*) from public.messages),1::bigint,'duplicate finalize did not insert duplicate message');

set local role authenticated;
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
select is(public.reserve_audio('40000000-0000-4000-8000-000000000002',128)->>'state','pending','creates cancellable reservation');
select set_config('storage.operation','storage.object.upload',true);
select lives_ok($$insert into storage.objects(bucket_id,name,metadata) values ('voice','00000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000002','{"size":128,"mimetype":"application/octet-stream"}')$$,'second object staged');
select ok(public.cancel_audio('40000000-0000-4000-8000-000000000002'),'cancel stops finalization');
select throws_ok($$select public.send_audio('30000000-0000-4000-8000-000000000002',repeat('A',22),repeat('A',16),1::smallint,1,'40000000-0000-4000-8000-000000000002')$$,'22023',null,'cancelled reservation cannot finalize');
reset role;
set local role service_role;
select is(jsonb_array_length(public.claim_audio_cleanup(8)),0,'fresh cancellation allows upload completion grace');
reset role;
update public.audio_assets set cleanup_after=now()-interval '1 hour' where id='40000000-0000-4000-8000-000000000002';
set local role service_role;
select is(jsonb_array_length(public.claim_audio_cleanup(8)),1,'worker claims only abandoned uncommitted object');
select is(jsonb_array_length(public.claim_audio_cleanup(8)),0,'concurrent worker cannot claim leased object');
reset role;
create temporary table cleanup_claim as select id,cleanup_token from public.audio_assets where state='deleting';
grant select on cleanup_claim to service_role;
set local role service_role;
select is(public.finish_audio_cleanup((select id from cleanup_claim),(select cleanup_token from cleanup_claim)),false,'cannot settle claim before actual Storage deletion');
reset role;
delete from storage.objects where name='00000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000002';
set local role service_role;
select ok(public.finish_audio_cleanup((select id from cleanup_claim),(select cleanup_token from cleanup_claim)),'settles cleanup after confirmed disappearance');
reset role;
select is((select state from public.audio_assets where id='40000000-0000-4000-8000-000000000002'),'cancelled','path retained as tombstone');
select is((select count(*) from storage.objects where bucket_id='voice'),1::bigint,'committed object survives cleanup');

set local role service_role;
select ok(public.push_work_pending(),'durable worker sees pending jobs');
select is(jsonb_array_length(public.claim_push_jobs(8)),2,'claims both other-member subscriptions');
select is(jsonb_array_length(public.claim_push_jobs(8)),0,'leased jobs not claimed twice');
reset role;
create temporary table push_claims as select o.id,o.claim_token,s.session_id from private.push_outbox o join private.push_subscriptions s on s.id=o.subscription_id;
grant select on push_claims to service_role;
set local role service_role;
select ok(public.push_job_subscription((select id from push_claims where session_id='20000000-0000-4000-8000-000000000002'),(select claim_token from push_claims where session_id='20000000-0000-4000-8000-000000000002')) is not null,'claimed subscriber revalidated before dispatch');
select ok(public.finish_push_job((select id from push_claims where session_id='20000000-0000-4000-8000-000000000002'),(select claim_token from push_claims where session_id='20000000-0000-4000-8000-000000000002'),'retryable'),'transient error schedules retry');
select is(jsonb_array_length(public.claim_push_jobs(8)),0,'retry backoff enforced');
reset role;
select is((select state from private.push_outbox where id=(select id from push_claims where session_id='20000000-0000-4000-8000-000000000002')),'pending','transient job remains durable');
set local role authenticated;
select pg_temp.as_voice_session('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002');
select ok(public.revoke_device('20000000-0000-4000-8000-000000000003'),'revoking other own device retires push subscription');
reset role;
set local role service_role;
select is(public.push_job_subscription((select id from push_claims where session_id='20000000-0000-4000-8000-000000000003'),(select claim_token from push_claims where session_id='20000000-0000-4000-8000-000000000003')),null::jsonb,'previous claim cannot dispatch revoked device');
reset role;
update private.push_outbox set next_attempt_at=now()-interval '1 minute' where state='pending';
set local role service_role;
select is(jsonb_array_length(public.claim_push_jobs(8)),1,'due retry can be claimed again');
reset role;
create temporary table retry_claim as select id,claim_token from private.push_outbox where state='sending';
grant select on retry_claim to service_role;
set local role service_role;
select ok(public.finish_push_job((select id from retry_claim),(select claim_token from retry_claim),'gone'),'gone provider endpoint removed');
reset role;
select is((select count(*) from private.push_subscriptions),1::bigint,'only sender subscription remains');
select is((select count(*) from public.messages),1::bigint,'push retry and removal never change committed history');

select * from finish();
rollback;
