import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let repo: {
    findOne: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  let ordersService: { findAll: ReturnType<typeof vi.fn> };
  let service: UsersService;
  let user: User;

  beforeEach(() => {
    user = {
      id: 'u1',
      passwordHash: bcrypt.hashSync('OldPassw0rd!', 4),
      refreshTokenHash: 'hash',
      tokenVersion: 1,
    } as User;
    repo = {
      findOne: vi.fn().mockResolvedValue(user),
      save: vi.fn(async (u) => u),
      update: vi.fn(),
    };
    ordersService = { findAll: vi.fn().mockResolvedValue({ items: [], total: 0 }) };
    service = new UsersService(
      repo as never,
      {} as never,
      { notify: vi.fn() } as never,
      ordersService as never,
    );
  });

  describe('changePassword', () => {
    it('rejects a wrong current password with 400 (not 401, which means "session expired")', async () => {
      await expect(
        service.changePassword('u1', { currentPassword: 'wrong', newPassword: 'NewPassw0rd!' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repo.update).not.toHaveBeenCalled();
    });

    // The version is incremented in SQL, not written as an absolute value read earlier:
    // a concurrent logout/login cannot make the bump get lost.
    it('stores the new hash and atomically revokes all sessions', async () => {
      await service.changePassword('u1', {
        currentPassword: 'OldPassw0rd!',
        newPassword: 'NewPassw0rd!',
      });

      expect(repo.save).not.toHaveBeenCalled();
      const [where, changes] = repo.update.mock.calls[0];
      expect(where).toEqual({ id: 'u1' });
      expect(await bcrypt.compare('NewPassw0rd!', changes.passwordHash)).toBe(true);
      expect(changes.refreshTokenHash).toBeNull();
      expect(changes.tokenVersion()).toBe('"token_version" + 1');
    });
  });

  describe('rotateRefreshTokenHash', () => {
    it('swaps the hash only if the old one is still stored (compare-and-set)', async () => {
      repo.update.mockResolvedValue({ affected: 1 });
      await expect(service.rotateRefreshTokenHash('u1', 'old', 'new')).resolves.toBe(true);
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'u1', refreshTokenHash: 'old' },
        { refreshTokenHash: 'new' },
      );
    });

    it('reports failure when a concurrent refresh already rotated it', async () => {
      repo.update.mockResolvedValue({ affected: 0 });
      await expect(service.rotateRefreshTokenHash('u1', 'old', 'new')).resolves.toBe(false);
    });
  });

  describe('revokeSessions', () => {
    it('clears the refresh token and bumps the token version', async () => {
      await service.revokeSessions('u1');
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { refreshTokenHash: null, tokenVersion: expect.any(Function) },
      );
    });
  });

  describe('findOrders', () => {
    const query = { page: 1, limit: 20, skip: 0 } as never;

    // Order history outlives the account: an admin can still open orders of a deleted user.
    it('lists the orders of a soft-deleted user as well', async () => {
      const result = await service.findOrders('u1', query);

      expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 'u1' }, withDeleted: true });
      expect(ordersService.findAll).toHaveBeenCalledWith(query, { userId: 'u1' });
      expect(result).toEqual({ items: [], total: 0 });
    });

    it('returns 404 for a user that never existed', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.findOrders('nope', query)).rejects.toBeInstanceOf(NotFoundException);
      expect(ordersService.findAll).not.toHaveBeenCalled();
    });
  });
});
