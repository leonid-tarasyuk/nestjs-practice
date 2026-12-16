import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { CognitoTokenVerifier } from '../cognito/cognito-token-verifier';
import { CognitoService, CognitoTokens } from '../cognito/cognito.service';
import { NotificationService } from '../notifications/notification.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { AuthResponseDto, TokensDto } from './dto/auth-response.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { isSessionRevoked } from './session-revocation';

/** Refresh tokens are stored hashed: the DB never holds a usable token. */
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Authentication through AWS Cognito. Passwords and token signing live in the user pool;
 * this service keeps the app's side: the users row (linked by the Cognito sub), roles,
 * the refresh token of the current session and session revocation (see isSessionRevoked).
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly cognito: CognitoService,
    private readonly verifier: CognitoTokenVerifier,
    private readonly notifications: NotificationService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    if (await this.usersService.findByEmail(dto.email)) {
      throw new ConflictException('An account with this email already exists');
    }

    const sub = await this.cognito.signUp(dto.email, dto.password, dto.firstName, dto.lastName);
    let user: User;
    try {
      user = await this.usersService.create({
        email: dto.email,
        cognitoSub: sub,
        firstName: dto.firstName,
        lastName: dto.lastName,
      });
    } catch (err) {
      // Do not leave a Cognito account without a users row behind.
      try {
        await this.cognito.deleteUser(dto.email);
      } catch (cleanupErr) {
        this.logger.error(
          `Registration failed in the DB, and Cognito user ${sub} could not be deleted: ` +
            `${(cleanupErr as Error).message}. Delete it from the user pool manually.`,
        );
      }
      throw err;
    }

    this.logger.log(`User registered: ${user.id}`);
    this.notifications.notify({
      type: 'user.registered',
      to: user.email,
      firstName: user.firstName,
    });
    return this.login({ email: dto.email, password: dto.password });
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const tokens = await this.cognito.login(dto.email, dto.password);
    const session = await this.checkSession(tokens);

    // A sign-in in the same second as a logout counts as revoked (auth_time has second
    // precision), so this session would be rejected for its whole life: the client retries.
    if (session.revoked) {
      throw new HttpException(
        'Signed out less than a second ago; try again in a second',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.usersService.setRefreshTokenHash(session.user.id, hashToken(tokens.refreshToken));
    this.logger.log(`User logged in: ${session.user.id}`);
    return { ...tokens, user: session.user };
  }

  /** Only the refresh token of the current session is accepted (logout clears it). */
  async refresh(refreshToken: string): Promise<TokensDto> {
    const holder = await this.usersService.findByRefreshTokenHash(hashToken(refreshToken));
    if (!holder) throw new UnauthorizedException('Refresh token has been revoked');

    const tokens = await this.cognito.refresh(refreshToken);
    const { sub, authTime } = await this.verifier.verify(tokens.accessToken);
    if (sub !== holder.cognitoSub) throw new UnauthorizedException('Invalid refresh token');
    if (isSessionRevoked(holder, authTime)) {
      throw new UnauthorizedException('Token has been revoked');
    }
    return tokens;
  }

  /** Revokes the refresh token and every access token issued so far. */
  async logout(userId: string): Promise<void> {
    await this.usersService.revokeSessions(userId);
    this.logger.log(`User logged out: ${userId}`);
  }

  /** Finds the user of fresh tokens and tells whether the session is already revoked. */
  private async checkSession(tokens: CognitoTokens): Promise<{ user: User; revoked: boolean }> {
    const { sub, authTime } = await this.verifier.verify(tokens.accessToken);
    const user = await this.usersService.findByCognitoSub(sub);
    // A Cognito account without an active users row (e.g. deleted): same answer as wrong
    // credentials, so the response does not reveal which accounts exist.
    if (!user) throw new UnauthorizedException('Invalid email or password');
    return { user, revoked: isSessionRevoked(user, authTime) };
  }
}
