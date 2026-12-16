import { describe, expect, it } from 'vitest';
import { envValidationSchema } from './env.validation';

const base = {
  DB_HOST: 'localhost',
  DB_USER: 'pizza',
  DB_PASSWORD: 'pizza',
  DB_NAME: 'pizza',
  JWT_ACCESS_SECRET: 'a-long-random-access-secret-1',
  JWT_REFRESH_SECRET: 'a-long-random-refresh-secret-2',
  MAIL_HOST: 'localhost',
  MAIL_FROM: 'Pizza <no-reply@pizza.local>',
  ADMIN_ALERT_EMAIL: 'alerts@pizza.local',
  ADMIN_EMAIL: 'admin@pizza.local',
  ADMIN_PASSWORD: 'S0me-Strong-Pass',
};

const validate = (env: Record<string, string>) => envValidationSchema.validate(env).error;

describe('envValidationSchema', () => {
  it('accepts a production config with real secrets', () => {
    expect(validate({ ...base, NODE_ENV: 'production' })).toBeUndefined();
  });

  it.each(['', '1', 'true', 'loopback, 10.0.0.0/8'])('accepts TRUST_PROXY=%j', (value) => {
    expect(validate({ ...base, TRUST_PROXY: value })).toBeUndefined();
  });

  it('accepts the .env.example placeholders outside production', () => {
    expect(
      validate({
        ...base,
        NODE_ENV: 'development',
        JWT_ACCESS_SECRET: 'change-me-access-secret',
        ADMIN_PASSWORD: 'Admin123!',
      }),
    ).toBeUndefined();
  });

  it.each([
    ['JWT_ACCESS_SECRET', 'change-me-access-secret'],
    ['JWT_REFRESH_SECRET', 'change-me-refresh-secret'],
    ['ADMIN_PASSWORD', 'Admin123!'],
  ])('rejects the placeholder %s in production', (key, value) => {
    const error = validate({ ...base, NODE_ENV: 'production', [key]: value });
    expect(error?.message).toContain(key);
  });
});
