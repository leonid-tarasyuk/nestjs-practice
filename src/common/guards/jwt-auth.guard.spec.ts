import { ServiceUnavailableException } from '@nestjs/common';
import { TokenVerificationUnavailableError } from '../../modules/cognito/cognito-token-verifier';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../enums/role.enum';
import { INVALID_TOKEN_RATE_LIMIT } from '../throttling/throttling';
import { JwtAuthGuard } from './jwt-auth.guard';

const user = {
  id: 'u1',
  email: 'john@example.com',
  role: Role.USER,
  sessionsRevokedAt: null as Date | null,
};

describe('JwtAuthGuard', () => {
  let storage: { increment: ReturnType<typeof vi.fn> };
  let verifier: { verify: ReturnType<typeof vi.fn> };
  let usersService: { findByCognitoSub: ReturnType<typeof vi.fn> };
  let request: { ip: string; headers: Record<string, string>; user?: unknown };
  let isPublic: boolean;
  let guard: JwtAuthGuard;

  const context = () =>
    ({
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => request }),
    }) as unknown as ExecutionContext;

  const expect401 = async (message?: string) => {
    const result = guard.canActivate(context());
    await expect(result).rejects.toBeInstanceOf(UnauthorizedException);
    if (message) await expect(guard.canActivate(context())).rejects.toThrow(message);
  };

  beforeEach(() => {
    isPublic = false;
    request = { ip: '172.22.0.1', headers: { authorization: 'Bearer good.jwt' } };
    storage = { increment: vi.fn().mockResolvedValue({ totalHits: 1, isBlocked: false }) };
    verifier = { verify: vi.fn().mockResolvedValue({ sub: 'sub-1', authTime: 1_000 }) };
    usersService = { findByCognitoSub: vi.fn().mockResolvedValue({ ...user }) };
    guard = new JwtAuthGuard(
      { getAllAndOverride: () => isPublic } as never,
      storage as never,
      verifier as never,
      usersService as never,
    );
  });

  it('lets a valid token through and sets req.user without counting anything', async () => {
    await expect(guard.canActivate(context())).resolves.toBe(true);
    expect(verifier.verify).toHaveBeenCalledWith('good.jwt');
    expect(usersService.findByCognitoSub).toHaveBeenCalledWith('sub-1');
    expect(request.user).toEqual({ id: 'u1', email: 'john@example.com', role: Role.USER });
    expect(storage.increment).not.toHaveBeenCalled();
  });

  it('does not touch public routes', async () => {
    isPublic = true;
    request.headers = {};
    await expect(guard.canActivate(context())).resolves.toBe(true);
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('401 when the Authorization header is missing', async () => {
    request.headers = {};
    await expect401();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('401 when the Authorization header is not a Bearer token', async () => {
    request.headers = { authorization: 'Basic dXNlcjpwYXNz' };
    await expect401();
  });

  // Wrong pool, wrong client, an ID token, expired, bad signature: all a client problem.
  it('401 (not 500) when the verifier rejects the token', async () => {
    verifier.verify.mockRejectedValue(new Error('Token use not allowed: id'));
    await expect401('Invalid or expired token');
  });

  it('401 "User no longer exists" when no active user has this sub', async () => {
    usersService.findByCognitoSub.mockResolvedValue(null);
    await expect401('User no longer exists');
  });

  it('401 "Token has been revoked" for a sign-in before logout / password change', async () => {
    usersService.findByCognitoSub.mockResolvedValue({
      ...user,
      sessionsRevokedAt: new Date(1_000_500), // revoked at 1000.5 s, signed in at 1000 s
    });
    await expect401('Token has been revoked');
  });

  it('accepts a sign-in after the revocation', async () => {
    usersService.findByCognitoSub.mockResolvedValue({
      ...user,
      sessionsRevokedAt: new Date(999_000),
    });
    await expect(guard.canActivate(context())).resolves.toBe(true);
  });

  // Authentication runs before the throttler, so failed authentications are counted here,
  // per IP in an own bucket: a flood of bad tokens cannot use up anyone's login limit.
  it('counts a rejected token per IP and still answers 401', async () => {
    verifier.verify.mockRejectedValue(new Error('bad signature'));

    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(UnauthorizedException);
    expect(storage.increment).toHaveBeenCalledWith(
      'invalid-token:172.22.0.1',
      60_000,
      INVALID_TOKEN_RATE_LIMIT,
      60_000,
      'invalid-token',
    );
  });

  it('answers 429 once the IP sent too many invalid tokens', async () => {
    verifier.verify.mockRejectedValue(new Error('bad signature'));
    storage.increment.mockResolvedValue({
      totalHits: INVALID_TOKEN_RATE_LIMIT + 1,
      isBlocked: true,
    });

    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(ThrottlerException);
  });

  it('does not turn database errors into 401', async () => {
    const dbDown = new Error('connection terminated');
    usersService.findByCognitoSub.mockRejectedValue(dbDown);
    await expect(guard.canActivate(context())).rejects.toBe(dbDown);
    expect(storage.increment).not.toHaveBeenCalled();
  });

  // Not the client's fault: no 401 (clients would drop the session), no count toward the
  // invalid-token limit, and a 5xx so the critical-error alert goes out.
  it('503 when token verification is unavailable, without counting the request', async () => {
    verifier.verify.mockRejectedValue(
      new TokenVerificationUnavailableError(new Error('JWKS down')),
    );
    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storage.increment).not.toHaveBeenCalled();
  });
});
