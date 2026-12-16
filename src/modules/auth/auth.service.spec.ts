import {
  ConflictException,
  HttpException,
  HttpStatus,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../common/enums/role.enum';
import { User } from '../users/entities/user.entity';
import { AuthService } from './auth.service';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const dto = {
  email: 'john@example.com',
  password: 'Passw0rd!',
  firstName: 'John',
  lastName: 'Doe',
};
const tokens = { accessToken: 'access.jwt', refreshToken: 'refresh-token' };

describe('AuthService', () => {
  let user: User;
  let usersService: Record<
    | 'findByEmail'
    | 'findByCognitoSub'
    | 'findByRefreshTokenHash'
    | 'create'
    | 'setRefreshTokenHash'
    | 'revokeSessions',
    ReturnType<typeof vi.fn>
  >;
  let cognito: Record<'signUp' | 'login' | 'refresh' | 'deleteUser', ReturnType<typeof vi.fn>>;
  let verifier: { verify: ReturnType<typeof vi.fn> };
  let notifications: { notify: ReturnType<typeof vi.fn> };
  let service: AuthService;

  beforeEach(() => {
    user = {
      id: 'u1',
      email: dto.email,
      firstName: 'John',
      role: Role.USER,
      cognitoSub: 'sub-1',
      refreshTokenHash: sha256('refresh-token'),
      sessionsRevokedAt: null,
    } as User;
    usersService = {
      findByEmail: vi.fn().mockResolvedValue(null),
      findByCognitoSub: vi.fn().mockResolvedValue(user),
      findByRefreshTokenHash: vi.fn().mockResolvedValue(user),
      create: vi.fn().mockResolvedValue(user),
      setRefreshTokenHash: vi.fn(),
      revokeSessions: vi.fn(),
    };
    cognito = {
      signUp: vi.fn().mockResolvedValue('sub-1'),
      login: vi.fn().mockResolvedValue(tokens),
      refresh: vi.fn().mockResolvedValue({ ...tokens, accessToken: 'access2.jwt' }),
      deleteUser: vi.fn(),
    };
    verifier = { verify: vi.fn().mockResolvedValue({ sub: 'sub-1', authTime: 2_000_000_000 }) };
    notifications = { notify: vi.fn() };
    service = new AuthService(
      usersService as never,
      cognito as never,
      verifier as never,
      notifications as never,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('register', () => {
    it('409 when the email is already registered, without calling Cognito', async () => {
      usersService.findByEmail.mockResolvedValue(user);
      await expect(service.register(dto)).rejects.toBeInstanceOf(ConflictException);
      expect(cognito.signUp).not.toHaveBeenCalled();
    });

    it('signs up in Cognito, stores the user with its sub, notifies and signs in', async () => {
      const result = await service.register(dto);

      expect(cognito.signUp).toHaveBeenCalledWith(dto.email, dto.password, 'John', 'Doe');
      expect(usersService.create).toHaveBeenCalledWith({
        email: dto.email,
        cognitoSub: 'sub-1',
        firstName: 'John',
        lastName: 'Doe',
      });
      expect(notifications.notify).toHaveBeenCalledWith({
        type: 'user.registered',
        to: dto.email,
        firstName: 'John',
      });
      expect(usersService.setRefreshTokenHash).toHaveBeenCalledWith('u1', sha256('refresh-token'));
      expect(result).toEqual({ ...tokens, user });
    });

    it('deletes the Cognito user again when the DB insert fails', async () => {
      const dbError = new Error('insert failed');
      usersService.create.mockRejectedValue(dbError);

      await expect(service.register(dto)).rejects.toBe(dbError);
      expect(cognito.deleteUser).toHaveBeenCalledWith(dto.email);
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('logs the orphan sub (not the email) when the compensation fails too', async () => {
      const dbError = new Error('insert failed');
      usersService.create.mockRejectedValue(dbError);
      cognito.deleteUser.mockRejectedValue(new Error('Cognito down'));
      const logError = vi.spyOn(Logger.prototype, 'error');

      await expect(service.register(dto)).rejects.toBe(dbError);
      const message = String(logError.mock.calls[0][0]);
      expect(message).toContain('sub-1');
      expect(message).not.toContain(dto.email);
    });
  });

  describe('login', () => {
    it('returns the Cognito tokens and the DB user, and stores the refresh token hash', async () => {
      await expect(service.login({ email: dto.email, password: dto.password })).resolves.toEqual({
        ...tokens,
        user,
      });
      expect(cognito.login).toHaveBeenCalledWith(dto.email, dto.password);
      expect(verifier.verify).toHaveBeenCalledWith('access.jwt');
      expect(usersService.setRefreshTokenHash).toHaveBeenCalledWith('u1', sha256('refresh-token'));
    });

    it('401 "Invalid email or password" for a Cognito user without an active DB account', async () => {
      usersService.findByCognitoSub.mockResolvedValue(null);
      await expect(service.login({ email: dto.email, password: dto.password })).rejects.toThrow(
        new UnauthorizedException('Invalid email or password'),
      );
      expect(usersService.setRefreshTokenHash).not.toHaveBeenCalled();
    });

    // auth_time has second precision: a session signed in during the second of a logout would
    // be rejected for its whole life. The client is told to retry; no waiting on the server.
    it('429 "try again in a second" when the session falls in the revoked second', async () => {
      usersService.findByCognitoSub.mockResolvedValue({
        ...user,
        sessionsRevokedAt: new Date(1_000_200),
      });
      verifier.verify.mockResolvedValue({ sub: 'sub-1', authTime: 1_000 });

      const error = await service
        .login({ email: dto.email, password: dto.password })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect((error as HttpException).message).toBe(
        'Signed out less than a second ago; try again in a second',
      );
      expect(cognito.login).toHaveBeenCalledTimes(1);
      expect(usersService.setRefreshTokenHash).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    it('returns the new pair when the session is live', async () => {
      await expect(service.refresh('refresh-token')).resolves.toEqual({
        accessToken: 'access2.jwt',
        refreshToken: 'refresh-token',
      });
      expect(usersService.findByRefreshTokenHash).toHaveBeenCalledWith(sha256('refresh-token'));
      expect(cognito.refresh).toHaveBeenCalledWith('refresh-token');
    });

    // Logout clears the hash: the old refresh token is refused before Cognito is asked,
    // which also covers cognito-local, where refresh tokens cannot be revoked.
    it('401 "Refresh token has been revoked" when no session holds this token', async () => {
      usersService.findByRefreshTokenHash.mockResolvedValue(null);
      await expect(service.refresh('old-token')).rejects.toThrow(
        new UnauthorizedException('Refresh token has been revoked'),
      );
      expect(cognito.refresh).not.toHaveBeenCalled();
    });

    it('401 "Token has been revoked" when the refreshed session was signed in before a revocation', async () => {
      usersService.findByRefreshTokenHash.mockResolvedValue({
        ...user,
        sessionsRevokedAt: new Date(2_000_000_000_000),
      });
      await expect(service.refresh('refresh-token')).rejects.toThrow(
        new UnauthorizedException('Token has been revoked'),
      );
    });

    it('401 when the refreshed token belongs to another Cognito user', async () => {
      verifier.verify.mockResolvedValue({ sub: 'someone-else', authTime: 2_000_000_000 });
      await expect(service.refresh('refresh-token')).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  it('logout revokes the sessions in the DB', async () => {
    await service.logout('u1');
    expect(usersService.revokeSessions).toHaveBeenCalledWith('u1');
  });
});
