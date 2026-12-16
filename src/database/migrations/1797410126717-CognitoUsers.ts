import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Authentication moves to AWS Cognito: passwords live in the user pool, users are linked by
 * their Cognito sub, and session revocation uses a timestamp instead of a token version.
 * refresh_token_hash stays (refresh tokens are revoked by the app).
 */
export class CognitoUsers1797410126717 implements MigrationInterface {
  name = 'CognitoUsers1797410126717';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "password_hash"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "token_version"`);
    await queryRunner.query(`ALTER TABLE "users" ADD "cognito_sub" character varying(64)`);
    await queryRunner.query(
      `ALTER TABLE "users" ADD "sessions_revoked_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_users_cognito_sub_active" ON "users" ("cognito_sub") WHERE "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_users_cognito_sub_active"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "sessions_revoked_at"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "cognito_sub"`);
    await queryRunner.query(`ALTER TABLE "users" ADD "token_version" integer NOT NULL DEFAULT '0'`);
    // The hashes are gone: nullable, so existing rows can be restored (they cannot log in).
    await queryRunner.query(`ALTER TABLE "users" ADD "password_hash" character varying`);
  }
}
