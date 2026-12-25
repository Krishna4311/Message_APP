import {
  allowedOrigin, authenticate, errorResponse, jsonResponse, preflight, readConfig,
  readJson, reauthenticatePassword, RequestError, serviceClient,
} from '../_shared/auth.ts';

export type PinAction =
  | { action: 'unlock'; pin: string }
  | { action: 'enroll'; pin: string; password: string }
  | { action: 'change'; oldPin: string; newPin: string; password: string };

const validPin = (value: unknown): value is string => typeof value === 'string' && /^\d{6,32}$/.test(value);
const validPassword = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 1024;

export function parsePinAction(body: Record<string, unknown>): PinAction {
  const keys = Object.keys(body).sort().join(',');
  if (body.action === 'unlock' && keys === 'action,pin' && validPin(body.pin)) return { action: 'unlock', pin: body.pin };
  if (body.action === 'enroll' && keys === 'action,password,pin' && validPin(body.pin) && validPassword(body.password)) {
    return { action: 'enroll', pin: body.pin, password: body.password };
  }
  if (body.action === 'change' && keys === 'action,newPin,oldPin,password' && validPin(body.oldPin)
    && validPin(body.newPin) && body.oldPin !== body.newPin && validPassword(body.password)) {
    return { action: 'change', oldPin: body.oldPin, newPin: body.newPin, password: body.password };
  }
  throw new RequestError(400, 'invalid_pin', 'Enter a PIN with 6 to 32 digits and complete the required fields.');
}

/** Pepper material must contain 256 random bits, supplied only by Edge secrets. */
export async function importPepper(value: string | undefined): Promise<CryptoKey> {
  try {
    if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Invalid pepper');
    const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=');
    const canonical = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (raw.length !== 32 || canonical !== value) throw new Error('Invalid pepper');
    const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
    return await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  } catch {
    throw new RequestError(503, 'unavailable', 'The service is temporarily unavailable.');
  }
}

export async function pinProof(key: CryptoKey, userId: string, pin: string): Promise<string> {
  const content = new TextEncoder().encode(`MESSAGE_GRID/pin/v2/${userId}/${pin}`);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, content));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Only defined RPC outcomes leave the trusted service boundary. */
export function pinResponse(origin: string, value: unknown): Response {
  if (!value || typeof value !== 'object' || !('code' in value)) throw new Error('Invalid service result');
  const result = value as Record<string, unknown>;
  const retryAfter = typeof result.retryAfter === 'number' && Number.isInteger(result.retryAfter)
    ? Math.max(0, Math.min(1800, result.retryAfter)) : 0;
  switch (result.code) {
    case 'unlocked':
      if (typeof result.expiresAt !== 'string' || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error('Invalid grant');
      return jsonResponse(origin, 200, { code: 'unlocked', expiresAt: result.expiresAt });
    case 'pin_changed':
      return jsonResponse(origin, 200, { code: 'pin_changed' });
    case 'wrong_pin':
      if (retryAfter > 0) return jsonResponse(origin, 429, { code: 'rate_limited', message: 'Wait before trying again.', retryAfter }, retryAfter);
      return jsonResponse(origin, 403, { code: 'wrong_pin', message: 'That PIN is incorrect.' });
    case 'rate_limited':
      return jsonResponse(origin, 429, { code: 'rate_limited', message: 'Wait before trying again.', retryAfter }, retryAfter);
    case 'pin_not_enrolled':
      return jsonResponse(origin, 409, { code: 'pin_not_enrolled', message: 'Set up your PIN first.' });
    case 'pin_already_enrolled':
      return jsonResponse(origin, 409, { code: 'pin_already_enrolled', message: 'Your PIN is already set up.' });
    case 'invalid_pin':
      return jsonResponse(origin, 400, { code: 'invalid_pin', message: 'Enter a valid PIN.' });
    case 'forbidden':
      return jsonResponse(origin, 403, { code: 'forbidden', message: 'This session is not authorized.' });
    default:
      throw new Error('Invalid service result');
  }
}

export async function handleUnlock(request: Request): Promise<Response> {
  let origin: string | null = null;
  try {
    const config = readConfig();
    origin = allowedOrigin(request, config);
    if (request.method === 'OPTIONS') return preflight(request, origin);
    if (request.method !== 'POST') throw new RequestError(405, 'method_not_allowed', 'Use POST.');
    const action = parsePinAction(await readJson(request, 4096));
    const identity = await authenticate(request, config);
    const key = await importPepper(Deno.env.get('MESSAGE_GRID_PIN_PEPPER'));
    // Check fixed membership before password reauthentication, which otherwise
    // could create temporary sessions for an unauthorized third identity.
    const { error: profileError } = await identity.client.rpc('get_profile');
    if (profileError) {
      if (profileError.code === '42501') throw new RequestError(403, 'forbidden', 'This session is not authorized.');
      throw new RequestError(503, 'unavailable', 'The service is temporarily unavailable.');
    }
    if (action.action !== 'unlock') await reauthenticatePassword(identity, action.password, config);
    const service = serviceClient(config);
    const scope = { p_user_id: identity.userId, p_session_id: identity.sessionId };
    const response = action.action === 'unlock'
      ? await service.rpc('verify_pin', { ...scope, p_pin: await pinProof(key, identity.userId, action.pin) })
      : action.action === 'enroll'
      ? await service.rpc('enroll_pin', { ...scope, p_pin_proof: await pinProof(key, identity.userId, action.pin) })
      : await service.rpc('change_pin', { ...scope,
        p_old_pin_proof: await pinProof(key, identity.userId, action.oldPin),
        p_new_pin_proof: await pinProof(key, identity.userId, action.newPin),
      });
    if (response.error) throw new RequestError(503, 'unavailable', 'The service is temporarily unavailable.');
    return pinResponse(origin, response.data);
  } catch (error) {
    return errorResponse(error, origin);
  }
}
