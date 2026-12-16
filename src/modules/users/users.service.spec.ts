import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CartItem } from '../cart/entities/cart-item.entity';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let repo: {
    findOne: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  let ordersService: { findAll: ReturnType<typeof vi.fn> };
  let cognito: Record<'checkPassword' | 'setPassword' | 'deleteUser', ReturnType<typeof vi.fn>>;
  let manager: Record<'delete' | 'update' | 'softDelete', ReturnType<typeof vi.fn>>;
  let notifications: { notify: ReturnType<typeof vi.fn> };
  let service: UsersService;
  let user: User;

  beforeEach(() => {
    user = { id: 'u1', email: 'john@example.com', refreshTokenHash: 'hash' } as User;
    repo = {
      findOne: vi.fn().mockResolvedValue(user),
      save: vi.fn(async (u) => u),
      update: vi.fn(),
    };
    ordersService = { findAll: vi.fn().mockResolvedValue({ items: [], total: 0 }) };
    cognito = {
      checkPassword: vi.fn().mockResolvedValue(true),
      setPassword: vi.fn(),
      deleteUser: vi.fn(),
    };
    manager = { delete: vi.fn(), update: vi.fn(), softDelete: vi.fn() };
    notifications = { notify: vi.fn() };
    const dataSource = { transaction: vi.fn((cb: (m: unknown) => unknown) => cb(manager)) };
    service = new UsersService(
      repo as never,
      dataSource as never,
      notifications as never,
      ordersService as never,
      cognito as never,
    );
  });

  describe('changePassword', () => {
    const dto = { currentPassword: 'OldPassw0rd!', newPassword: 'NewPassw0rd!' };

    it('rejects a wrong current password with 400 (not 401, which means "session expired")', async () => {
      cognito.checkPassword.mockResolvedValue(false);
      await expect(service.changePassword('u1', dto)).rejects.toThrow(
        new BadRequestException('Current password is incorrect'),
      );
      expect(cognito.setPassword).not.toHaveBeenCalled();
    });

    it('rejects a new password equal to the current one with 400', async () => {
      await expect(
        service.changePassword('u1', { currentPassword: 'Same1234', newPassword: 'Same1234' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(cognito.setPassword).not.toHaveBeenCalled();
    });

    it('sets the new password in Cognito and revokes every session', async () => {
      await service.changePassword('u1', dto);

      expect(cognito.checkPassword).toHaveBeenCalledWith('john@example.com', 'OldPassw0rd!');
      expect(cognito.setPassword).toHaveBeenCalledWith('john@example.com', 'NewPassw0rd!');
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { refreshTokenHash: null, sessionsRevokedAt: expect.any(Date) },
      );
    });
    // The new password must never coexist with valid old tokens: if the DB update failed after
    // the password change, a stolen token would outlive it. Revoking first is safe either way.
    it('revokes the sessions before changing the password', async () => {
      await service.changePassword('u1', dto);
      expect(repo.update.mock.invocationCallOrder[0]).toBeLessThan(
        cognito.setPassword.mock.invocationCallOrder[0],
      );
    });

    it('leaves the password unchanged when revoking the sessions fails', async () => {
      repo.update.mockRejectedValue(new Error('DB down'));
      await expect(service.changePassword('u1', dto)).rejects.toThrow('DB down');
      expect(cognito.setPassword).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('clears the cart, soft-deletes the user and deletes the Cognito user, then notifies', async () => {
      await service.remove('u1');

      expect(manager.delete).toHaveBeenCalledWith(CartItem, { userId: 'u1' });
      expect(manager.softDelete).toHaveBeenCalledWith(User, { id: 'u1' });
      expect(cognito.deleteUser).toHaveBeenCalledWith('john@example.com');
      // Cognito last: everything before it can still roll back.
      expect(cognito.deleteUser.mock.invocationCallOrder[0]).toBeGreaterThan(
        manager.softDelete.mock.invocationCallOrder[0],
      );
      expect(notifications.notify).toHaveBeenCalledWith({
        type: 'user.deleted',
        to: 'john@example.com',
        firstName: undefined,
      });
    });

    it('rolls back (500) and sends no email when Cognito cannot delete the user', async () => {
      cognito.deleteUser.mockRejectedValue(new Error('ServiceUnavailable'));

      await expect(service.remove('u1')).rejects.toThrow(
        new InternalServerErrorException(
          'Account could not be deleted; all changes have been rolled back',
        ),
      );
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('revokeSessions', () => {
    afterEach(() => vi.useRealTimers());

    // One UPDATE: the refresh token stops working and every access token issued so far
    // (auth_time up to now) is rejected by the auth guard.
    it('clears the refresh token and sets sessions_revoked_at to now', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-16T10:00:00.500Z') });
      await service.revokeSessions('u1');
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { refreshTokenHash: null, sessionsRevokedAt: new Date('2026-12-16T10:00:00.500Z') },
      );
    });
  });

  it('findByCognitoSub looks the user up by the Cognito sub', async () => {
    await expect(service.findByCognitoSub('sub-1')).resolves.toBe(user);
    expect(repo.findOne).toHaveBeenCalledWith({ where: { cognitoSub: 'sub-1' } });
  });

  it('findByRefreshTokenHash finds the session holder of a refresh token', async () => {
    await expect(service.findByRefreshTokenHash('abc')).resolves.toBe(user);
    expect(repo.findOne).toHaveBeenCalledWith({ where: { refreshTokenHash: 'abc' } });
  });

  it('setCognitoSub links the user to its Cognito account', async () => {
    await service.setCognitoSub('u1', 'sub-1');
    expect(repo.update).toHaveBeenCalledWith({ id: 'u1' }, { cognitoSub: 'sub-1' });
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
