import { Transform, Type } from 'class-transformer';
import { IsDate, IsInt, IsString, Matches, Max, Min } from 'class-validator';

export class CreatePromoCodeDto {
  /** 3-50 chars: letters, digits, "-" or "_". Stored upper-cased. @example "WINTER15" */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{3,50}$/, { message: 'code must be 3-50 letters, digits, "-" or "_"' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  code: string;

  /** @example 15 */
  @IsInt()
  @Min(1)
  @Max(100)
  discountPercent: number;

  /** ISO date-time. @example "2026-12-01T00:00:00Z" */
  @Type(() => Date)
  @IsDate()
  validFrom: Date;

  /** ISO date-time, must be after validFrom. @example "2026-12-31T23:59:59Z" */
  @Type(() => Date)
  @IsDate()
  validTo: Date;
}
