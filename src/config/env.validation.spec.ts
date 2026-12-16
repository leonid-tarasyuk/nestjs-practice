import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { describe, expect, it } from 'vitest';
import { envValidationSchema } from './env.validation';

const base = {
  DB_HOST: 'localhost',
  DB_USER: 'pizza',
  DB_PASSWORD: 'pizza',
  DB_NAME: 'pizza',
  RABBITMQ_URL: 'amqp://pizza:pizza@rabbitmq:5672',
  ADMIN_EMAIL: 'admin@pizza.local',
  ADMIN_PASSWORD: 'S0me-Strong-Pass',
  AWS_REGION: 'eu-central-1',
  AWS_S3_MEDIA_BUCKET: 'pizza-media',
  AWS_S3_PUBLIC_URL: 'https://pizza-media.s3.eu-central-1.amazonaws.com',
  AWS_COGNITO_USER_POOL_ID: 'eu-central-1_AbCdEf123',
  AWS_COGNITO_CLIENT_ID: 'abcdefghijklmnop',
};

const validate = (env: Record<string, string>) => envValidationSchema.validate(env).error;

describe('envValidationSchema', () => {
  it('accepts a production config for real AWS (no emulator endpoints)', () => {
    expect(validate({ ...base, NODE_ENV: 'production' })).toBeUndefined();
  });

  it('accepts the local AWS settings from .env.example', () => {
    const example = parse(readFileSync(join(__dirname, '..', '..', '.env.example')));
    // Nest's ConfigModule (and the seed) validate with allowUnknown, as here.
    const { error } = envValidationSchema.validate(example, { allowUnknown: true });
    expect(error).toBeUndefined();
  });

  it.each([
    'AWS_REGION',
    'AWS_S3_MEDIA_BUCKET',
    'AWS_S3_PUBLIC_URL',
    'AWS_COGNITO_USER_POOL_ID',
    'AWS_COGNITO_CLIENT_ID',
  ])('requires %s', (key) => {
    const env: Record<string, string> = { ...base };
    delete env[key];
    expect(validate(env)?.message).toContain(key);
  });

  it('allows empty AWS_S3_ENDPOINT, AWS_COGNITO_ENDPOINT and AWS_COGNITO_ISSUER (real AWS)', () => {
    expect(
      validate({ ...base, AWS_S3_ENDPOINT: '', AWS_COGNITO_ENDPOINT: '', AWS_COGNITO_ISSUER: '' }),
    ).toBeUndefined();
  });

  it('defaults AWS_S3_FORCE_PATH_STYLE to false', () => {
    expect(envValidationSchema.validate(base).value.AWS_S3_FORCE_PATH_STYLE).toBe(false);
  });

  it('requires RABBITMQ_URL, an amqp or amqps URL', () => {
    const { RABBITMQ_URL, ...rest } = base;
    expect(RABBITMQ_URL).toBeDefined();
    expect(validate(rest)?.message).toContain('RABBITMQ_URL');
    expect(validate({ ...base, RABBITMQ_URL: 'http://rabbitmq:5672' })).toBeDefined();
    expect(validate({ ...base, RABBITMQ_URL: 'amqps://u:p@mq.example.com:5671' })).toBeUndefined();
  });

  // Emails are sent by notification-service now.
  it('no longer requires MAIL_* or ADMIN_ALERT_EMAIL', () => {
    expect(validate(base)).toBeUndefined();
  });

  it('no longer requires JWT_* or UPLOAD_DIR', () => {
    const { value } = envValidationSchema.validate(base);
    expect(value).not.toHaveProperty('JWT_ACCESS_TTL');
    expect(value).not.toHaveProperty('UPLOAD_DIR');
  });

  it.each(['', '1', 'true', 'loopback, 10.0.0.0/8'])('accepts TRUST_PROXY=%j', (value) => {
    expect(validate({ ...base, TRUST_PROXY: value })).toBeUndefined();
  });

  it('accepts the .env.example admin password outside production', () => {
    expect(validate({ ...base, ADMIN_PASSWORD: 'Admin123!' })).toBeUndefined();
  });

  it('rejects the .env.example admin password in production', () => {
    const error = validate({ ...base, NODE_ENV: 'production', ADMIN_PASSWORD: 'Admin123!' });
    expect(error?.message).toContain('ADMIN_PASSWORD');
  });
});
