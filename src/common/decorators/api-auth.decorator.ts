import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiOAuth2 } from '@nestjs/swagger';

/** Swagger security scheme name for the email/password (OAuth2 password flow) login. */
export const SWAGGER_PASSWORD_AUTH = 'password';

/**
 * Documents a protected route in Swagger: it can be called either with a pasted
 * Bearer token or after logging in with email + password in the "Authorize" dialog.
 */
export const ApiAuth = () => applyDecorators(ApiBearerAuth(), ApiOAuth2([], SWAGGER_PASSWORD_AUTH));
