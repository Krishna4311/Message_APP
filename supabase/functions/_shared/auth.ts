import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.121.0';

export class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface EdgeConfig {
  url: string;
  anonKey: string;
  serviceKey: string;
  origins: string[];
}

export interface VerifiedIdentity {
  userId: string;
  sessionId: string;
  email: string;
  client: SupabaseClient;
}

const authOptions = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedHeaders = ['authorization', 'apikey', 'content-type', 'x-client-info', 'x-supabase-api-version'];

export function readConfig(getEnv: (name: string) => string | undefined = (name) => Deno.env.get(name)): EdgeConfig {
  const url = getEnv('SUPABASE_URL');
  const anonKey = getEnv('SUPABASE_ANON_KEY');
  const serviceKey = getEnv('SUPABASE_SERVICE_ROLE_KEY');
  const configuredOrigins = getEnv('MESSAGE_GRID_ALLOWED_ORIGINS');
  if (!url || !anonKey || !serviceKey || !configuredOrigins) {
    throw new RequestError(503, 'unavailable', 'The service is unavailable.');
  }
  const origins = configuredOrigins.split(',').map((value) => value.trim());
  try {
    for (const origin of origins) {
      const parsed = new URL(origin);
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
      if (origin !== parsed.origin || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))) {
        throw new Error('Invalid origin');
      }
    }
  } catch {
    throw new RequestError(503, 'unavailable', 'The service is unavailable.');
  }
  return { url, anonKey, serviceKey, origins };
}

export function allowedOrigin(request: Request, config: EdgeConfig): string {
  const origin = request.headers.get('Origin');
  if (!origin || !config.origins.includes(origin)) {
    throw new RequestError(403, 'origin_denied', 'This website is not authorized.');
  }
  return origin;
}

function responseHeaders(origin: string | null): Headers {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
  });
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Expose-Headers', 'Retry-After');
  }
  return headers;
}

export function jsonResponse(origin: string | null, status: number, value: object, retryAfter?: number): Response {
  const headers = responseHeaders(origin);
  if (retryAfter && retryAfter > 0) headers.set('Retry-After', String(retryAfter));
  return new Response(JSON.stringify(value), { status, headers });
}

export function preflight(request: Request, origin: string): Response {
  const method = request.headers.get('Access-Control-Request-Method');
  const requested = (request.headers.get('Access-Control-Request-Headers') ?? '')
    .split(',').map((header) => header.trim().toLowerCase()).filter(Boolean);
  if (method !== 'POST' || requested.some((header) => !allowedHeaders.includes(header))) {
    throw new RequestError(403, 'origin_denied', 'This website is not authorized.');
  }
  const headers = responseHeaders(origin);
  headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', allowedHeaders.join(', '));
  headers.set('Access-Control-Max-Age', '600');
  headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
  return new Response(null, { status: 204, headers });
}

export function errorResponse(error: unknown, origin: string | null): Response {
  if (error instanceof RequestError) {
    return jsonResponse(origin, error.status, { code: error.code, message: error.message });
  }
  // Errors from Auth, Postgres and fetch can contain credentials or URLs. Keep
  // responses generic and avoid logging exception details or request bodies.
  return jsonResponse(origin, 503, { code: 'unavailable', message: 'The service is temporarily unavailable.' });
}

export function bearerToken(request: Request): string {
  const authorization = request.headers.get('Authorization');
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization ?? '');
  if (!match || match[1].length > 8192) throw new RequestError(401, 'unauthorized', 'Sign in again.');
  return match[1];
}

export async function authenticate(request: Request, config: EdgeConfig): Promise<VerifiedIdentity> {
  const jwt = bearerToken(request);
  const client = createClient(config.url, config.anonKey, {
    auth: authOptions,
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  // SDK getClaims verifies the signature against the configured project's keys
  // (or Auth endpoint). Never decode an unverified JWT for session identity.
  const { data, error } = await client.auth.getClaims(jwt);
  const claims = data?.claims;
  if (error || !claims || claims.role !== 'authenticated' || claims.is_anonymous === true
    || typeof claims.sub !== 'string' || !uuidPattern.test(claims.sub)
    || typeof claims.session_id !== 'string' || !uuidPattern.test(claims.session_id)
    || typeof claims.exp !== 'number' || claims.exp <= Date.now() / 1000) {
    throw new RequestError(401, 'unauthorized', 'Sign in again.');
  }
  const { data: userData, error: userError } = await client.auth.getUser(jwt);
  const user = userData?.user;
  if (userError || !user || user.id !== claims.sub || user.is_anonymous || !user.email) {
    throw new RequestError(401, 'unauthorized', 'Sign in again.');
  }
  // SQL independently requires a current Auth session with this owner, active
  // membership, and when necessary a valid unrevoked grant.
  return { userId: user.id, sessionId: claims.session_id, email: user.email, client };
}

export function serviceClient(config: EdgeConfig): SupabaseClient {
  return createClient(config.url, config.serviceKey, { auth: authOptions });
}

export async function reauthenticatePassword(identity: VerifiedIdentity, password: string, config: EdgeConfig): Promise<void> {
  // A separate, in-memory session verifies the password without replacing or
  // revoking the caller's Auth session. Explicit local sign-out discards this
  // temporary session, which has never received a conversation PIN grant.
  const temporary = createClient(config.url, config.anonKey, { auth: authOptions });
  const { data, error } = await temporary.auth.signInWithPassword({ email: identity.email, password });
  if (error || !data.session) {
    if (error?.status === 429) throw new RequestError(429, 'rate_limited', 'Wait before trying again.');
    if (error?.status && error.status >= 500) throw new RequestError(503, 'unavailable', 'The service is temporarily unavailable.');
    throw new RequestError(403, 'password_incorrect', 'Check your account password.');
  }
  const { error: signOutError } = await temporary.auth.signOut({ scope: 'local' });
  if (signOutError) throw new RequestError(503, 'unavailable', 'The service is temporarily unavailable.');
  if (data.user?.id !== identity.userId) throw new RequestError(403, 'forbidden', 'This account is not authorized.');
}

/** Read a capped JSON object even when the request uses chunked encoding. */
export async function readJson(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(400, 'invalid_request', 'A JSON request is required.');
  }
  const length = request.headers.get('Content-Length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    throw new RequestError(413, 'too_large', 'The request is too large.');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, 'invalid_request', 'A JSON request is required.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new RequestError(413, 'too_large', 'The request is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
    return value as Record<string, unknown>;
  } catch {
    throw new RequestError(400, 'invalid_request', 'A JSON request is required.');
  }
}
