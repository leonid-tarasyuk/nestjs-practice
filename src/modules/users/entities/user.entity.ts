import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { Exclude } from 'class-transformer';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Role } from '../../../common/enums/role.enum';

@Entity('users')
// Email is unique among active (non-deleted) accounts only.
@Index('UQ_users_email_active', ['email'], { unique: true, where: '"deleted_at" IS NULL' })
@Index('UQ_users_cognito_sub_active', ['cognitoSub'], {
  unique: true,
  where: '"deleted_at" IS NULL',
})
export class User {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ example: 'john@example.com' })
  @Column({ length: 255 })
  email: string;

  /** The user's "sub" in the Cognito user pool; null for accounts created before Cognito. */
  @Exclude()
  @ApiHideProperty()
  @Column({ name: 'cognito_sub', type: 'varchar', length: 64, nullable: true })
  cognitoSub: string | null;

  @ApiProperty({ example: 'John' })
  @Column({ name: 'first_name', length: 100 })
  firstName: string;

  @ApiProperty({ example: 'Doe' })
  @Column({ name: 'last_name', length: 100 })
  lastName: string;

  @ApiProperty({ enum: Role })
  @Column({ type: 'enum', enum: Role, default: Role.USER })
  role: Role;

  /**
   * SHA-256 of the refresh token of the current session; /auth/refresh only accepts that one.
   * Cleared on logout and password change (cognito-local cannot revoke refresh tokens itself).
   */
  @Exclude()
  @ApiHideProperty()
  @Column({ name: 'refresh_token_hash', type: 'varchar', nullable: true })
  refreshTokenHash: string | null;

  /** Set on logout / password change: access tokens signed in up to this moment are rejected. */
  @Exclude()
  @ApiHideProperty()
  @Column({ name: 'sessions_revoked_at', type: 'timestamptz', nullable: true })
  sessionsRevokedAt: Date | null;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ApiProperty()
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @Exclude()
  @ApiHideProperty()
  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz' })
  deletedAt: Date | null;
}
