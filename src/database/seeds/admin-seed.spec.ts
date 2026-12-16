import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../common/enums/role.enum';
import { User } from '../../modules/users/entities/user.entity';
import { seedAdmin } from './admin-seed';

const EMAIL = 'admin@pizza.local';
const PASSWORD = 'S0me-Strong-Pass';

describe('seedAdmin', () => {
  let cognito: Record<'createConfirmedUser' | 'setPassword', ReturnType<typeof vi.fn>>;
  let users: Record<'findByEmail' | 'create' | 'update', ReturnType<typeof vi.fn>>;
  const run = () => seedAdmin({ cognito, users } as never, EMAIL, PASSWORD);
  const row = (fields: Partial<User>) => ({ id: 'u1', email: EMAIL, ...fields }) as User;

  beforeEach(() => {
    cognito = {
      createConfirmedUser: vi.fn().mockResolvedValue({ sub: 'sub-admin', created: true }),
      setPassword: vi.fn(),
    };
    users = { findByEmail: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn() };
  });

  it('creates the Cognito user and the admin row on a fresh install', async () => {
    await expect(run()).resolves.toBe('created');
    expect(cognito.createConfirmedUser).toHaveBeenCalledWith(EMAIL, PASSWORD, 'Admin', 'Admin');
    expect(users.create).toHaveBeenCalledWith({
      email: EMAIL,
      cognitoSub: 'sub-admin',
      firstName: 'Admin',
      lastName: 'Admin',
      role: Role.ADMIN,
    });
  });

  it('changes nothing when the admin is already linked', async () => {
    cognito.createConfirmedUser.mockResolvedValue({ sub: 'sub-admin', created: false });
    users.findByEmail.mockResolvedValue(row({ role: Role.ADMIN, cognitoSub: 'sub-admin' }));

    await expect(run()).resolves.toBe('exists');
    expect(users.update).not.toHaveBeenCalled();
    expect(cognito.setPassword).not.toHaveBeenCalled();
  });

  it('links the admin row created before Cognito', async () => {
    users.findByEmail.mockResolvedValue(row({ role: Role.ADMIN, cognitoSub: null }));

    await expect(run()).resolves.toBe('linked');
    expect(users.update).toHaveBeenCalledWith('u1', { cognitoSub: 'sub-admin' });
  });

  // The admin deleted their account, someone registered the admin email with their own
  // password: the seed (run on every container start) must not make that account an admin.
  it('refuses to promote an account that is not an admin', async () => {
    cognito.createConfirmedUser.mockResolvedValue({ sub: 'sub-someone', created: false });
    users.findByEmail.mockResolvedValue(row({ role: Role.USER, cognitoSub: 'sub-someone' }));

    await expect(run()).resolves.toBe('refused');
    expect(users.update).not.toHaveBeenCalled();
    expect(users.create).not.toHaveBeenCalled();
    expect(cognito.setPassword).not.toHaveBeenCalled();
  });

  it('refuses when the admin row is linked to another Cognito user', async () => {
    cognito.createConfirmedUser.mockResolvedValue({ sub: 'sub-other', created: false });
    users.findByEmail.mockResolvedValue(row({ role: Role.ADMIN, cognitoSub: 'sub-admin' }));

    await expect(run()).resolves.toBe('refused');
    expect(users.update).not.toHaveBeenCalled();
  });

  // A Cognito user without an active row (e.g. left over by a failed registration) may have
  // a password set by someone else: the admin takes it over with ADMIN_PASSWORD.
  it('resets the password of a pre-existing Cognito user before making it the admin', async () => {
    cognito.createConfirmedUser.mockResolvedValue({ sub: 'sub-orphan', created: false });

    await expect(run()).resolves.toBe('created');
    expect(cognito.setPassword).toHaveBeenCalledWith(EMAIL, PASSWORD);
    expect(cognito.setPassword.mock.invocationCallOrder[0]).toBeLessThan(
      users.create.mock.invocationCallOrder[0],
    );
  });
});
