import { UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthController } from './auth.controller';

describe('AuthController.token (OAuth2 password flow for Swagger UI)', () => {
  let authService: { login: ReturnType<typeof vi.fn> };
  let controller: AuthController;

  beforeEach(() => {
    authService = {
      login: vi.fn().mockResolvedValue({
        accessToken: 'access.jwt',
        refreshToken: 'refresh.jwt',
        user: { id: 'u1' },
      }),
    };
    controller = new AuthController(authService as never);
  });

  it('logs in with username as email and returns an OAuth2 token response', async () => {
    const result = await controller.token({
      grant_type: 'password',
      username: 'admin@pizza.local',
      password: 'Admin123!',
    });

    expect(authService.login).toHaveBeenCalledWith({
      email: 'admin@pizza.local',
      password: 'Admin123!',
    });
    expect(result).toEqual({
      access_token: 'access.jwt',
      token_type: 'Bearer',
      refresh_token: 'refresh.jwt',
    });
  });

  it('propagates 401 for wrong credentials', async () => {
    authService.login.mockRejectedValue(new UnauthorizedException());

    await expect(
      controller.token({ grant_type: 'password', username: 'a@b.c', password: 'wrong-pass' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
