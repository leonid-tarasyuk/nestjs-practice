import * as Joi from 'joi';

/** The .env.example admin password: fine for local runs, refused when NODE_ENV=production. */
const EXAMPLE_ADMIN_PASSWORD = 'Admin123!';

/** Local emulator setting; empty when talking to real AWS. */
const optionalUrl = Joi.string().uri().allow('').default('');

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().default(3000),
  /** Comma-separated list of allowed browser origins; empty = CORS disabled. */
  CORS_ORIGINS: Joi.string().allow('').default(''),
  SWAGGER_ENABLED: Joi.boolean().default(true),
  /** Express 'trust proxy': empty = off; 'true', a hop count ('1') or trusted addresses. */
  TRUST_PROXY: Joi.string().allow('').default(''),

  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().default(5432),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),

  // AWS. AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are read by the SDK itself (unset in AWS,
  // where the IAM role is used), so they are not validated here.
  AWS_REGION: Joi.string().required(),

  AWS_S3_MEDIA_BUCKET: Joi.string().required(),
  /** Local emulator (moto) only; empty = real S3. */
  AWS_S3_ENDPOINT: optionalUrl,
  /** Path-style URLs, needed by emulators. */
  AWS_S3_FORCE_PATH_STYLE: Joi.boolean().default(false),
  /** Public base URL of the bucket (or CloudFront); imageUrl = this + '/' + key. */
  AWS_S3_PUBLIC_URL: Joi.string().uri().required(),

  AWS_COGNITO_USER_POOL_ID: Joi.string().required(),
  AWS_COGNITO_CLIENT_ID: Joi.string().required(),
  /** Local emulator (cognito-local) only; empty = real Cognito. */
  AWS_COGNITO_ENDPOINT: optionalUrl,
  /**
   * Override of the expected token issuer. Empty = <endpoint>/<poolId> when an endpoint is set,
   * else the AWS issuer. Needed in docker compose, where the app reaches the emulator under
   * another host name than the one it writes into tokens.
   */
  AWS_COGNITO_ISSUER: optionalUrl,

  MAIL_HOST: Joi.string().required(),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().required(),
  ADMIN_ALERT_EMAIL: Joi.string().email({ tlds: false }).required(),

  ADMIN_EMAIL: Joi.string().email({ tlds: false }).optional(),
  ADMIN_PASSWORD: Joi.string()
    .min(8)
    .optional()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.invalid(EXAMPLE_ADMIN_PASSWORD).messages({
        'any.invalid': '{{#label}} still has the .env.example value',
      }),
    }),
});
