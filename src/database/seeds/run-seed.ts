import { ConfigService } from '@nestjs/config';
import { envValidationSchema } from '../../config/env.validation';
import { CognitoService } from '../../modules/cognito/cognito.service';
import { User } from '../../modules/users/entities/user.entity';
import dataSource from '../data-source';
import { seedAdmin } from './admin-seed';

/** Creates the administrator from ADMIN_EMAIL / ADMIN_PASSWORD (see seedAdmin). */
async function seed() {
  // Same rules as the app (e.g. no .env.example password in production), checked before writing.
  const { error, value: env } = envValidationSchema.validate(process.env, { allowUnknown: true });
  if (error) throw new Error(`Invalid environment: ${error.message}`);

  const email = (env.ADMIN_EMAIL as string | undefined)?.toLowerCase();
  const password = env.ADMIN_PASSWORD as string | undefined;
  if (!email || !password) {
    console.log('[seed] ADMIN_EMAIL/ADMIN_PASSWORD not set, skipping admin seed');
    return;
  }

  await dataSource.initialize();
  try {
    const repo = dataSource.getRepository(User);
    const result = await seedAdmin(
      {
        cognito: new CognitoService(new ConfigService(env as Record<string, unknown>)),
        users: {
          findByEmail: (e) => repo.findOne({ where: { email: e } }),
          create: (data) => repo.save(repo.create(data)),
          update: (id, changes) => repo.update({ id }, changes),
        },
      },
      email,
      password,
    );
    console.log(`[seed] Admin ${email}: ${result}`);
  } finally {
    await dataSource.destroy();
  }
}

seed().catch((err) => {
  console.error('[seed] Failed', err);
  process.exit(1);
});
