import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  type AttributeType,
  CognitoIdentityProviderClient,
  type CognitoIdentityProviderClientConfig,
  InitiateAuthCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface CognitoTokens {
  accessToken: string;
  refreshToken: string;
}

// Wrong credentials. AWS answers NotAuthorized (or UserNotFound when user existence errors are
// not hidden); cognito-local answers InvalidPassword for a wrong password.
const WRONG_CREDENTIALS = new Set([
  'NotAuthorizedException',
  'UserNotFoundException',
  'InvalidPasswordException',
]);

const errorName = (err: unknown): string | undefined => (err as { name?: string })?.name;

const subOf = (attributes: AttributeType[] | undefined): string => {
  const sub = attributes?.find((a) => a.Name === 'sub')?.Value;
  if (!sub) throw new Error('Cognito returned a user without a sub');
  return sub;
};

/**
 * The app's only gateway to the Cognito user pool. Locally it talks to cognito-local
 * (AWS_COGNITO_ENDPOINT); in AWS the endpoint is empty and the IAM role signs the calls.
 * Cognito errors that mean a client mistake become Nest HTTP exceptions; anything else
 * (outage, missing permissions) is rethrown unchanged and ends up as a 500.
 * The Cognito username is the user's email.
 */
@Injectable()
export class CognitoService {
  private readonly logger = new Logger(CognitoService.name);
  private readonly client: CognitoIdentityProviderClient;
  private readonly userPoolId: string;
  private readonly clientId: string;

  constructor(config: ConfigService) {
    const endpoint = config.get<string>('AWS_COGNITO_ENDPOINT');
    const clientConfig: CognitoIdentityProviderClientConfig = {
      region: config.getOrThrow<string>('AWS_REGION'),
    };
    if (endpoint) clientConfig.endpoint = endpoint;
    this.client = new CognitoIdentityProviderClient(clientConfig);
    this.userPoolId = config.getOrThrow<string>('AWS_COGNITO_USER_POOL_ID');
    this.clientId = config.getOrThrow<string>('AWS_COGNITO_CLIENT_ID');
  }

  /**
   * Creates a confirmed user with a permanent password and returns its sub. Uses the admin API:
   * self sign-up is disabled in the pool, so nobody can claim an email directly at Cognito.
   */
  async signUp(
    email: string,
    password: string,
    firstName: string,
    lastName: string,
  ): Promise<string> {
    let sub: string;
    try {
      sub = await this.adminCreateUser(email, firstName, lastName);
    } catch (err) {
      if (
        errorName(err) !== 'UsernameExistsException' ||
        !(await this.removeIfSelfSignedUp(email))
      ) {
        throw this.mapPasswordOrConflict(err);
      }
      try {
        sub = await this.adminCreateUser(email, firstName, lastName);
      } catch (retryErr) {
        throw this.mapPasswordOrConflict(retryErr);
      }
    }

    try {
      await this.setPassword(email, password);
    } catch (err) {
      // A user without a usable password would block the email: register says 409, login fails.
      try {
        await this.deleteUser(email);
      } catch (cleanupErr) {
        this.logger.error(
          `Cognito user ${sub} got no password and could not be deleted: ` +
            `${(cleanupErr as Error).message}. Delete it from the user pool manually.`,
        );
      }
      throw err;
    }
    return sub;
  }

  async login(email: string, password: string): Promise<CognitoTokens> {
    try {
      return await this.passwordAuth(email, password);
    } catch (err) {
      if (WRONG_CREDENTIALS.has(errorName(err) ?? '')) {
        throw new UnauthorizedException('Invalid email or password');
      }
      throw err;
    }
  }

  async refresh(refreshToken: string): Promise<CognitoTokens> {
    try {
      const { AuthenticationResult } = await this.client.send(
        new InitiateAuthCommand({
          ClientId: this.clientId,
          AuthFlow: 'REFRESH_TOKEN_AUTH',
          AuthParameters: { REFRESH_TOKEN: refreshToken },
        }),
      );
      if (!AuthenticationResult?.AccessToken) throw new Error('Cognito returned no access token');
      // Cognito does not rotate refresh tokens unless rotation is enabled on the client.
      return {
        accessToken: AuthenticationResult.AccessToken,
        refreshToken: AuthenticationResult.RefreshToken ?? refreshToken,
      };
    } catch (err) {
      if (WRONG_CREDENTIALS.has(errorName(err) ?? '')) {
        throw new UnauthorizedException('Invalid or expired refresh token');
      }
      throw err;
    }
  }

  /** True when the password is the user's current one. */
  async checkPassword(email: string, password: string): Promise<boolean> {
    try {
      await this.passwordAuth(email, password);
      return true;
    } catch (err) {
      if (WRONG_CREDENTIALS.has(errorName(err) ?? '')) return false;
      throw err;
    }
  }

  async setPassword(email: string, password: string): Promise<void> {
    try {
      await this.client.send(
        new AdminSetUserPasswordCommand({
          UserPoolId: this.userPoolId,
          Username: email,
          Password: password,
          Permanent: true,
        }),
      );
    } catch (err) {
      throw this.mapPasswordOrConflict(err);
    }
  }

  /** Idempotent: a user that is already gone counts as deleted. */
  async deleteUser(email: string): Promise<void> {
    try {
      await this.client.send(
        new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: email }),
      );
    } catch (err) {
      if (errorName(err) !== 'UserNotFoundException') throw err;
      this.logger.warn('Cognito user was already deleted');
    }
  }

  /**
   * Seed helper: returns the sub of the existing user (its password is left alone), or creates
   * a confirmed user with a permanent password (no invitation email). `created` tells which.
   */
  async createConfirmedUser(
    email: string,
    password: string,
    firstName: string,
    lastName: string,
  ): Promise<{ sub: string; created: boolean }> {
    try {
      const existing = await this.client.send(
        new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: email }),
      );
      return { sub: subOf(existing.UserAttributes), created: false };
    } catch (err) {
      if (errorName(err) !== 'UserNotFoundException') throw err;
    }

    const sub = await this.adminCreateUser(email, firstName, lastName);
    await this.setPassword(email, password);
    return { sub, created: true };
  }

  /**
   * Deletes the user if it is UNCONFIRMED: this API never leaves one (its users are created
   * confirmed), so it was signed up directly at Cognito to claim the email. AWS refuses such
   * sign-ups (AllowAdminCreateUserOnly); cognito-local does not, hence this check.
   * Returns whether the user was removed.
   */
  private async removeIfSelfSignedUp(email: string): Promise<boolean> {
    let status: string | undefined;
    try {
      ({ UserStatus: status } = await this.client.send(
        new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: email }),
      ));
    } catch {
      return false;
    }
    if (status !== 'UNCONFIRMED') return false;
    await this.deleteUser(email);
    this.logger.warn('Removed an unconfirmed Cognito user created outside the API');
    return true;
  }

  /** Creates a confirmed user without a password and without an invitation email. */
  private async adminCreateUser(email: string, firstName: string, lastName: string) {
    const { User } = await this.client.send(
      new AdminCreateUserCommand({
        UserPoolId: this.userPoolId,
        Username: email,
        MessageAction: 'SUPPRESS',
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
          { Name: 'given_name', Value: firstName },
          { Name: 'family_name', Value: lastName },
        ],
      }),
    );
    return subOf(User?.Attributes);
  }

  private async passwordAuth(email: string, password: string): Promise<CognitoTokens> {
    const { AuthenticationResult } = await this.client.send(
      new InitiateAuthCommand({
        ClientId: this.clientId,
        AuthFlow: 'USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: email, PASSWORD: password },
      }),
    );
    if (!AuthenticationResult?.AccessToken || !AuthenticationResult.RefreshToken) {
      // E.g. a challenge (NEW_PASSWORD_REQUIRED, MFA): not supported by this API.
      throw new UnauthorizedException('Sign-in requires an unsupported challenge');
    }
    return {
      accessToken: AuthenticationResult.AccessToken,
      refreshToken: AuthenticationResult.RefreshToken,
    };
  }

  private mapPasswordOrConflict(err: unknown): unknown {
    switch (errorName(err)) {
      case 'UsernameExistsException':
        return new ConflictException('An account with this email already exists');
      case 'InvalidPasswordException':
        return new BadRequestException('Password does not meet the password policy');
      case 'InvalidParameterException':
        return new BadRequestException('Invalid sign-up data');
      default:
        return err;
    }
  }
}
