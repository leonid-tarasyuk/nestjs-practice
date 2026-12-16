import { User } from '../users/entities/user.entity';

/**
 * True when a token whose sign-in happened at `authTimeSec` (the access token's auth_time,
 * in seconds) belongs to a session revoked by logout or a password change.
 * auth_time has second precision, so a sign-in in the same second as the revocation counts
 * as revoked; AuthService.login then answers 429 and the client signs in again.
 */
export function isSessionRevoked(
  user: Pick<User, 'sessionsRevokedAt'>,
  authTimeSec: number,
): boolean {
  if (!user.sessionsRevokedAt) return false;
  return authTimeSec <= Math.floor(user.sessionsRevokedAt.getTime() / 1000);
}
