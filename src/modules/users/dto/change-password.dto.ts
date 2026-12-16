import { IsString, MaxLength, MinLength } from 'class-validator';
import { BCRYPT_MAX_BYTES, MaxBytes } from '../../../common/validation/max-bytes.decorator';

export class ChangePasswordDto {
  /** @example "OldPassw0rd!" */
  @IsString()
  currentPassword: string;

  /** 8-72 characters, at most 72 bytes in UTF-8 (the bcrypt limit). @example "NewPassw0rd!" */
  @IsString()
  @MinLength(8)
  @MaxLength(BCRYPT_MAX_BYTES)
  @MaxBytes(BCRYPT_MAX_BYTES)
  newPassword: string;
}
