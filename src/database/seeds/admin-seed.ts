import { Logger } from '@nestjs/common';
import { Role } from '../../common/enums/role.enum';
import type { CognitoService } from '../../modules/cognito/cognito.service';
import type { User } from '../../modules/users/entities/user.entity';
import type { CreateUserData } from '../../modules/users/users.service';

export interface AdminSeedDeps {
  cognito: Pick<CognitoService, 'createConfirmedUser' | 'setPassword'>;
  users: {
    /** Active (not soft-deleted) user by email. */
    findByEmail(email: string): Promise<User | null>;
    create(data: CreateUserData): Promise<unknown>;
    update(id: string, changes: Partial<User>): Promise<unknown>;
  };
}

export type AdminSeedResult = 'created' | 'linked' | 'exists' | 'refused';

const logger = new Logger('AdminSeed');

/**
 * Makes sure the administrator exists in Cognito and in the DB, linked by the Cognito sub.
 * Runs on every container start, so it never grants the admin role to an account it did not
 * create: an existing non-admin account with ADMIN_EMAIL (e.g. registered by someone after
 * the admin deleted their account) is refused, not promoted.
 */
export async function seedAdmin(
  { cognito, users }: AdminSeedDeps,
  email: string,
  password: string,
): Promise<AdminSeedResult> {
  const { sub, created } = await cognito.createConfirmedUser(email, password, 'Admin', 'Admin');
  const row = await users.findByEmail(email);

  if (!row) {
    // A Cognito user that existed without an active row may carry someone else's password.
    if (!created) await cognito.setPassword(email, password);
    await users.create({
      email,
      cognitoSub: sub,
      firstName: 'Admin',
      lastName: 'Admin',
      role: Role.ADMIN,
    });
    return 'created';
  }

  if (row.role !== Role.ADMIN) {
    logger.error(`ADMIN_EMAIL belongs to the non-admin account ${row.id}; it is not promoted`);
    return 'refused';
  }
  if (row.cognitoSub === sub) return 'exists';
  if (row.cognitoSub !== null) {
    logger.error(`Admin account ${row.id} is linked to another Cognito user; nothing changed`);
    return 'refused';
  }

  // The admin row created before the move to Cognito.
  if (!created) await cognito.setPassword(email, password);
  await users.update(row.id, { cognitoSub: sub });
  return 'linked';
}
