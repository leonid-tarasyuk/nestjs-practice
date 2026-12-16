import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { cognitoCreate, jwtCreate, verify, cacheJwks } = vi.hoisted(() => {
  const verify = vi.fn();
  const cacheJwks = vi.fn();
  return {
    verify,
    cacheJwks,
    cognitoCreate: vi.fn(() => ({ verify, cacheJwks })),
    jwtCreate: vi.fn(() => ({ verify, cacheJwks })),
  };
});

vi.mock('aws-jwt-verify', () => ({
  CognitoJwtVerifier: { create: cognitoCreate },
  JwtVerifier: { create: jwtCreate },
}));

import { FetchError, JwksNotAvailableInCacheError, JwtExpiredError } from 'aws-jwt-verify/error';
import { CognitoTokenVerifier, TokenVerificationUnavailableError } from './cognito-token-verifier';

const settings: Record<string, string> = {
  AWS_REGION: 'eu-central-1',
  AWS_COGNITO_USER_POOL_ID: 'eu-central-1_AbC123',
  AWS_COGNITO_CLIENT_ID: 'client1',
  AWS_COGNITO_ENDPOINT: '',
  AWS_COGNITO_ISSUER: '',
};
const config = (overrides: Record<string, string> = {}) => {
  const values = { ...settings, ...overrides };
  return { get: (key: string) => values[key], getOrThrow: (key: string) => values[key] } as never;
};

type CustomCheck = (props: { payload: Record<string, unknown> }) => void;
const localCustomCheck = (): CustomCheck =>
  (jwtCreate.mock.calls.at(-1) as unknown as [{ customJwtCheck: CustomCheck }])[0].customJwtCheck;

describe('CognitoTokenVerifier', () => {
  beforeEach(() => {
    cognitoCreate.mockClear();
    jwtCreate.mockClear();
    verify.mockReset();
    cacheJwks.mockReset();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('verifies access tokens of the app client against real Cognito when no endpoint is set', () => {
    new CognitoTokenVerifier(config());
    expect(cognitoCreate).toHaveBeenCalledWith({
      userPoolId: 'eu-central-1_AbC123',
      tokenUse: 'access',
      clientId: 'client1',
    });
    expect(jwtCreate).not.toHaveBeenCalled();
  });

  it('uses the emulator JWKS and derives the issuer from the endpoint', () => {
    new CognitoTokenVerifier(
      config({
        AWS_COGNITO_ENDPOINT: 'http://localhost:9229',
        AWS_COGNITO_USER_POOL_ID: 'local_pizza',
      }),
    );
    expect(jwtCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        issuer: 'http://localhost:9229/local_pizza',
        audience: null,
        jwksUri: 'http://localhost:9229/local_pizza/.well-known/jwks.json',
      }),
    );
  });

  it('uses AWS_COGNITO_ISSUER when set (app reaches the emulator under another host name)', () => {
    new CognitoTokenVerifier(
      config({
        AWS_COGNITO_ENDPOINT: 'http://cognito-local:9229',
        AWS_COGNITO_USER_POOL_ID: 'local_pizza',
        AWS_COGNITO_ISSUER: 'http://localhost:9229/local_pizza',
      }),
    );
    expect(jwtCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        issuer: 'http://localhost:9229/local_pizza',
        jwksUri: 'http://cognito-local:9229/local_pizza/.well-known/jwks.json',
      }),
    );
  });

  it.each([
    [{ token_use: 'id', client_id: 'client1' }],
    [{ token_use: 'access', client_id: 'other-client' }],
  ])(
    'with the emulator, rejects tokens that are not access tokens of the app client: %j',
    (payload) => {
      new CognitoTokenVerifier(config({ AWS_COGNITO_ENDPOINT: 'http://localhost:9229' }));
      const check = localCustomCheck();
      expect(() => check({ payload })).toThrow();
      expect(() => check({ payload: { token_use: 'access', client_id: 'client1' } })).not.toThrow();
    },
  );

  it('returns sub and auth_time of a valid token', async () => {
    verify.mockResolvedValue({ sub: 'sub-1', auth_time: 1797409620, token_use: 'access' });
    const verifier = new CognitoTokenVerifier(config());

    await expect(verifier.verify('jwt')).resolves.toEqual({ sub: 'sub-1', authTime: 1797409620 });
    expect(verify).toHaveBeenCalledWith('jwt');
  });

  // aws-jwt-verify only fetches JWKS over https; emulators serve plain http.
  it('with the emulator, loads the JWKS over http once and hands it to the verifier', async () => {
    const jwks = { keys: [{ kid: 'CognitoLocal', kty: 'RSA' }] };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(jwks) });
    vi.stubGlobal('fetch', fetchMock);
    verify.mockResolvedValue({ sub: 'sub-1', auth_time: 1 });
    const verifier = new CognitoTokenVerifier(
      config({
        AWS_COGNITO_ENDPOINT: 'http://localhost:9229',
        AWS_COGNITO_USER_POOL_ID: 'local_pizza',
      }),
    );

    await verifier.verify('jwt1');
    await verifier.verify('jwt2');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9229/local_pizza/.well-known/jwks.json',
    );
    expect(cacheJwks).toHaveBeenCalledWith(jwks);
    expect(cacheJwks.mock.invocationCallOrder[0]).toBeLessThan(verify.mock.invocationCallOrder[0]);
  });

  it('with real Cognito, leaves JWKS fetching to the library', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    verify.mockResolvedValue({ sub: 'sub-1', auth_time: 1 });
    await new CognitoTokenVerifier(config()).verify('jwt');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cacheJwks).not.toHaveBeenCalled();
  });

  it('propagates verification errors', async () => {
    verify.mockRejectedValue(new Error('Token expired'));
    await expect(new CognitoTokenVerifier(config()).verify('jwt')).rejects.toThrow('Token expired');
  });

  // A JWKS or network outage is not the client's fault: the guard answers 5xx for it.
  it.each([
    ['FetchError', new FetchError('https://cognito/jwks.json', 'ECONNREFUSED')],
    ['JwksNotAvailableInCacheError', new JwksNotAvailableInCacheError('not cached')],
  ])('reports %s as verification unavailable', async (_name, err) => {
    verify.mockRejectedValue(err);
    await expect(new CognitoTokenVerifier(config()).verify('jwt')).rejects.toBeInstanceOf(
      TokenVerificationUnavailableError,
    );
  });

  it('reports a failed emulator JWKS load as verification unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const verifier = new CognitoTokenVerifier(
      config({ AWS_COGNITO_ENDPOINT: 'http://localhost:9229', AWS_COGNITO_USER_POOL_ID: 'p' }),
    );
    await expect(verifier.verify('jwt')).rejects.toBeInstanceOf(TokenVerificationUnavailableError);
  });

  it('keeps token errors as they are', async () => {
    const expired = new JwtExpiredError('Token expired', 1, 2);
    verify.mockRejectedValue(expired);
    await expect(new CognitoTokenVerifier(config()).verify('jwt')).rejects.toBe(expired);
  });
});
