import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../common/enums/role.enum';
import { User } from '../users/entities/user.entity';
import { AuthService } from './auth.service';

vi.mock('bcryptjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bcryptjs')>();
  return { ...actual, compare: vi.fn(actual.compare) };
});

const user = {
  id: 'u1',
  email: 'john@example.com',
  role: Role.USER,
  tokenVersion: 3,
  passwordHash: bcrypt.hashSync('Passw0rd!', 4),
} as User;

describe('AuthService', () => {
  let usersService: {
    findByEmail: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    rotateRefreshTokenHash: ReturnType<typeof vi.fn>;
    setRefreshTokenHash: ReturnType<typeof vi.fn>;
    revokeSessions: ReturnType<typeof vi.fn>;
  };
  let jwt: { signAsync: ReturnType<typeof vi.fn>; verifyAsync: ReturnType<typeof vi.fn> };
  let service: AuthService;

  beforeEach(() => {
    usersService = {
      findByEmail: vi.fn().mockResolvedValue(user),
      findById: vi.fn(),
      rotateRefreshTokenHash: vi.fn().mockResolvedValue(true),
      setRefreshTokenHash: vi.fn(),
      revokeSessions: vi.fn(),
    };
    jwt = {
      signAsync: vi.fn().mockResolvedValue('signed.jwt'),
      verifyAsync: vi.fn().mockResolvedValue({ sub: 'u1' }),
    };
    const config = { getOrThrow: vi.fn(() => 'x'.repeat(32)) };
    service = new AuthService(
      usersService as never,
      jwt as never,
      config as never,
      {
        notify: vi.fn(),
      } as never,
    );
  });

  it('puts the token version into the access token', async () => {
    await service.login({ email: user.email, password: 'Passw0rd!' });
    expect(jwt.signAsync).toHaveBeenCalledWith(
      { sub: 'u1', email: user.email, role: Role.USER, ver: 3 },
      expect.anything(),
    );
  });

  it('rejects a wrong password with 401', async () => {
    await expect(
      service.login({ email: user.email, password: 'wrong-pass' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('still runs a bcrypt comparison for an unknown email (no timing-based enumeration)', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    const compare = vi.mocked(bcrypt.compare);
    compare.mockClear();

    await expect(
      service.login({ email: 'nobody@example.com', password: 'Passw0rd!' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(compare).toHaveBeenCalledTimes(1);
  });

  describe('refresh', () => {
    const oldToken = 'old.refresh.jwt';
    const oldHash = createHash('sha256').update(oldToken).digest('hex');

    beforeEach(() => {
      usersService.findById.mockResolvedValue({ ...user, refreshTokenHash: oldHash });
    });

    it('rotates with compare-and-set on the old hash', async () => {
      await expect(service.refresh(oldToken)).resolves.toEqual({
        accessToken: 'signed.jwt',
        refreshToken: 'signed.jwt',
      });
      expect(usersService.rotateRefreshTokenHash).toHaveBeenCalledWith(
        'u1',
        oldHash,
        createHash('sha256').update('signed.jwt').digest('hex'),
      );
      expect(usersService.setRefreshTokenHash).not.toHaveBeenCalled();
    });

    it('rejects the second of two parallel refreshes with the same token (401)', async () => {
      usersService.rotateRefreshTokenHash.mockResolvedValue(false);
      await expect(service.refresh(oldToken)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects a token that is no longer stored (401)', async () => {
      usersService.findById.mockResolvedValue({ ...user, refreshTokenHash: 'other' });
      await expect(service.refresh(oldToken)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(usersService.rotateRefreshTokenHash).not.toHaveBeenCalled();
    });
  });

  it('logout revokes the refresh token and all issued access tokens', async () => {
    await service.logout('u1');
    expect(usersService.revokeSessions).toHaveBeenCalledWith('u1');
  });
});
