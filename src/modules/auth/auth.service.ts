import { ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomUUID } from 'node:crypto';
import { NotificationService } from '../notifications/notification.service';
import { User } from '../users/entities/user.entity';
import { PASSWORD_SALT_ROUNDS, UsersService } from '../users/users.service';
import { AuthResponseDto, TokensDto } from './dto/auth-response.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtPayload } from './strategies/jwt.strategy';

// bcrypt only uses the first 72 bytes, so long JWTs are hashed with SHA-256 instead.
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

// Compared against when the email is unknown, so a login takes the same time either way
// and the response time does not reveal whether an account exists.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(randomUUID(), PASSWORD_SALT_ROUNDS);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    if (await this.usersService.findByEmail(dto.email)) {
      throw new ConflictException('An account with this email already exists');
    }

    const user = await this.usersService.create({
      email: dto.email,
      passwordHash: await bcrypt.hash(dto.password, PASSWORD_SALT_ROUNDS),
      firstName: dto.firstName,
      lastName: dto.lastName,
    });
    this.logger.log(`User registered: ${user.id}`);
    this.notifications.notify({
      type: 'user.registered',
      to: user.email,
      firstName: user.firstName,
    });

    return { ...(await this.issueTokens(user)), user };
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.usersService.findByEmail(dto.email);
    const valid = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !valid) throw new UnauthorizedException('Invalid email or password');

    this.logger.log(`User logged in: ${user.id}`);
    return { ...(await this.issueTokens(user)), user };
  }

  /** Rotates the refresh token: the old one becomes invalid after use. */
  async refresh(refreshToken: string): Promise<TokensDto> {
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(refreshToken, {
        secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.usersService.findById(payload.sub);
    const oldHash = hashToken(refreshToken);
    if (!user?.refreshTokenHash || user.refreshTokenHash !== oldHash) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    const tokens = await this.signTokens(user);
    // Compare-and-set, so two parallel refreshes with the same token cannot both succeed.
    const rotated = await this.usersService.rotateRefreshTokenHash(
      user.id,
      oldHash,
      hashToken(tokens.refreshToken),
    );
    if (!rotated) throw new UnauthorizedException('Refresh token has been revoked');
    return tokens;
  }

  /** Revokes the refresh token and every access token issued so far. */
  async logout(userId: string): Promise<void> {
    await this.usersService.revokeSessions(userId);
    this.logger.log(`User logged out: ${userId}`);
  }

  /** Signs a new pair and stores the refresh token hash (login / register). */
  private async issueTokens(user: User): Promise<TokensDto> {
    const tokens = await this.signTokens(user);
    await this.usersService.setRefreshTokenHash(user.id, hashToken(tokens.refreshToken));
    return tokens;
  }

  private async signTokens(user: User): Promise<TokensDto> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      ver: user.tokenVersion,
    };
    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(payload, {
        secret: this.config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: this.config.getOrThrow('JWT_ACCESS_TTL'),
      }),
      this.jwt.signAsync(
        { sub: user.id, jti: randomUUID() },
        {
          secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
          expiresIn: this.config.getOrThrow('JWT_REFRESH_TTL'),
        },
      ),
    ]);
    return { accessToken, refreshToken };
  }
}
