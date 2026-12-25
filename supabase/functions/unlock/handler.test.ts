import assert from 'node:assert/strict';
import { allowedOrigin, bearerToken, errorResponse, preflight, readConfig, readJson, RequestError } from '../_shared/auth.ts';
import { importPepper, parsePinAction, pinProof, pinResponse } from './handler.ts';

const origin = 'https://app.example.invalid';
const config = readConfig((name) => ({
  SUPABASE_URL: 'https://data.example.invalid',
  SUPABASE_ANON_KEY: 'synthetic-publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
  MESSAGE_GRID_ALLOWED_ORIGINS: `${origin},http://localhost:5173`,
})[name]);

Deno.test('PIN actions reject unknown properties, invalid lengths, and different representations', () => {
  assert.deepEqual(parsePinAction({ action: 'unlock', pin: '012345' }), { action: 'unlock', pin: '012345' });
  assert.deepEqual(parsePinAction({ action: 'enroll', pin: '654321', password: 'synthetic password' }),
    { action: 'enroll', pin: '654321', password: 'synthetic password' });
  assert.deepEqual(parsePinAction({ action: 'change', oldPin: '654321', newPin: '654322', password: 'synthetic password' }),
    { action: 'change', oldPin: '654321', newPin: '654322', password: 'synthetic password' });
  for (const body of [
    { action: 'unlock', pin: '12345' }, { action: 'unlock', pin: 654321 },
    { action: 'unlock', pin: '654321', sessionId: 'forged' }, { action: 'unlock', pin: '654321 ' },
    { action: 'unlock', pin: '١٢٣٤٥٦' }, { action: 'unlock', pin: '0'.repeat(33) },
    { action: 'enroll', pin: '654321' }, { action: 'change', oldPin: '654321', newPin: '654321', password: 'x' },
  ]) assert.throws(() => parsePinAction(body), RequestError);
});

Deno.test('CORS requires exact canonical listed website origins', () => {
  assert.equal(allowedOrigin(new Request(origin, { headers: { Origin: origin } }), config), origin);
  for (const rejected of ['https://app.example.invalid.evil.invalid', 'null', 'http://app.example.invalid', '*', 'https://app.example.invalid:1234']) {
    assert.throws(() => allowedOrigin(new Request(origin, { headers: { Origin: rejected } }), config), RequestError);
  }
  assert.throws(() => allowedOrigin(new Request(origin), config), RequestError);
  for (const value of ['*', 'https://app.example.invalid/path', 'http://app.example.invalid', 'https://user:pwd@app.example.invalid']) {
    assert.throws(() => readConfig((name) => name === 'MESSAGE_GRID_ALLOWED_ORIGINS' ? value : 'synthetic'), RequestError);
  }
  const response = preflight(new Request(origin, { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type',
  } }), origin);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.throws(() => preflight(new Request(origin, { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization',
  } }), origin), RequestError);
  assert.throws(() => preflight(new Request(origin, { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-forged-header',
  } }), origin), RequestError);
});

Deno.test('bearer input requires a bounded JWT shape before SDK verification', () => {
  assert.equal(bearerToken(new Request(origin, { headers: { Authorization: 'Bearer synthetic.jwt.signature' } })), 'synthetic.jwt.signature');
  for (const authorization of ['Basic test', 'Bearer sb_publishable_test', 'Bearer a.b.c,d.e.f', 'Bearer a.b.' + 'x'.repeat(8193)]) {
    assert.throws(() => bearerToken(new Request(origin, { headers: { Authorization: authorization } })), RequestError);
  }
});

Deno.test('streamed JSON body is capped and must be an object', async () => {
  const request = (body: string, type = 'application/json') => new Request(origin, { method: 'POST', headers: { 'Content-Type': type }, body });
  assert.deepEqual(await readJson(request('{"action":"unlock"}'), 64), { action: 'unlock' });
  await assert.rejects(readJson(request('[]'), 64), RequestError);
  await assert.rejects(readJson(request('{'), 64), RequestError);
  await assert.rejects(readJson(request('{}', 'text/plain'), 64), RequestError);
  await assert.rejects(readJson(request('x'.repeat(65)), 64), (error: unknown) => error instanceof RequestError && error.status === 413);
});

Deno.test('pepper import and account-scoped HMAC proof match an independent known-answer vector', async () => {
  const key = await importPepper('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8');
  const user1 = '10000000-0000-4000-8000-000000000001';
  const user2 = '10000000-0000-4000-8000-000000000002';
  const proof = await pinProof(key, user1, '654321');
  assert.equal(proof, '65900f22dc0c2d554d2aa16afc03b1ae0bba5ad9894683f1f8f96b164eaa2fff');
  assert.notEqual(await pinProof(key, user2, '654321'), proof);
  assert.notEqual(await pinProof(key, user1, '654322'), proof);
  assert.equal(key.extractable, false);
  await assert.rejects(importPepper('incorrect'), RequestError);
  await assert.rejects(importPepper('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9'), RequestError);
});

Deno.test('response allowlists and retry semantics prevent internal data disclosure', async () => {
  const unlocked = pinResponse(origin, { code: 'unlocked', expiresAt: '2026-12-22T12:00:00Z', leaked: 'synthetic secret' });
  assert.deepEqual(await unlocked.json(), { code: 'unlocked', expiresAt: '2026-12-22T12:00:00Z' });
  assert.equal(unlocked.headers.get('Cache-Control'), 'no-store');
  const wrong = pinResponse(origin, { code: 'wrong_pin', retryAfter: 0 });
  assert.equal(wrong.status, 403);
  const blocked = pinResponse(origin, { code: 'wrong_pin', retryAfter: 300 });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Retry-After'), '300');
  assert.deepEqual(await blocked.json(), { code: 'rate_limited', message: 'Wait before trying again.', retryAfter: 300 });
  assert.throws(() => pinResponse(origin, { code: 'internal_exception', message: 'synthetic secret' }));
  const exception = errorResponse(new Error('synthetic secret'), null);
  assert.equal(exception.status, 503);
  assert.equal(exception.headers.has('Access-Control-Allow-Origin'), false);
  assert(!((await exception.text()).includes('synthetic secret')));
});
