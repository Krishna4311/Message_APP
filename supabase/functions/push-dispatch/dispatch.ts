import { buildGenericPush, type Subscription, type VapidDetails } from '../_shared/push.ts';

export interface DispatchConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  dispatchSecret: string;
  vapid: VapidDetails;
}

interface PushClaim { id: string; claim_token: string }
interface AudioClaim { id: string; object_path: string; cleanup_token: string }
type Outcome = 'sent' | 'retryable' | 'permanent' | 'gone' | 'inactive';

const roomId = '00000000-0000-4000-8000-000000000001';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function authorized(request: Request, secret: string): Promise<boolean> {
  const supplied = request.headers.get('authorization') ?? '';
  if (secret.length < 32 || supplied.length > 512) return false;
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(supplied)),
    crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${secret}`)),
  ]);
  const a = new Uint8Array(actual), b = new Uint8Array(expected);
  let different = 0;
  for (let index = 0; index < a.length; index++) different |= a[index] ^ b[index];
  return different === 0;
}

export function classifyStatus(status: number): Outcome {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 404 || status === 410) return 'gone';
  if (status === 429 || status >= 500) return 'retryable';
  return 'permanent';
}

function response(body: object, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** A private scheduler invocation. All external requests use an approved
 * provider URL and generic encrypted payload, with redirects disabled. */
export async function dispatch(request: Request, config: DispatchConfig, fetcher = fetch): Promise<Response> {
  if (request.method !== 'POST') return response({ code: 'method_not_allowed' }, 405);
  if (!await authorized(request, config.dispatchSecret)) return response({ code: 'forbidden' }, 403);
  if (!config.supabaseUrl || !config.serviceRoleKey) return response({ code: 'unavailable' }, 503);
  const base = config.supabaseUrl.replace(/\/$/, '');
  const headers = { 'apikey': config.serviceRoleKey, 'Authorization': `Bearer ${config.serviceRoleKey}`,
    'Content-Type': 'application/json' };
  const pushConfigured = /^(mailto:|https:\/\/)/.test(config.vapid.subject)
    && /^[A-Za-z0-9_-]{87}$/.test(config.vapid.publicKey) && /^[A-Za-z0-9_-]{43}$/.test(config.vapid.privateKey);

  async function rpc<T>(name: string, body: object): Promise<T> {
    const result = await fetcher(`${base}/rest/v1/rpc/${name}`, {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!result.ok) {
      await result.body?.cancel();
      throw new Error('worker_rpc_failed');
    }
    return await result.json() as T;
  }

  async function dispatchPush(claim: PushClaim): Promise<Outcome> {
    const subscription = await rpc<Subscription | null>('push_job_subscription', { p_id: claim.id, p_token: claim.claim_token });
    let outcome: Outcome = 'inactive';
    if (subscription) {
      let push: Request | undefined;
      try {
        push = buildGenericPush(subscription, config.vapid);
      } catch {
        outcome = 'permanent';
      }
      if (push) {
        try {
          const sent = await fetcher(push, { signal: AbortSignal.timeout(15_000) });
          outcome = classifyStatus(sent.status);
          await sent.body?.cancel();
        } catch {
          outcome = 'retryable';
        }
      }
    }
    await rpc<boolean>('finish_push_job', { p_id: claim.id, p_token: claim.claim_token, p_outcome: outcome });
    return outcome;
  }

  async function cleanAudio(claim: AudioClaim): Promise<boolean> {
    if (!uuid.test(claim.id) || claim.object_path !== `${roomId}/${claim.id}`) return false;
    // Deletions always use the Storage API. SQL only settles a matching claim
    // after metadata confirms the object is gone and no message references it.
    const removed = await fetcher(`${base}/storage/v1/object/voice`, {
      method: 'DELETE', headers, body: JSON.stringify({ prefixes: [claim.object_path] }),
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    const success = removed.ok || removed.status === 404;
    await removed.body?.cancel();
    if (!success) return false;
    return await rpc<boolean>('finish_audio_cleanup', { p_id: claim.id, p_token: claim.cleanup_token });
  }

  try {
    // Keep concurrent network work bounded below the Edge runtime limit.
    const [push, audio] = await Promise.all([
      pushConfigured ? rpc<PushClaim[]>('claim_push_jobs', { p_limit: 8 }) : Promise.resolve([]),
      rpc<AudioClaim[]>('claim_audio_cleanup', { p_limit: 8 }),
    ]);
    const [pushResults, audioResults] = await Promise.all([
      Promise.allSettled(push.map(dispatchPush)),
      Promise.allSettled(audio.map(cleanAudio)),
    ]);
    const counts = { sent: 0, retryable: 0, permanent: 0, gone: 0, inactive: 0, incomplete: 0, cleaned: 0 };
    for (const result of pushResults) {
      if (result.status === 'fulfilled') counts[result.value]++;
      else counts.incomplete++;
    }
    for (const result of audioResults) {
      if (result.status === 'fulfilled' && result.value) counts.cleaned++;
      else counts.incomplete++;
    }
    if (!pushConfigured) return response({ ...counts, code: 'push_unavailable' }, 503);
    return response(counts);
  } catch {
    // Do not return or log provider response bodies, endpoint URLs or secrets.
    return response({ code: 'worker_unavailable' }, 503);
  }
}
