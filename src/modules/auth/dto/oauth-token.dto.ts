import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Equals, IsEmail, IsOptional, IsString } from 'class-validator';

/**
 * OAuth2 "password" grant request (application/x-www-form-urlencoded).
 * Used by the Swagger UI "Authorize" dialog to log in with email + password.
 */
export class OAuthTokenRequestDto {
  @ApiProperty({ example: 'password' })
  @Equals('password', { message: 'grant_type must be "password"' })
  grant_type: string;

  /** The account email. */
  @ApiProperty({ example: 'admin@pizza.local' })
  @IsEmail()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  username: string;

  @ApiProperty({ example: 'Admin123!' })
  @IsString()
  password: string;

  // Swagger UI may send these; they are accepted and ignored.
  @ApiPropertyOptional() @IsOptional() @IsString() scope?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() client_id?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() client_secret?: string;
}

export class OAuthTokenResponseDto {
  @ApiProperty() access_token: string;
  @ApiProperty({ example: 'Bearer' }) token_type: 'Bearer';
  @ApiProperty() refresh_token: string;
}
