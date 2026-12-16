import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { envValidationSchema } from './env.validation';

const exampleEnv = (): Record<string, string> =>
  Object.fromEntries(
    readFileSync(join(__dirname, '../../.env.example'), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.trim().startsWith('#'))
      .map((line) => {
        const i = line.indexOf('=');
        return [line.slice(0, i), line.slice(i + 1).replace(/^"(.*)"$/, '$1')];
      }),
  );

const without = (key: string) => {
  const env = exampleEnv();
  delete env[key];
  return env;
};

const validate = (env: Record<string, unknown>) =>
  envValidationSchema.validate(env, { allowUnknown: true });

describe('envValidationSchema', () => {
  it('accepts the values from .env.example', () => {
    expect(validate(exampleEnv()).error).toBeUndefined();
  });

  it('requires RABBITMQ_URL', () => {
    expect(validate(without('RABBITMQ_URL')).error?.message).toContain('RABBITMQ_URL');
  });

  it('accepts only amqp and amqps URLs', () => {
    expect(
      validate({ ...exampleEnv(), RABBITMQ_URL: 'http://localhost:5672' }).error,
    ).toBeDefined();
    expect(
      validate({ ...exampleEnv(), RABBITMQ_URL: 'amqps://u:p@mq.example.com:5671' }).error,
    ).toBeUndefined();
  });

  it('defaults MAIL_PORT to 1025', () => {
    expect(validate(without('MAIL_PORT')).value.MAIL_PORT).toBe(1025);
  });

  it('defaults MAIL_SECURE to false and accepts no SMTP login', () => {
    const { value, error } = validate(exampleEnv());
    expect(error).toBeUndefined();
    expect(value.MAIL_SECURE).toBe(false);
  });

  // A real mail provider needs TLS and a login.
  it('accepts TLS with an SMTP login', () => {
    const env = {
      ...exampleEnv(),
      MAIL_SECURE: 'true',
      MAIL_USER: 'apikey',
      MAIL_PASSWORD: 's3cret',
    };
    const { value, error } = validate(env);
    expect(error).toBeUndefined();
    expect(value.MAIL_SECURE).toBe(true);
  });

  it('requires MAIL_USER and MAIL_PASSWORD together', () => {
    expect(validate({ ...exampleEnv(), MAIL_USER: 'apikey' }).error?.message).toContain(
      'MAIL_PASSWORD',
    );
    expect(validate({ ...exampleEnv(), MAIL_PASSWORD: 's3cret' }).error?.message).toContain(
      'MAIL_USER',
    );
  });

  it('defaults RETRY_DELAYS_MS to 1, 2 and 4 seconds', () => {
    expect(validate(exampleEnv()).value.RETRY_DELAYS_MS).toEqual([1000, 2000, 4000]);
  });

  // Longer pauses ride out a longer SMTP outage before a message is dead-lettered.
  it.each([
    ['10000, 60000, 300000', [10000, 60000, 300000]],
    ['', []],
  ])('parses RETRY_DELAYS_MS=%j', (raw, expected) => {
    expect(validate({ ...exampleEnv(), RETRY_DELAYS_MS: raw }).value.RETRY_DELAYS_MS).toEqual(
      expected,
    );
  });

  it.each(['1000,abc', '-5', '1000,,2000'])('rejects RETRY_DELAYS_MS=%j', (raw) => {
    expect(validate({ ...exampleEnv(), RETRY_DELAYS_MS: raw }).error?.message).toContain(
      'RETRY_DELAYS_MS',
    );
  });

  // docker compose passes ${MAIL_USER:-} as an empty string when no login is set.
  it('treats empty MAIL_USER and MAIL_PASSWORD as not set', () => {
    const { value, error } = validate({ ...exampleEnv(), MAIL_USER: '', MAIL_PASSWORD: '' });
    expect(error).toBeUndefined();
    expect(value.MAIL_USER).toBeUndefined();
  });
});
