import { describe, expect, it } from 'vitest';
import { credentialsTracker, defaultTracker, parseTrustProxy } from './throttling';

describe('defaultTracker', () => {
  // Behind Docker NAT or a proxy many users share one IP: a signed-in user gets an own bucket.
  it('tracks a signed-in user by id, not by the (possibly shared) IP', () => {
    expect(defaultTracker({ ip: '172.22.0.1', user: { id: 'u1' } })).toBe('user:u1');
  });

  it('tracks an anonymous request by IP', () => {
    expect(defaultTracker({ ip: '172.22.0.1' })).toBe('ip:172.22.0.1');
  });
});

describe('credentialsTracker', () => {
  it('tracks a login by IP + normalised email', () => {
    expect(credentialsTracker({ ip: '1.2.3.4', body: { email: ' John@Example.COM ' } })).toBe(
      'ip:1.2.3.4|email:john@example.com',
    );
  });

  it('reads the OAuth2 form field "username" (POST /auth/token)', () => {
    expect(credentialsTracker({ ip: '1.2.3.4', body: { username: 'john@example.com' } })).toBe(
      'ip:1.2.3.4|email:john@example.com',
    );
  });

  // PATCH /users/me/password: no email in the body, the caller is known from the token.
  it('tracks a signed-in user without an email in the body by user id', () => {
    expect(
      credentialsTracker({ ip: '1.2.3.4', user: { id: 'u1' }, body: { currentPassword: 'x' } }),
    ).toBe('user:u1');
  });

  it.each([undefined, {}, { email: 42 }, { email: '   ' }])(
    'falls back to the IP without a usable email (body %j)',
    (body) => {
      expect(credentialsTracker({ ip: '1.2.3.4', body })).toBe('ip:1.2.3.4');
    },
  );
});

describe('parseTrustProxy', () => {
  it.each([
    ['', undefined],
    ['false', false],
    ['true', true],
    ['1', 1],
    ['loopback, 10.0.0.0/8', 'loopback, 10.0.0.0/8'],
  ])('maps TRUST_PROXY=%j to %j', (value, expected) => {
    expect(parseTrustProxy(value)).toEqual(expected);
  });
});
