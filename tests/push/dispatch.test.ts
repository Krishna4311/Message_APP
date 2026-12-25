import { generateVAPIDKeys } from 'npm:web-push@4.0.0';
import { strict as assert } from 'node:assert';
import { classifyStatus, dispatch, type DispatchConfig } from '../../supabase/functions/push-dispatch/dispatch.ts';

const config: DispatchConfig = {
  supabaseUrl: 'https://project.example.invalid', serviceRoleKey: 'synthetic-service-role',
  dispatchSecret: 'synthetic-only-worker-secret-0123456789',
  vapid: { ...generateVAPIDKeys(), subject: 'mailto:synthetic@example.invalid' },
};
const id = '40000000-0000-4000-8000-000000000001';
const token = '50000000-0000-4000-8000-000000000001';
const path = `00000000-0000-4000-8000-000000000001/${id}`;
const endpoint = 'https://fcm.googleapis.com/fcm/send/synthetic-only';
const subscription = {
  endpoint,
  keys: { p256dh: generateVAPIDKeys().publicKey,
    auth: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') },
};

function invocation(secret = config.dispatchSecret, method = 'POST'): Request {
  return new Request('https://project.example.invalid/functions/v1/push-dispatch', {
    method, headers: { authorization: `Bearer ${secret}` },
  });
}

Deno.test('private dispatcher rejects unauthenticated or non-POST callers before data access', async () => {
  const noNetwork = async () => { throw new Error('unexpected network'); };
  assert.equal((await dispatch(invocation('incorrect'), config, noNetwork)).status, 403);
  assert.equal((await dispatch(invocation(config.dispatchSecret, 'GET'), config, noNetwork)).status, 405);
});

Deno.test('dispatcher sends generic encrypted push, retires gone endpoints, and settles Storage deletion', async () => {
  let outbound = 0;
  let finished = '';
  let removed = false;
  const fakeFetch: typeof fetch = async (input, init) => {
    if (input instanceof Request) {
      assert.equal(input.url, endpoint);
      assert.equal(input.redirect, 'error');
      assert.equal(input.headers.get('content-encoding'), 'aes128gcm');
      assert.ok(!new TextDecoder().decode(await input.arrayBuffer()).includes('new-message'));
      assert.equal(input.headers.has('apikey'), false);
      outbound++;
      return new Response(null, { status: 410 });
    }
    const url = String(input);
    assert.ok(url.startsWith(config.supabaseUrl));
    assert.equal(new Headers(init?.headers).get('apikey'), config.serviceRoleKey);
    assert.equal(init?.redirect, 'error');
    if (url.endsWith('/claim_push_jobs')) return Response.json([{ id, claim_token: token }]);
    if (url.endsWith('/claim_audio_cleanup')) return Response.json([{ id, object_path: path, cleanup_token: token }]);
    if (url.endsWith('/push_job_subscription')) return Response.json(subscription);
    if (url.endsWith('/finish_push_job')) {
      finished = JSON.parse(String(init?.body)).p_outcome;
      return Response.json(true);
    }
    if (url.endsWith('/storage/v1/object/voice')) {
      assert.equal(init?.method, 'DELETE');
      assert.deepEqual(JSON.parse(String(init?.body)), { prefixes: [path] });
      removed = true;
      return Response.json([]);
    }
    if (url.endsWith('/finish_audio_cleanup')) return Response.json(removed);
    throw new Error('unexpected request');
  };
  const result = await dispatch(invocation(), config, fakeFetch);
  assert.equal(result.status, 200);
  assert.equal(outbound, 1);
  assert.equal(finished, 'gone');
  assert.deepEqual(await result.json(), { sent:0, retryable:0, permanent:0, gone:1, inactive:0, incomplete:0, cleaned:1 });
});

Deno.test('dispatcher skips revoked subscriptions and rejects untrusted provider and cleanup paths', async () => {
  const outcomes: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(typeof input, 'string');
    const url = String(input);
    assert.ok(url.startsWith(config.supabaseUrl));
    if (url.endsWith('/claim_push_jobs')) return Response.json([{id:'revoked',claim_token:token},{id:'malicious',claim_token:token}]);
    if (url.endsWith('/claim_audio_cleanup')) return Response.json([{id,object_path:'wrong/asset',cleanup_token:token}]);
    if (url.endsWith('/push_job_subscription')) {
      const body = JSON.parse(String(init?.body));
      return Response.json(body.p_id === 'revoked' ? null : { ...subscription, endpoint: 'https://127.0.0.1/private' });
    }
    if (url.endsWith('/finish_push_job')) {
      outcomes.push(JSON.parse(String(init?.body)).p_outcome);
      return Response.json(true);
    }
    throw new Error('unexpected request');
  };
  const result = await dispatch(invocation(), config, fakeFetch);
  assert.equal(result.status, 200);
  assert.deepEqual(outcomes.sort(), ['inactive','permanent']);
  assert.deepEqual(await result.json(), { sent:0,retryable:0,permanent:1,gone:0,inactive:1,incomplete:1,cleaned:0 });
});

Deno.test('missing VAPID configuration does not consume notification jobs', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    assert.ok(String(input).endsWith('/claim_audio_cleanup'));
    return Response.json([]);
  };
  const result = await dispatch(invocation(), { ...config, vapid: { ...config.vapid, privateKey: '' } }, fakeFetch);
  assert.equal(result.status, 503);
  assert.equal((await result.json()).code, 'push_unavailable');
});

Deno.test('provider status handling bounds retries and retires stale endpoints', () => {
  assert.equal(classifyStatus(201),'sent');
  assert.equal(classifyStatus(404),'gone');
  assert.equal(classifyStatus(410),'gone');
  assert.equal(classifyStatus(429),'retryable');
  assert.equal(classifyStatus(503),'retryable');
  assert.equal(classifyStatus(403),'permanent');
});
