import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiConsumes,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiAuth } from '../../common/decorators/api-auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ErrorResponseDto } from '../../common/filters/error-response.dto';
import { CredentialsThrottle } from '../../common/throttling/throttling';
import { AuthService } from './auth.service';
import { AuthResponseDto, TokensDto } from './dto/auth-response.dto';
import { LoginDto } from './dto/login.dto';
import { OAuthTokenRequestDto, OAuthTokenResponseDto } from './dto/oauth-token.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';

@ApiTags('Auth')
@ApiTooManyRequestsResponse({
  type: ErrorResponseDto,
  description:
    'Too many requests. Register, login and token: at most 10 per minute per IP and email; ' +
    'every route: 100 per minute per IP (anonymous) or per user. Login also answers 429 ' +
    'within the second of a logout: try again a second later.',
})
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  // Brute-force protection: 10/min per IP + email (see common/throttling).
  @CredentialsThrottle()
  @ApiOperation({ summary: 'Register a new user account' })
  @ApiCreatedResponse({ type: AuthResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'Email already registered' })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  // Brute-force protection: 10/min per IP + email (see common/throttling).
  @CredentialsThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Log in with email and password' })
  @ApiOkResponse({ type: AuthResponseDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Invalid credentials' })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Post('token')
  // Brute-force protection: 10/min per IP + email (see common/throttling).
  @CredentialsThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'OAuth2 password grant (used by the Swagger "Authorize" dialog)',
    description:
      'Form-encoded login with grant_type=password, username (email) and password. ' +
      'Returns the access token in OAuth2 format.',
  })
  @ApiConsumes('application/x-www-form-urlencoded')
  @ApiOkResponse({ type: OAuthTokenResponseDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Invalid credentials' })
  async token(@Body() dto: OAuthTokenRequestDto): Promise<OAuthTokenResponseDto> {
    const { accessToken, refreshToken } = await this.authService.login({
      email: dto.username,
      password: dto.password,
    });
    return { access_token: accessToken, token_type: 'Bearer', refresh_token: refreshToken };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange a refresh token for a new token pair' })
  @ApiOkResponse({ type: TokensDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Invalid or revoked token' })
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto.refreshToken);
  }

  @Post('logout')
  @ApiAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Log out',
    description: 'Revokes the refresh token and every access token issued so far.',
  })
  @ApiNoContentResponse()
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  logout(@CurrentUser('id') userId: string) {
    return this.authService.logout(userId);
  }
}
