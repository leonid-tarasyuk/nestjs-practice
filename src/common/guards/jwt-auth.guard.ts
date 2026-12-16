import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getStorageToken, ThrottlerException, type ThrottlerStorage } from '@nestjs/throttler';
import { isSessionRevoked } from '../../modules/auth/session-revocation';
import {
  CognitoTokenVerifier,
  TokenVerificationUnavailableError,
} from '../../modules/cognito/cognito-token-verifier';
import { UsersService } from '../../modules/users/users.service';
import { AuthUser } from '../decorators/current-user.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  INVALID_TOKEN_RATE_LIMIT,
  INVALID_TOKEN_THROTTLER,
  MINUTE_MS,
} from '../throttling/throttling';

interface AuthRequest {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  user?: AuthUser;
}

/**
 * Global guard: every route requires a valid Cognito access token unless marked @Public().
 * The user is re-read by the token's sub, so deleted accounts, changed roles and revoked
 * sessions (logout, password change) take effect immediately.
 * It runs before ThrottlerGuard (so limits can be counted per user), which means rejected
 * requests never reach the throttler: they are counted here instead, per IP in an own bucket,
 * and get 429 once an IP sends too many bad tokens.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(getStorageToken()) private readonly throttlerStorage: ThrottlerStorage,
    private readonly verifier: CognitoTokenVerifier,
    private readonly usersService: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    try {
      request.user = await this.authenticate(request);
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) await this.countRejected(request);
      throw err;
    }
  }

  private async authenticate(request: AuthRequest): Promise<AuthUser> {
    const header = request.headers.authorization;
    const [scheme, token] = typeof header === 'string' ? header.split(' ') : [];
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException('Missing bearer token');
    }

    let claims: { sub: string; authTime: number };
    try {
      claims = await this.verifier.verify(token);
    } catch (err) {
      // JWKS or network outage: 503 (and a critical alert), not a 401 that ends the session.
      if (err instanceof TokenVerificationUnavailableError) {
        throw new ServiceUnavailableException('Token verification is temporarily unavailable');
      }
      throw new UnauthorizedException('Invalid or expired token');
    }

    const user = await this.usersService.findByCognitoSub(claims.sub);
    if (!user) throw new UnauthorizedException('User no longer exists');
    if (isSessionRevoked(user, claims.authTime)) {
      throw new UnauthorizedException('Token has been revoked');
    }
    return { id: user.id, email: user.email, role: user.role };
  }

  private async countRejected(request: AuthRequest): Promise<void> {
    const { isBlocked } = await this.throttlerStorage.increment(
      `${INVALID_TOKEN_THROTTLER}:${request.ip}`,
      MINUTE_MS,
      INVALID_TOKEN_RATE_LIMIT,
      MINUTE_MS,
      INVALID_TOKEN_THROTTLER,
    );
    if (isBlocked) throw new ThrottlerException();
  }
}
