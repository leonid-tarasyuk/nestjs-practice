import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  INestApplication,
  Post,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_RATE_LIMIT,
  CredentialsThrottle,
  DEFAULT_RATE_LIMIT,
  parseTrustProxy,
  throttlerOptions,
} from '../src/common/throttling/throttling';
import { UsersController } from '../src/modules/users/users.controller';

@Controller()
class FakeController {
  @Post('login')
  @HttpCode(200)
  @CredentialsThrottle()
  login() {
    return { ok: true };
  }

  @Post('password')
  @HttpCode(200)
  @CredentialsThrottle()
  password() {
    return { ok: true };
  }

  @Get('me')
  me() {
    return { ok: true };
  }
}

/** Stands in for JwtAuthGuard: it runs before throttling and sets req.user. */
class FakeAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const id = req.headers['x-user'];
    if (id) req.user = { id };
    return true;
  }
}

// Every client comes from 127.0.0.1 here, like all host clients behind Docker's NAT gateway.
describe('rate limiting with a shared client IP', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(throttlerOptions)],
      controllers: [FakeController],
      providers: [
        { provide: APP_GUARD, useClass: FakeAuthGuard },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    (app as NestExpressApplication).set('trust proxy', parseTrustProxy('1'));
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', 'localhost');
  });

  afterAll(() => app.close());

  const login = (email: string, forwardedFor?: string) =>
    fetch(`${base}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}),
      },
      body: JSON.stringify({ email }),
    }).then((res) => res.status);

  it('brute force on one email is stopped without locking out other emails', async () => {
    for (let i = 0; i < AUTH_RATE_LIMIT; i++) expect(await login('victim@x.com')).toBe(200);
    expect(await login('victim@x.com')).toBe(429);
    expect(await login('Other@x.com')).toBe(200);
  });

  it('uses the client IP from X-Forwarded-For when TRUST_PROXY is set', async () => {
    for (let i = 0; i < AUTH_RATE_LIMIT; i++) {
      expect(await login('proxied@x.com', '203.0.113.1')).toBe(200);
    }
    expect(await login('proxied@x.com', '203.0.113.1')).toBe(429);
    expect(await login('proxied@x.com', '203.0.113.2')).toBe(200);
  });

  it('gives every signed-in user an own general bucket', async () => {
    const me = (user: string) =>
      fetch(`${base}/me`, { headers: { 'x-user': user } }).then((res) => res.status);
    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) expect(await me('u1')).toBe(200);
    expect(await me('u1')).toBe(429);
    expect(await me('u2')).toBe(200);
  });

  // A stolen access token must not allow guessing the current password at the general rate,
  // and on AWS failed attempts can lock the owner out of Cognito.
  it('limits password changes per user to the credentials rate', async () => {
    const change = (user: string) =>
      fetch(`${base}/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user': user },
        body: JSON.stringify({ currentPassword: 'guess', newPassword: 'Passw0rd!' }),
      }).then((res) => res.status);
    for (let i = 0; i < AUTH_RATE_LIMIT; i++) expect(await change('pw-u1')).toBe(200);
    expect(await change('pw-u1')).toBe(429);
    expect(await change('pw-u2')).toBe(200);
  });
});

describe('credentials throttling on real routes', () => {
  it('applies to PATCH /users/me/password', () => {
    expect(
      Reflect.getMetadata('throttle:credentials', UsersController.prototype.changePassword),
    ).toBe(true);
  });
});
