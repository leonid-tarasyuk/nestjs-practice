import { Matches } from 'class-validator';

export class TopPizzaQueryDto {
  /** Month in YYYY-MM format, UTC bounds. @example "2026-12" */
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be in YYYY-MM format' })
  month: string;
}
