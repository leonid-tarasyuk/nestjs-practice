import {
  BadRequestException,
  ConflictException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, clientConfigs } = vi.hoisted(() => ({
  send: vi.fn(),
  clientConfigs: [] as unknown[],
}));

vi.mock('@aws-sdk/client-cognito-identity-provider', () => {
  const command = (name: string) =>
    class {
      readonly command = name;
      constructor(readonly input: unknown) {}
    };
  return {
    CognitoIdentityProviderClient: class {
      constructor(config: unknown) {
        clientConfigs.push(config);
      }
      send = send;
    },
    SignUpCommand: command('SignUp'),
    AdminConfirmSignUpCommand: command('AdminConfirmSignUp'),
    InitiateAuthCommand: command('InitiateAuth'),
    AdminSetUserPasswordCommand: command('AdminSetUserPassword'),
    AdminDeleteUserCommand: command('AdminDeleteUser'),
    AdminGetUserCommand: command('AdminGetUser'),
    AdminCreateUserCommand: command('AdminCreateUser'),
  };
});

import { CognitoService } from './cognito.service';

const awsError = (name: string) => Object.assign(new Error(name), { name });
const call = (n: number) => send.mock.calls[n][0] as { command: string; input: unknown };
const tokens = { AccessToken: 'access', RefreshToken: 'refresh' };

const settings: Record<string, string> = {
  AWS_REGION: 'eu-central-1',
  AWS_COGNITO_USER_POOL_ID: 'local_pizza',
  AWS_COGNITO_CLIENT_ID: 'client1',
  AWS_COGNITO_ENDPOINT: '',
};
const config = (overrides: Record<string, string> = {}) => {
  const values = { ...settings, ...overrides };
  return { get: (key: string) => values[key], getOrThrow: (key: string) => values[key] } as never;
};

describe('CognitoService', () => {
  let cognito: CognitoService;

  beforeEach(() => {
    send.mockReset();
    clientConfigs.length = 0;
    cognito = new CognitoService(config());
  });

  it('talks to real Cognito without an endpoint, to the emulator with one', () => {
    new CognitoService(config({ AWS_COGNITO_ENDPOINT: 'http://localhost:9229' }));
    expect(clientConfigs).toEqual([
      { region: 'eu-central-1' },
      { region: 'eu-central-1', endpoint: 'http://localhost:9229' },
    ]);
  });

  describe('signUp', () => {
    const created = { User: { Attributes: [{ Name: 'sub', Value: 'sub-1' }] } };

    // Self sign-up is disabled in the pool (AllowAdminCreateUserOnly): only the API, with its
    // IAM permissions, can create users, so nobody can claim an email directly at Cognito.
    it('creates a confirmed user with the admin API and sets a permanent password', async () => {
      send.mockResolvedValueOnce(created).mockResolvedValueOnce({});

      await expect(cognito.signUp('john@example.com', 'Passw0rd!', 'John', 'Doe')).resolves.toBe(
        'sub-1',
      );
      expect(call(0)).toEqual({
        command: 'AdminCreateUser',
        input: {
          UserPoolId: 'local_pizza',
          Username: 'john@example.com',
          MessageAction: 'SUPPRESS',
          UserAttributes: [
            { Name: 'email', Value: 'john@example.com' },
            { Name: 'email_verified', Value: 'true' },
            { Name: 'given_name', Value: 'John' },
            { Name: 'family_name', Value: 'Doe' },
          ],
        },
      });
      expect(call(1)).toEqual({
        command: 'AdminSetUserPassword',
        input: {
          UserPoolId: 'local_pizza',
          Username: 'john@example.com',
          Password: 'Passw0rd!',
          Permanent: true,
        },
      });
      expect(send.mock.calls.map(([c]) => (c as { command: string }).command)).not.toContain(
        'SignUp',
      );
    });

    // A user without a usable password would lock the email out (409 on register, no login).
    it('deletes the new user again when the password is refused, answering 400', async () => {
      send
        .mockResolvedValueOnce(created)
        .mockRejectedValueOnce(awsError('InvalidPasswordException'))
        .mockResolvedValueOnce({});

      await expect(cognito.signUp('a@b.c', 'weakpass', 'A', 'B')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(call(2)).toEqual({
        command: 'AdminDeleteUser',
        input: { UserPoolId: 'local_pizza', Username: 'a@b.c' },
      });
    });

    it('deletes the new user again and rethrows when setting the password fails', async () => {
      const denied = awsError('AccessDeniedException');
      send.mockResolvedValueOnce(created).mockRejectedValueOnce(denied).mockResolvedValueOnce({});

      await expect(cognito.signUp('a@b.c', 'Passw0rd!', 'A', 'B')).rejects.toBe(denied);
      expect(call(2).command).toBe('AdminDeleteUser');
    });

    it('logs the sub (not the email) when that cleanup fails too', async () => {
      const denied = awsError('AccessDeniedException');
      send
        .mockResolvedValueOnce(created)
        .mockRejectedValueOnce(denied)
        .mockRejectedValueOnce(awsError('AccessDeniedException'));
      const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(cognito.signUp('a@b.c', 'Passw0rd!', 'A', 'B')).rejects.toBe(denied);
      const message = String(logError.mock.calls[0][0]);
      expect(message).toContain('sub-1');
      expect(message).not.toContain('a@b.c');
      logError.mockRestore();
    });

    // Defence in depth (cognito-local ignores AllowAdminCreateUserOnly): an UNCONFIRMED user
    // can only come from a direct SignUp at Cognito, never from this API, so it is removed.
    it('replaces an unconfirmed user someone created directly at Cognito', async () => {
      send
        .mockRejectedValueOnce(awsError('UsernameExistsException'))
        .mockResolvedValueOnce({ UserStatus: 'UNCONFIRMED' })
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce(created)
        .mockResolvedValueOnce({});

      await expect(cognito.signUp('a@b.c', 'Passw0rd!', 'A', 'B')).resolves.toBe('sub-1');
      expect(send.mock.calls.map(([c]) => (c as { command: string }).command)).toEqual([
        'AdminCreateUser',
        'AdminGetUser',
        'AdminDeleteUser',
        'AdminCreateUser',
        'AdminSetUserPassword',
      ]);
    });

    // A confirmed user may be a parallel registration of the same email in progress.
    it('keeps a confirmed user and answers 409', async () => {
      send
        .mockRejectedValueOnce(awsError('UsernameExistsException'))
        .mockResolvedValueOnce({ UserStatus: 'CONFIRMED' });

      await expect(cognito.signUp('a@b.c', 'Passw0rd!', 'A', 'B')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('maps UsernameExistsException to 409', async () => {
      send.mockRejectedValue(awsError('UsernameExistsException'));
      await expect(cognito.signUp('a@b.c', 'Passw0rd!', 'A', 'B')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('login', () => {
    it('returns the tokens of a USER_PASSWORD_AUTH sign-in', async () => {
      send.mockResolvedValue({ AuthenticationResult: tokens });

      await expect(cognito.login('john@example.com', 'Passw0rd!')).resolves.toEqual({
        accessToken: 'access',
        refreshToken: 'refresh',
      });
      expect(call(0)).toEqual({
        command: 'InitiateAuth',
        input: {
          ClientId: 'client1',
          AuthFlow: 'USER_PASSWORD_AUTH',
          AuthParameters: { USERNAME: 'john@example.com', PASSWORD: 'Passw0rd!' },
        },
      });
    });

    // AWS answers NotAuthorized/UserNotFound; cognito-local answers InvalidPassword.
    it.each(['NotAuthorizedException', 'UserNotFoundException', 'InvalidPasswordException'])(
      'maps %s to 401 "Invalid email or password"',
      async (name) => {
        send.mockRejectedValue(awsError(name));
        await expect(cognito.login('a@b.c', 'wrong')).rejects.toThrow(
          new UnauthorizedException('Invalid email or password'),
        );
      },
    );

    // An outage must not look like wrong credentials.
    it('rethrows unknown errors unchanged', async () => {
      const outage = new Error('connect ECONNREFUSED 127.0.0.1:9229');
      send.mockRejectedValue(outage);
      await expect(cognito.login('a@b.c', 'pw')).rejects.toBe(outage);
    });
  });

  describe('refresh', () => {
    it('keeps the presented refresh token when Cognito does not rotate it', async () => {
      send.mockResolvedValue({ AuthenticationResult: { AccessToken: 'access2' } });

      await expect(cognito.refresh('refresh1')).resolves.toEqual({
        accessToken: 'access2',
        refreshToken: 'refresh1',
      });
      expect(call(0)).toEqual({
        command: 'InitiateAuth',
        input: {
          ClientId: 'client1',
          AuthFlow: 'REFRESH_TOKEN_AUTH',
          AuthParameters: { REFRESH_TOKEN: 'refresh1' },
        },
      });
    });

    it('maps NotAuthorizedException to 401 "Invalid or expired refresh token"', async () => {
      send.mockRejectedValue(awsError('NotAuthorizedException'));
      await expect(cognito.refresh('bad')).rejects.toThrow(
        new UnauthorizedException('Invalid or expired refresh token'),
      );
    });
  });

  describe('checkPassword', () => {
    it('returns true when the password signs in', async () => {
      send.mockResolvedValue({ AuthenticationResult: tokens });
      await expect(cognito.checkPassword('a@b.c', 'right')).resolves.toBe(true);
    });

    it.each(['NotAuthorizedException', 'InvalidPasswordException'])(
      'returns false on %s',
      async (name) => {
        send.mockRejectedValue(awsError(name));
        await expect(cognito.checkPassword('a@b.c', 'wrong')).resolves.toBe(false);
      },
    );

    it('rethrows other errors', async () => {
      const outage = new Error('timeout');
      send.mockRejectedValue(outage);
      await expect(cognito.checkPassword('a@b.c', 'pw')).rejects.toBe(outage);
    });
  });

  it('setPassword sets a permanent password', async () => {
    send.mockResolvedValue({});
    await cognito.setPassword('a@b.c', 'NewPassw0rd!');
    expect(call(0)).toEqual({
      command: 'AdminSetUserPassword',
      input: {
        UserPoolId: 'local_pizza',
        Username: 'a@b.c',
        Password: 'NewPassw0rd!',
        Permanent: true,
      },
    });
  });

  describe('deleteUser', () => {
    it('deletes the user from the pool', async () => {
      send.mockResolvedValue({});
      await cognito.deleteUser('a@b.c');
      expect(call(0)).toEqual({
        command: 'AdminDeleteUser',
        input: { UserPoolId: 'local_pizza', Username: 'a@b.c' },
      });
    });

    it('treats UserNotFoundException as success', async () => {
      send.mockRejectedValue(awsError('UserNotFoundException'));
      await expect(cognito.deleteUser('a@b.c')).resolves.toBeUndefined();
    });

    it('rethrows other errors', async () => {
      send.mockRejectedValue(awsError('ServiceUnavailable'));
      await expect(cognito.deleteUser('a@b.c')).rejects.toThrow('ServiceUnavailable');
    });
  });

  describe('createConfirmedUser', () => {
    it('returns the sub of an existing user without creating one', async () => {
      send.mockResolvedValue({ UserAttributes: [{ Name: 'sub', Value: 'sub-9' }] });

      await expect(
        cognito.createConfirmedUser('admin@x.y', 'pw', 'Admin', 'Admin'),
      ).resolves.toEqual({ sub: 'sub-9', created: false });
      expect(send).toHaveBeenCalledTimes(1);
      expect(call(0).command).toBe('AdminGetUser');
    });

    it('creates the user without an invite and sets a permanent password', async () => {
      send
        .mockRejectedValueOnce(awsError('UserNotFoundException'))
        .mockResolvedValueOnce({ User: { Attributes: [{ Name: 'sub', Value: 'sub-new' }] } })
        .mockResolvedValueOnce({});

      await expect(
        cognito.createConfirmedUser('admin@x.y', 'Admin123!', 'Admin', 'Admin'),
      ).resolves.toEqual({ sub: 'sub-new', created: true });
      expect(call(1)).toEqual({
        command: 'AdminCreateUser',
        input: {
          UserPoolId: 'local_pizza',
          Username: 'admin@x.y',
          MessageAction: 'SUPPRESS',
          UserAttributes: [
            { Name: 'email', Value: 'admin@x.y' },
            { Name: 'email_verified', Value: 'true' },
            { Name: 'given_name', Value: 'Admin' },
            { Name: 'family_name', Value: 'Admin' },
          ],
        },
      });
      expect(call(2).command).toBe('AdminSetUserPassword');
    });
  });
});
