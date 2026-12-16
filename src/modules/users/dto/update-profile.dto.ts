import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IsOptionalNonNull } from '../../../common/validation/is-optional-non-null.decorator';

export class UpdateProfileDto {
  /** @example "John" */
  @IsOptionalNonNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName?: string;

  /** @example "Doe" */
  @IsOptionalNonNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName?: string;
}
