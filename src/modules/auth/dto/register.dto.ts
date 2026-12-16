import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { BCRYPT_MAX_BYTES, MaxBytes } from '../../../common/validation/max-bytes.decorator';

export class RegisterDto {
  /** @example "john@example.com" */
  @IsEmail()
  @MaxLength(255)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email: string;

  /** 8-72 characters, at most 72 bytes in UTF-8 (the bcrypt limit). @example "Passw0rd!" */
  @IsString()
  @MinLength(8)
  @MaxLength(BCRYPT_MAX_BYTES)
  @MaxBytes(BCRYPT_MAX_BYTES)
  password: string;

  /** @example "John" */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  /** @example "Doe" */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName: string;
}
