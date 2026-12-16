import { describe, expect, it } from 'vitest';
import { isSessionRevoked } from './session-revocation';

// Revoked at 100.5 s (Unix time).
const revoked = { sessionsRevokedAt: new Date(100_500) };

describe('isSessionRevoked', () => {
  it('is false when the sessions were never revoked', () => {
    expect(isSessionRevoked({ sessionsRevokedAt: null }, 99)).toBe(false);
  });

  it('is true for a sign-in before the revocation second', () => {
    expect(isSessionRevoked(revoked, 99)).toBe(true);
  });

  // auth_time has second precision: a sign-in at 100.2 s and one at 100.7 s look the same.
  // The ambiguous second counts as revoked; login retries in the next second (AuthService).
  it('is true for a sign-in in the same second as the revocation', () => {
    expect(isSessionRevoked(revoked, 100)).toBe(true);
  });

  it('is false for a sign-in after the revocation second', () => {
    expect(isSessionRevoked(revoked, 101)).toBe(false);
  });
});
