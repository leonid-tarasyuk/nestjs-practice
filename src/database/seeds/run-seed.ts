import * as bcrypt from 'bcryptjs';
import { Role } from '../../common/enums/role.enum';
import { envValidationSchema } from '../../config/env.validation';
import { User } from '../../modules/users/entities/user.entity';
import { PASSWORD_SALT_ROUNDS } from '../../modules/users/users.service';
import dataSource from '../data-source';

/** Creates the administrator from ADMIN_EMAIL / ADMIN_PASSWORD. Safe to run repeatedly. */
async function seed() {
  // Same rules as the app (e.g. no .env.example password in production), checked before writing.
  const { error } = envValidationSchema.validate(process.env, { allowUnknown: true });
  if (error) throw new Error(`Invalid environment: ${error.message}`);

  const email = process.env.ADMIN_EMAIL?.toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.log('[seed] ADMIN_EMAIL/ADMIN_PASSWORD not set, skipping admin seed');
    return;
  }

  await dataSource.initialize();
  try {
    const users = dataSource.getRepository(User);
    if (await users.findOne({ where: { email } })) {
      console.log(`[seed] Admin ${email} already exists`);
      return;
    }
    await users.save(
      users.create({
        email,
        passwordHash: await bcrypt.hash(password, PASSWORD_SALT_ROUNDS),
        firstName: 'Admin',
        lastName: 'Admin',
        role: Role.ADMIN,
      }),
    );
    console.log(`[seed] Admin ${email} created`);
  } finally {
    await dataSource.destroy();
  }
}

seed().catch((err) => {
  console.error('[seed] Failed', err);
  process.exit(1);
});
