import { generateVAPIDKeys } from 'npm:web-push@4.0.0';
import { buildGenericPush, validatePushEndpoint } from '../../supabase/functions/_shared/push.ts';
import { strict as assert } from 'node:assert';

Deno.test('Deno generates a VAPID-authenticated encrypted generic push request offline', async () => {
  const receiver = generateVAPIDKeys();
  const vapid = { ...generateVAPIDKeys(), subject: 'mailto:synthetic@example.invalid' };
  const rawAuth = crypto.getRandomValues(new Uint8Array(16));
  const auth = btoa(String.fromCharCode(...rawAuth)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const request = buildGenericPush({
    endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-only', keys: { p256dh: receiver.publicKey, auth },
  }, vapid);
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.match(request.headers.get('authorization') ?? '', /^vapid /i);
  assert.equal(request.headers.get('content-encoding'), 'aes128gcm');
  const bytes = new Uint8Array(await request.arrayBuffer());
  assert.ok(bytes.length > 16);
  assert.ok(!new TextDecoder().decode(bytes).includes('new-message'));
});

Deno.test('push requests reject unknown hosts, private addresses, credentials, ports, and insecure protocol', () => {
  for (const endpoint of [
    'https://127.0.0.1/secret', 'https://169.254.169.254/token', 'https://fcm.googleapis.com.evil.invalid/x',
    'https://fcm.googleapis.com@evil.invalid/x', 'https://a:b@fcm.googleapis.com/x', 'https://fcm.googleapis.com:444/x',
    'http://fcm.googleapis.com/x', 'https://web.push.apple.com/#danger', 'https://localhost/x',
  ]) assert.throws(() => validatePushEndpoint(endpoint));
  assert.equal(validatePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/synthetic').hostname, 'updates.push.services.mozilla.com');
  assert.equal(validatePushEndpoint('https://web.push.apple.com/synthetic').hostname, 'web.push.apple.com');
});
