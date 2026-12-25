import { generateRequestDetails } from 'npm:web-push@4.0.0';

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/** Only established browser push providers receive outbound requests. Reject ambiguous URL forms and never follow redirects. */
export function validatePushEndpoint(endpoint: string): URL {
  if (endpoint.length > 2048) throw new Error('Invalid push endpoint');
  const url = new URL(endpoint);
  const host = url.hostname;
  const allowed = host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com'
    || host === 'web.push.apple.com' || host.endsWith('.push.apple.com');
  if (!allowed || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') {
    throw new Error('Unsupported push endpoint');
  }
  return url;
}

/** Use a maintained Web Push implementation to construct VAPID and encrypted payloads. */
export function buildGenericPush(subscription: Subscription, vapidDetails: VapidDetails): Request {
  validatePushEndpoint(subscription.endpoint);
  if (!/^[A-Za-z0-9_-]{87}$/.test(subscription.keys.p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(subscription.keys.auth)) {
    throw new Error('Invalid push keys');
  }
  const details = generateRequestDetails(subscription, JSON.stringify({ type: 'new-message' }), {
    vapidDetails, TTL: 3600, urgency: 'normal', topic: 'message-grid', contentEncoding: 'aes128gcm',
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(details.headers)) {
    if (name.toLowerCase() !== 'content-length') headers.set(name, String(value));
  }
  return new Request(details.endpoint, {
    method: 'POST', headers, body: details.body, redirect: 'error',
  });
}

export async function sendGenericPush(subscription: Subscription, vapid: VapidDetails): Promise<number> {
  const response = await fetch(buildGenericPush(subscription, vapid), { signal: AbortSignal.timeout(15_000) });
  await response.body?.cancel();
  return response.status;
}
