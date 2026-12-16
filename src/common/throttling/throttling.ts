import { ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';

/** General limit: requests per minute per signed-in user, or per IP for anonymous requests. */
export const DEFAULT_RATE_LIMIT = 100;
/** Login / registration attempts per minute per IP + email; password changes per user. */
export const AUTH_RATE_LIMIT = 10;
/** Rejected (missing, invalid, expired, revoked) tokens per minute per IP. */
export const INVALID_TOKEN_RATE_LIMIT = 100;
export const INVALID_TOKEN_THROTTLER = 'invalid-token';
export const MINUTE_MS = 60_000;

export const CREDENTIALS_THROTTLER = 'credentials';
const CREDENTIALS_THROTTLE_KEY = 'throttle:credentials';

/** Marks a route that checks a password: it gets the strict credentials limit. */
export const CredentialsThrottle = () => SetMetadata(CREDENTIALS_THROTTLE_KEY, true);

interface ThrottledRequest {
  ip?: string;
  user?: { id: string };
  body?: Record<string, unknown>;
}

/**
 * A signed-in user has an own bucket: behind Docker's NAT gateway or a proxy without
 * TRUST_PROXY, all clients share one IP and would otherwise lock each other out.
 */
export function defaultTracker(req: ThrottledRequest): string {
  return req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`;
}

/**
 * Login / registration: IP + email, so guessing one account's password is limited, but an
 * attacker sharing an IP with others cannot lock every user out. The general per-IP limit
 * still caps how many different emails one client can try.
 * Password change: per user (the body has no email), so a stolen access token cannot be used
 * to guess the current password at the general rate.
 */
export function credentialsTracker(req: ThrottledRequest): string {
  const email = req.body?.email ?? req.body?.username; // "username" in the OAuth2 form
  if (typeof email !== 'string' || !email.trim()) {
    return req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`;
  }
  return `ip:${req.ip}|email:${email.trim().toLowerCase()}`;
}

const isCredentialsRoute = (context: ExecutionContext): boolean =>
  Reflect.getMetadata(CREDENTIALS_THROTTLE_KEY, context.getHandler()) === true;

export const throttlerOptions: ThrottlerModuleOptions = {
  throttlers: [
    { name: 'default', ttl: MINUTE_MS, limit: DEFAULT_RATE_LIMIT, getTracker: defaultTracker },
    {
      name: CREDENTIALS_THROTTLER,
      ttl: MINUTE_MS,
      limit: AUTH_RATE_LIMIT,
      getTracker: credentialsTracker,
      skipIf: (context) => !isCredentialsRoute(context),
    },
  ],
};

/**
 * Express "trust proxy" from TRUST_PROXY: empty = off (use the socket address), "true"/"false",
 * a hop count ("1" = one reverse proxy in front), or addresses/subnets ("loopback, 10.0.0.0/8").
 */
export function parseTrustProxy(value: string): boolean | number | string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}
