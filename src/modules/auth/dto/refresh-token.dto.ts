import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RefreshTokenDto {
  /** The refresh token from login. Opaque: Cognito issues it encrypted (JWE). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  refreshToken: string;
}
