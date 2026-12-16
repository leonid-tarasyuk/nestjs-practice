import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CognitoJwtVerifier, JwtVerifier } from 'aws-jwt-verify';
import { FetchError, JwksNotAvailableInCacheError } from 'aws-jwt-verify/error';
import type { Jwks } from 'aws-jwt-verify/jwk';

export interface VerifiedAccessToken {
  sub: string;
  /** Sign-in time, in seconds. In AWS it survives refreshes; cognito-local resets it. */
  authTime: number;
}

interface AccessTokenVerifier {
  verify(token: string): Promise<{ sub?: unknown; auth_time?: unknown }>;
  cacheJwks(jwks: Jwks): void;
}

/**
 * Verifies Cognito access tokens: signature (JWKS, cached), issuer, expiry, token_use=access
 * and the app client id. A token that fails the checks throws the library's error (the guard
 * answers 401); a JWKS or network outage throws TokenVerificationUnavailableError (the guard
 * answers 503).
 *
 * Real Cognito: CognitoJwtVerifier with its built-in issuer and JWKS URL.
 * Emulator (AWS_COGNITO_ENDPOINT set): a generic verifier on the emulator's JWKS, with the
 * same checks done in customJwtCheck (CognitoJwtVerifier only accepts AWS pool ids). The
 * library fetches JWKS over https only, so the emulator's http JWKS is loaded here once and
 * handed to the verifier (cognito-local signs with one fixed key).
 */
/** The token could not be checked (JWKS or network unavailable): not the client's fault. */
export class TokenVerificationUnavailableError extends Error {
  constructor(readonly cause: unknown) {
    super(
      `Token verification unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'TokenVerificationUnavailableError';
  }
}

const isOutage = (err: unknown) =>
  err instanceof FetchError || err instanceof JwksNotAvailableInCacheError;

@Injectable()
export class CognitoTokenVerifier {
  private readonly verifier: AccessTokenVerifier;
  /** Set for emulators only: JWKS that this class loads itself. */
  private readonly emulatorJwksUri?: string;
  private jwksLoaded?: Promise<void>;

  constructor(config: ConfigService) {
    const poolId = config.getOrThrow<string>('AWS_COGNITO_USER_POOL_ID');
    const clientId = config.getOrThrow<string>('AWS_COGNITO_CLIENT_ID');
    const endpoint = config.get<string>('AWS_COGNITO_ENDPOINT')?.replace(/\/+$/, '');

    if (!endpoint) {
      this.verifier = CognitoJwtVerifier.create({
        userPoolId: poolId,
        tokenUse: 'access',
        clientId,
      }) as AccessTokenVerifier;
      return;
    }

    this.emulatorJwksUri = `${endpoint}/${poolId}/.well-known/jwks.json`;
    this.verifier = JwtVerifier.create({
      issuer: config.get<string>('AWS_COGNITO_ISSUER') || `${endpoint}/${poolId}`,
      audience: null, // access tokens carry client_id, not aud
      jwksUri: this.emulatorJwksUri,
      customJwtCheck: ({ payload }) => {
        if (payload.token_use !== 'access') throw new Error('Not an access token');
        if (payload.client_id !== clientId) throw new Error('Token of another app client');
      },
    }) as AccessTokenVerifier;
  }

  async verify(token: string): Promise<VerifiedAccessToken> {
    if (this.emulatorJwksUri) {
      await this.loadEmulatorJwks(this.emulatorJwksUri).catch((err: unknown) => {
        throw new TokenVerificationUnavailableError(err);
      });
    }
    let payload: Awaited<ReturnType<AccessTokenVerifier['verify']>>;
    try {
      payload = await this.verifier.verify(token);
    } catch (err) {
      throw isOutage(err) ? new TokenVerificationUnavailableError(err) : err;
    }
    if (typeof payload.sub !== 'string' || typeof payload.auth_time !== 'number') {
      throw new Error('Access token without sub or auth_time');
    }
    return { sub: payload.sub, authTime: payload.auth_time };
  }

  private loadEmulatorJwks(uri: string): Promise<void> {
    this.jwksLoaded ??= (async () => {
      const response = await fetch(uri);
      if (!response.ok) throw new Error(`JWKS request failed with status ${response.status}`);
      this.verifier.cacheJwks((await response.json()) as Jwks);
    })().catch((err: unknown) => {
      this.jwksLoaded = undefined; // retry on the next request
      throw err;
    });
    return this.jwksLoaded;
  }
}
