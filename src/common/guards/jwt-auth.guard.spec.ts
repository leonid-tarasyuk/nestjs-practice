import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INVALID_TOKEN_RATE_LIMIT } from '../throttling/throttling';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('JwtAuthGuard', () => {
  const passportCanActivate = vi.spyOn(
    Object.getPrototypeOf(JwtAuthGuard.prototype) as { canActivate: () => Promise<boolean> },
    'canActivate',
  );
  let storage: { increment: ReturnType<typeof vi.fn> };
  let guard: JwtAuthGuard;
  const context = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => ({ ip: '172.22.0.1' }) }),
  } as unknown as ExecutionContext;

  beforeEach(() => {
    storage = { increment: vi.fn().mockResolvedValue({ totalHits: 1, isBlocked: false }) };
    guard = new JwtAuthGuard({ getAllAndOverride: () => false } as never, storage as never);
  });

  afterEach(() => passportCanActivate.mockReset());

  it('lets a valid token through without counting anything', async () => {
    passportCanActivate.mockResolvedValue(true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(storage.increment).not.toHaveBeenCalled();
  });

  // Authentication runs before the throttler, so failed authentications are counted here,
  // per IP in an own bucket: a flood of bad tokens cannot use up anyone's login limit.
  it('counts a rejected token per IP and still answers 401', async () => {
    passportCanActivate.mockRejectedValue(new UnauthorizedException());

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(storage.increment).toHaveBeenCalledWith(
      'invalid-token:172.22.0.1',
      60_000,
      INVALID_TOKEN_RATE_LIMIT,
      60_000,
      'invalid-token',
    );
  });

  it('answers 429 once the IP sent too many invalid tokens', async () => {
    passportCanActivate.mockRejectedValue(new UnauthorizedException());
    storage.increment.mockResolvedValue({
      totalHits: INVALID_TOKEN_RATE_LIMIT + 1,
      isBlocked: true,
    });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ThrottlerException);
  });

  it('does not touch public routes', async () => {
    guard = new JwtAuthGuard({ getAllAndOverride: () => true } as never, storage as never);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(passportCanActivate).not.toHaveBeenCalled();
  });
});
