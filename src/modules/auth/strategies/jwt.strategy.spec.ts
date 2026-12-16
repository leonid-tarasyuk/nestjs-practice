import { UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../../common/enums/role.enum';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy.validate', () => {
  let usersService: { findById: ReturnType<typeof vi.fn> };
  let strategy: JwtStrategy;
  const payload = { sub: 'u1', email: 'a@b.c', role: Role.USER, ver: 2 };

  beforeEach(() => {
    usersService = {
      findById: vi
        .fn()
        .mockResolvedValue({ id: 'u1', email: 'a@b.c', role: Role.USER, tokenVersion: 2 }),
    };
    strategy = new JwtStrategy(
      { getOrThrow: () => 'x'.repeat(32) } as never,
      usersService as never,
    );
  });

  it('accepts a token with the current version', async () => {
    await expect(strategy.validate(payload)).resolves.toEqual({
      id: 'u1',
      email: 'a@b.c',
      role: Role.USER,
    });
  });

  it('rejects a token issued before logout / password change', async () => {
    usersService.findById.mockResolvedValue({ id: 'u1', role: Role.USER, tokenVersion: 3 });
    await expect(strategy.validate(payload)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token of a deleted user', async () => {
    usersService.findById.mockResolvedValue(null);
    await expect(strategy.validate(payload)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
