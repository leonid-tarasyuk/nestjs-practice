import { ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { getStorageToken, ThrottlerException, type ThrottlerStorage } from '@nestjs/throttler';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  INVALID_TOKEN_RATE_LIMIT,
  INVALID_TOKEN_THROTTLER,
  MINUTE_MS,
} from '../throttling/throttling';

/**
 * Global guard: every route requires a valid access token unless marked @Public().
 * It runs before ThrottlerGuard (so limits can be counted per user), which means rejected
 * requests never reach the throttler: they are counted here instead, per IP in an own bucket,
 * and get 429 once an IP sends too many bad tokens.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    @Inject(getStorageToken()) private readonly throttlerStorage: ThrottlerStorage,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    try {
      return (await super.canActivate(context)) as boolean;
    } catch (err) {
      if (err instanceof UnauthorizedException) await this.countRejected(context);
      throw err;
    }
  }

  private async countRejected(context: ExecutionContext): Promise<void> {
    const { ip } = context.switchToHttp().getRequest<{ ip?: string }>();
    const { isBlocked } = await this.throttlerStorage.increment(
      `${INVALID_TOKEN_THROTTLER}:${ip}`,
      MINUTE_MS,
      INVALID_TOKEN_RATE_LIMIT,
      MINUTE_MS,
      INVALID_TOKEN_THROTTLER,
    );
    if (isBlocked) throw new ThrottlerException();
  }
}
